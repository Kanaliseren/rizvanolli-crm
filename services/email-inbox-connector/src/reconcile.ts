import { logEvent } from "./logger.js";
import type { InboxState } from "./state.js";
import { TwentyRequestError, type TwentyClient } from "./twenty.js";

/** Two independent full crawls, at least ten minutes apart (§6). */
const DEFAULT_CRAWL_GAP_MS = 10 * 60 * 1_000;
const RESCAN_INTERVAL_MS = 24 * 60 * 60 * 1_000;

export interface ReconcileResult {
  /** Set when the sweep refused to delete; `category` says why. */
  aborted: boolean;
  actualCount: number;
  category: string | null;
  deletableCount: number;
  deletedCount: number;
  expectedCount: number;
  explainedCount: number;
  rescanScheduled: boolean;
  sourceCrawlFailed: boolean;
  unexplainedDeficit: number;
}

type ReconcileClient = Pick<TwentyClient, "crawlEmails" | "crawlMessages" | "destroyEmail">;

/**
 * The first of the two crawls, held between scheduler passes. The ten-minute
 * gap is deliberately *not* slept through inside one job: the connector runs
 * its work on a single serialized queue, so sleeping there would suspend
 * ingest for the whole gap and break the §10 freshness bound.
 */
export interface PendingSweep {
  sourceIds: Set<string>;
  startedAt: number;
}

type ReconcileStateStore = Pick<
  InboxState,
  "excludedMessageIds" | "isNonceSpent" | "lastRescanAt" | "recordRescan" | "spendNonce"
>;

export interface ReconcileRunnerOptions {
  client: ReconcileClient;
  crawlGapMs?: number;
  deleteGuardPct: number;
  forceReconcile?: string;
  retainOrphans: boolean;
  sleep?: (milliseconds: number) => Promise<void>;
  state: ReconcileStateStore;
  writeLog?: (line: string) => void;
}

export class ReconcileRunner {
  constructor(private readonly options: ReconcileRunnerOptions) {}

  /** How long the second crawl must wait after the first (§6: ≥ 10 minutes). */
  get crawlGapMs(): number {
    return this.options.crawlGapMs ?? DEFAULT_CRAWL_GAP_MS;
  }

  /**
   * The first crawl. It returns nothing to act on: only after the gap has
   * elapsed and `finish` has confirmed the same absence twice may anything be
   * destroyed. `null` means the crawl failed and the sweep must not proceed.
   */
  async start(now = Date.now()): Promise<PendingSweep | null> {
    try {
      const crawl = await this.options.client.crawlMessages();
      return { sourceIds: new Set(crawl.map((message) => message.id)), startedAt: now };
    } catch (error) {
      this.startFailureCategory = error instanceof TwentyRequestError
        ? error.category
        : "internal_error";
      return null;
    }
  }

  /** The opaque category of the last failed first crawl, for the caller's log. */
  startFailureCategory: string | null = null;

  /** The whole sweep in one call: only the tests and the CLI use this path. */
  async run(now = Date.now()): Promise<ReconcileResult> {
    const pending = await this.start(now);
    if (!pending) return this.crawlFailure(this.startFailureCategory ?? "internal_error");
    await (this.options.sleep ?? pause)(this.crawlGapMs);
    return this.finish(pending, now);
  }

  /**
   * The second crawl and everything that depends on it. A candidate is
   * deletable only when it is absent from both crawls, and a failed crawl
   * always aborts rather than being read as mass deletion.
   */
  async finish(pending: PendingSweep, now = Date.now()): Promise<ReconcileResult> {
    const result: ReconcileResult = {
      aborted: false,
      actualCount: 0,
      category: null,
      deletableCount: 0,
      deletedCount: 0,
      expectedCount: 0,
      explainedCount: 0,
      rescanScheduled: false,
      sourceCrawlFailed: false,
      unexplainedDeficit: 0,
    };

    // A schema break or a transient read failure must never masquerade as
    // mass deletion, so the sweep refuses to run at all when a crawl errors.
    let secondCrawl;
    let replicas;
    try {
      secondCrawl = await this.options.client.crawlMessages();
      replicas = await this.options.client.crawlEmails();
    } catch (error) {
      return this.crawlFailure(
        error instanceof TwentyRequestError ? error.category : "internal_error",
      );
    }

    const firstIds = pending.sourceIds;
    const secondIds = new Set(secondCrawl.map((message) => message.id));
    result.actualCount = replicas.length;

    // Deletable only if absent from BOTH crawls.
    const deletable = replicas.filter((replica) =>
      !firstIds.has(replica.sourceMessageId) && !secondIds.has(replica.sourceMessageId));
    result.deletableCount = deletable.length;

    if (deletable.length > 0) {
      if (this.options.retainOrphans) {
        this.log({
          count: deletable.length,
          event: "email_reconcile_orphans_retained",
          status: "retained",
        });
      } else {
        const authorized = await this.authorizeDeletion(deletable.length, replicas.length, now);
        if (authorized.category) {
          result.aborted = true;
          result.category = authorized.category;
        } else {
          for (const replica of deletable) {
            try {
              await this.options.client.destroyEmail(replica.id);
              result.deletedCount += 1;
            } catch (error) {
              result.aborted = true;
              result.category = error instanceof TwentyRequestError
                ? error.category
                : "internal_error";
              this.log({
                category: result.category,
                deletedCount: result.deletedCount,
                event: "email_reconcile_delete_failed",
                status: "aborted",
              });
              break;
            }
          }
          if (!result.aborted) {
            this.log({
              deletedCount: result.deletedCount,
              event: "email_reconcile_deleted",
              status: "ok",
            });
          }
        }
      }
    }

    await this.checkCompleteness(secondCrawl, replicas.length - result.deletedCount, now, result);
    return result;
  }

  private crawlFailure(category: string): ReconcileResult {
    this.log({ category, event: "email_reconcile_aborted", status: "crawl_failed" });
    return {
      aborted: true,
      actualCount: 0,
      category,
      deletableCount: 0,
      deletedCount: 0,
      expectedCount: 0,
      explainedCount: 0,
      rescanScheduled: false,
      sourceCrawlFailed: true,
      unexplainedDeficit: 0,
    };
  }

  /**
   * The mass-delete brake. The one expected mass deletion — a connected
   * account's removal — intentionally trips it; FORCE_RECONCILE authorizes
   * exactly one override sweep and is refused on reuse.
   */
  private async authorizeDeletion(
    deletable: number,
    total: number,
    now: number,
  ): Promise<{ category: string | null }> {
    const percentage = total === 0 ? 100 : (deletable / total) * 100;
    if (percentage <= this.options.deleteGuardPct) return { category: null };

    const nonce = this.options.forceReconcile;
    if (!nonce) {
      this.log({
        category: "delete_guard_tripped",
        count: deletable,
        event: "email_reconcile_aborted",
        guardPct: this.options.deleteGuardPct,
        status: "alert",
      });
      return { category: "delete_guard_tripped" };
    }
    if (await this.options.state.isNonceSpent(nonce)) {
      this.log({
        category: "force_reconcile_nonce_spent",
        count: deletable,
        event: "email_reconcile_aborted",
        status: "alert",
      });
      return { category: "force_reconcile_nonce_spent" };
    }
    await this.options.state.spendNonce(nonce, now);
    this.log({
      category: "force_reconcile_authorized",
      count: deletable,
      event: "email_reconcile_override",
      status: "authorized",
    });
    return { category: null };
  }

  /**
   * Completeness: expected = non-draft, non-campaign source messages minus
   * currently excluded (quarantined or discarded) IDs. A deficit fully
   * explained by quarantine is reported and never rescanned, so a permanently
   * quarantined message cannot drive a rescan loop.
   */
  private async checkCompleteness(
    crawl: { id: string; isDraft: boolean; messageCampaignId: string | null }[],
    actualCount: number,
    now: number,
    result: ReconcileResult,
  ): Promise<void> {
    const excluded = await this.options.state.excludedMessageIds();
    const eligible = crawl.filter((message) =>
      !message.isDraft && message.messageCampaignId === null);
    const explained = eligible.filter((message) => excluded.has(message.id)).length;

    result.actualCount = actualCount;
    result.explainedCount = explained;
    result.expectedCount = eligible.length - explained;
    result.unexplainedDeficit = Math.max(0, result.expectedCount - actualCount);

    if (result.unexplainedDeficit === 0) {
      this.log({
        actualCount,
        event: "email_completeness_checked",
        expectedCount: result.expectedCount,
        explainedCount: explained,
        status: eligible.length - actualCount > 0 ? "explained_deficit" : "ok",
      });
      return;
    }

    const lastRescanAt = await this.options.state.lastRescanAt();
    if (now - lastRescanAt < RESCAN_INTERVAL_MS) {
      this.log({
        actualCount,
        deficit: result.unexplainedDeficit,
        event: "email_completeness_deficit",
        expectedCount: result.expectedCount,
        status: "rescan_rate_limited",
      });
      return;
    }
    await this.options.state.recordRescan(now);
    result.rescanScheduled = true;
    this.log({
      actualCount,
      deficit: result.unexplainedDeficit,
      event: "email_completeness_deficit",
      expectedCount: result.expectedCount,
      status: "rescan_scheduled",
    });
  }

  private log(fields: Record<string, unknown>): void {
    logEvent(fields, this.options.writeLog);
  }
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
