import assert from "node:assert/strict";
import { test } from "vitest";
import { ReconcileRunner } from "../src/reconcile.js";
import { TwentyRequestError, type CrawledEmail, type CrawledMessage } from "../src/twenty.js";

function sourceMessage(id: string, overrides: Partial<CrawledMessage> = {}): CrawledMessage {
  return { id, isDraft: false, messageCampaignId: null, ...overrides };
}

function replica(sourceMessageId: string): CrawledEmail {
  return { id: `email-${sourceMessageId}`, sourceMessageId };
}

class FakeSource {
  crawls: CrawledMessage[][] = [];
  destroyed: string[] = [];
  emails: CrawledEmail[] = [];
  crawlError: Error | null = null;
  destroyError: Error | null = null;
  private crawlIndex = 0;

  async crawlMessages(): Promise<CrawledMessage[]> {
    if (this.crawlError) throw this.crawlError;
    const crawl = this.crawls[Math.min(this.crawlIndex, this.crawls.length - 1)] ?? [];
    this.crawlIndex += 1;
    return crawl;
  }

  async crawlEmails(): Promise<CrawledEmail[]> {
    return this.emails;
  }

  async destroyEmail(id: string): Promise<string> {
    if (this.destroyError) throw this.destroyError;
    this.destroyed.push(id);
    return id;
  }
}

class FakeState {
  excluded = new Set<string>();
  rescans: number[] = [];
  lastRescan = 0;
  spent = new Map<string, number>();

  async excludedMessageIds() {
    return this.excluded;
  }

  async isNonceSpent(nonce: string) {
    return this.spent.has(nonce);
  }

  async spendNonce(nonce: string, now: number) {
    this.spent.set(nonce, now);
  }

  async lastRescanAt() {
    return this.lastRescan;
  }

  async recordRescan(now: number) {
    this.rescans.push(now);
    this.lastRescan = now;
  }
}

function runner(
  source: FakeSource,
  state: FakeState,
  overrides: Record<string, unknown> = {},
): { runner: ReconcileRunner; sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    runner: new ReconcileRunner({
      client: source,
      deleteGuardPct: 20,
      retainOrphans: false,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
      state,
      writeLog: () => {},
      ...overrides,
    }),
    sleeps,
  };
}

const now = Date.parse("2026-08-18T03:00:00.000Z");

test("a record is deletable only when absent from both crawls, ten minutes apart", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"].map((id) => sourceMessage(id)),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"].map((id) => sourceMessage(id)),
  ];
  // m10 is missing from the second crawl only, m11 from both.
  source.emails = [...source.crawls[0]!.map((row) => replica(row.id)), replica("m11")];

  const { runner: subject, sleeps } = runner(source, state);
  const result = await subject.run(now);

  assert.deepEqual(source.destroyed, ["email-m11"]);
  assert.equal(result.deletableCount, 1);
  assert.equal(result.deletedCount, 1);
  assert.equal(result.aborted, false);
  assert.deepEqual(sleeps, [10 * 60 * 1_000]);
});

test("the two crawls are separate jobs, so the ten-minute gap blocks no sync tick", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"].map((id) => sourceMessage(id)),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"].map((id) => sourceMessage(id)),
  ];
  source.emails = [...source.crawls[0]!.map((row) => replica(row.id)), replica("m11")];

  const { runner: subject, sleeps } = runner(source, state);
  const pending = await subject.start(now);
  assert.ok(pending);
  assert.equal(pending.startedAt, now);
  assert.equal(subject.crawlGapMs, 10 * 60 * 1_000);
  // Nothing is destroyed by the first crawl alone, and nothing sleeps.
  assert.deepEqual(source.destroyed, []);
  assert.deepEqual(sleeps, []);

  const result = await subject.finish(pending, now + subject.crawlGapMs);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(source.destroyed, ["email-m11"]);
  assert.equal(result.deletedCount, 1);
});

test("a failed first crawl yields no pending sweep and records the category", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawlError = new TwentyRequestError("http_500", true);

  const { runner: subject } = runner(source, state);
  assert.equal(await subject.start(now), null);
  assert.equal(subject.startFailureCategory, "http_500");
});

test("the delete guard aborts a mass deletion and destroys nothing", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [[sourceMessage("m1")], [sourceMessage("m1")]];
  source.emails = ["m1", "m2", "m3", "m4"].map(replica);

  const result = await runner(source, state).runner.run(now);
  assert.equal(result.aborted, true);
  assert.equal(result.category, "delete_guard_tripped");
  assert.equal(result.deletableCount, 3);
  assert.deepEqual(source.destroyed, []);
});

test("FORCE_RECONCILE authorizes exactly one override sweep and refuses reuse", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [[sourceMessage("m1")], [sourceMessage("m1")]];
  source.emails = ["m1", "m2", "m3", "m4"].map(replica);

  const first = await runner(source, state, { forceReconcile: "2026-08-18-removal" }).runner
    .run(now);
  assert.equal(first.aborted, false);
  assert.deepEqual(source.destroyed, ["email-m2", "email-m3", "email-m4"]);
  assert.equal(await state.isNonceSpent("2026-08-18-removal"), true);

  source.destroyed = [];
  source.emails = ["m1", "m2", "m3", "m4"].map(replica);
  const second = await runner(source, state, { forceReconcile: "2026-08-18-removal" }).runner
    .run(now + 86_400_000);
  assert.equal(second.aborted, true);
  assert.equal(second.category, "force_reconcile_nonce_spent");
  assert.deepEqual(source.destroyed, []);
});

test("a failed source crawl suspends the sweep instead of deleting", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [[sourceMessage("m1")]];
  source.emails = ["m1", "m2"].map(replica);
  source.crawlError = new TwentyRequestError("graphql_error", true);

  const result = await runner(source, state).runner.run(now);
  assert.equal(result.aborted, true);
  assert.equal(result.sourceCrawlFailed, true);
  assert.equal(result.category, "graphql_error");
  assert.deepEqual(source.destroyed, []);
});

test("RETAIN_ORPHANS keeps orphaned replicas instead of destroying them", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [[sourceMessage("m1")], [sourceMessage("m1")]];
  source.emails = ["m1", "m2"].map(replica);

  const result = await runner(source, state, { retainOrphans: true }).runner.run(now);
  assert.equal(result.deletableCount, 1);
  assert.equal(result.deletedCount, 0);
  assert.deepEqual(source.destroyed, []);
});

test("an unexplained deficit schedules a rescan at most once per day", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  const crawl = ["m1", "m2", "m3"].map((id) => sourceMessage(id));
  source.crawls = [crawl, crawl];
  source.emails = [replica("m1")];

  const first = await runner(source, state).runner.run(now);
  assert.equal(first.expectedCount, 3);
  assert.equal(first.actualCount, 1);
  assert.equal(first.unexplainedDeficit, 2);
  assert.equal(first.rescanScheduled, true);
  assert.deepEqual(state.rescans, [now]);

  const second = await runner(source, state).runner.run(now + 60_000);
  assert.equal(second.rescanScheduled, false);
  assert.deepEqual(state.rescans, [now]);

  const nextDay = await runner(source, state).runner.run(now + 86_400_000);
  assert.equal(nextDay.rescanScheduled, true);
  assert.deepEqual(state.rescans, [now, now + 86_400_000]);
});

test("a quarantine-explained deficit is reported and never rescanned", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  const crawl = ["m1", "m2", "m3"].map((id) => sourceMessage(id));
  source.crawls = [crawl, crawl];
  source.emails = [replica("m1"), replica("m2")];
  state.excluded = new Set(["m3"]);

  const result = await runner(source, state).runner.run(now);
  assert.equal(result.explainedCount, 1);
  assert.equal(result.expectedCount, 2);
  assert.equal(result.actualCount, 2);
  assert.equal(result.unexplainedDeficit, 0);
  assert.equal(result.rescanScheduled, false);
  assert.deepEqual(state.rescans, []);
});

test("drafts and campaign mail are excluded from the expected count", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  const crawl = [
    sourceMessage("m1"),
    sourceMessage("m2", { isDraft: true }),
    sourceMessage("m3", { messageCampaignId: "campaign-1" }),
  ];
  source.crawls = [crawl, crawl];
  source.emails = [replica("m1")];

  const result = await runner(source, state).runner.run(now);
  assert.equal(result.expectedCount, 1);
  assert.equal(result.unexplainedDeficit, 0);
  assert.equal(result.rescanScheduled, false);
});

test("a destroy failure aborts the sweep and reports how far it got", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.crawls = [[sourceMessage("m1")], [sourceMessage("m1")]];
  source.emails = ["m1", "m2", "m3", "m4", "m5", "m6"].map(replica);
  source.destroyError = new TwentyRequestError("http_500", true);

  const result = await runner(source, state, { deleteGuardPct: 100 }).runner.run(now);
  assert.equal(result.aborted, true);
  assert.equal(result.category, "http_500");
  assert.equal(result.deletedCount, 0);
});
