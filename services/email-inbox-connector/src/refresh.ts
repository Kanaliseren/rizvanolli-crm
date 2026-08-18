import { logEvent } from "./logger.js";
import type { EmailSyncer } from "./sync.js";
import { isFatalTwentyError, TwentyRequestError, type TwentyClient } from "./twenty.js";

/**
 * `window` covers records received within REFRESH_WINDOW_DAYS and runs nightly.
 * `all` covers every record regardless of age and runs weekly (and on demand
 * through `npm run admin -- reproject-all`), because association *removals* on
 * old messages create no cursor event and change no record count.
 */
export type RefreshMode = "all" | "window";

export interface RefreshResult {
  duplicates: number;
  failed: number;
  missing: number;
  scanned: number;
  unchanged: number;
  updated: number;
}

type RefreshClient = Pick<TwentyClient, "listEmailsReceivedSince">;
type RefreshSyncer = Pick<EmailSyncer, "loadMessages" | "upsertMessage">;

export interface RefreshRunnerOptions {
  chunkSize: number;
  client: RefreshClient;
  refreshWindowDays: number;
  syncer: RefreshSyncer;
  writeLog?: (line: string) => void;
}

export class RefreshRunner {
  constructor(private readonly options: RefreshRunnerOptions) {}

  /**
   * Re-projects every derived field — participants, links, team members and
   * direction — and applies the recomputed direction even when it changes
   * OUTGOING→INCOMING.
   */
  async run(mode: RefreshMode, now = Date.now()): Promise<RefreshResult> {
    const result: RefreshResult = {
      duplicates: 0,
      failed: 0,
      missing: 0,
      scanned: 0,
      unchanged: 0,
      updated: 0,
    };
    const receivedSince = mode === "all"
      ? null
      : new Date(now - this.options.refreshWindowDays * 24 * 60 * 60 * 1_000).toISOString();
    const records = await this.options.client.listEmailsReceivedSince(receivedSince);
    result.scanned = records.length;

    const sourceMessageIds = [...new Set(records.map((record) => record.sourceMessageId))];
    for (let index = 0; index < sourceMessageIds.length; index += this.options.chunkSize) {
      const chunk = sourceMessageIds.slice(index, index + this.options.chunkSize);
      const context = await this.options.syncer.loadMessages(chunk);
      for (const messageId of chunk) {
        const join = context.joins.get(messageId);
        // A vanished or newly ineligible source message is the deletion
        // sweep's business; the refresh never deletes.
        if (!join || join.message.isDraft || join.message.messageCampaignId !== null) {
          result.missing += 1;
          continue;
        }
        try {
          const outcome = await this.options.syncer.upsertMessage(messageId, context);
          if (outcome === "unchanged") result.unchanged += 1;
          else if (outcome === "duplicate") result.duplicates += 1;
          else result.updated += 1;
        } catch (error) {
          // A permanent API, permission, or schema fault is not a per-record
          // problem: it stops the pass so the connector can fail closed (§10).
          if (isFatalTwentyError(error)) throw error;
          result.failed += 1;
          logEvent({
            category: error instanceof TwentyRequestError ? error.category : "internal_error",
            event: "email_refresh_failed",
            messageId,
            status: "skipped",
          }, this.options.writeLog);
        }
      }
    }

    logEvent({
      count: result.missing,
      event: "email_refresh_completed",
      mode,
      scannedCount: result.scanned,
      status: result.failed > 0 ? "degraded" : "ok",
      updatedCount: result.updated,
    }, this.options.writeLog);
    return result;
  }
}
