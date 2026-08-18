import { Redis } from "ioredis";
import { loadConfig } from "./config.js";
import { createHealthServer, inboxReadiness, type InboxHealth } from "./health.js";
import { logEvent } from "./logger.js";
import { ReconcileRunner, type PendingSweep } from "./reconcile.js";
import { RefreshRunner } from "./refresh.js";
import { InboxState } from "./state.js";
import { EmailSyncer } from "./sync.js";
import { isFatalTwentyError, RequestBudgeter, TwentyClient, TwentyRequestError } from "./twenty.js";

const config = loadConfig();

const readiness: InboxHealth = {
  forceReconcileNonceSpent: false,
  ingestStalled: false,
  quarantineCount: 0,
  redisReady: !config.emailSyncEnabled,
  shuttingDown: false,
  sourceCrawlFailed: false,
  syncEnabled: config.emailSyncEnabled,
  syncHalted: false,
};
const staleAfterMs = Math.max(config.pollIntervalMs * 3, 300_000);

let redis: Redis | undefined;
let pollTimer: NodeJS.Timeout | undefined;
let scheduleTimer: NodeJS.Timeout | undefined;
let inFlight: Promise<void> = Promise.resolve();

if (!config.emailSyncEnabled) {
  logEvent({ event: "email_connector_staged", status: "disabled" });
} else {
  const redisUrl = config.redisUrl;
  const twentyApiKey = config.twentyApiKey;
  const twentyBaseUrl = config.twentyBaseUrl;
  if (!redisUrl || !twentyApiKey || !twentyBaseUrl) {
    throw new Error("Email synchronization configuration is incomplete");
  }

  redis = new Redis(redisUrl, { enableReadyCheck: true, maxRetriesPerRequest: null });
  redis.on("ready", () => {
    readiness.redisReady = true;
  });
  redis.on("close", () => {
    readiness.redisReady = false;
  });
  redis.on("error", () => {
    readiness.redisReady = false;
    logEvent({ category: "redis_error", event: "email_sync_dependency_error", status: "retrying" });
  });

  const state = new InboxState(redis);
  await state.assertReady();
  readiness.redisReady = true;
  readiness.quarantineCount = await state.quarantineCount();
  if (config.forceReconcile) {
    readiness.forceReconcileNonceSpent = await state.isNonceSpent(config.forceReconcile);
  }

  const client = new TwentyClient({
    apiKey: twentyApiKey,
    baseUrl: twentyBaseUrl,
    budgeter: new RequestBudgeter({ requestsPerMinute: config.throttleRpm }),
    pageSize: config.pageSize,
  });
  const syncer = new EmailSyncer({
    bodyMaxBytes: config.bodyMaxBytes,
    client,
    pageSize: config.pageSize,
    quarantineAfterMs: config.quarantineAfterMs,
    state,
  });
  const refresh = new RefreshRunner({
    chunkSize: config.pageSize,
    client,
    refreshWindowDays: config.refreshWindowDays,
    syncer,
  });
  const reconcile = new ReconcileRunner({
    client,
    deleteGuardPct: config.deleteGuardPct,
    retainOrphans: config.retainOrphans,
    state,
    ...(config.forceReconcile ? { forceReconcile: config.forceReconcile } : {}),
  });

  const runExclusive = (run: () => Promise<void>): void => {
    inFlight = inFlight.then(run, run);
  };

  /**
   * §10: a permanent source, API, permission, or schema fault stops the
   * connector read-only and loud. No further tick, refresh, or deletion sweep
   * runs, so nothing is written or deleted, and `/readyz` degrades until an
   * operator has dealt with it.
   */
  const halt = (error: unknown): void => {
    readiness.syncHalted = true;
    readiness.haltCategory = error instanceof TwentyRequestError ? error.category : "internal_error";
    clearInterval(pollTimer);
    clearInterval(scheduleTimer);
    logEvent({
      category: readiness.haltCategory,
      event: "email_sync_halted",
      status: "fail_closed",
    });
  };

  const tick = async (): Promise<void> => {
    if (readiness.shuttingDown || readiness.syncHalted) return;
    const startedAt = Date.now();
    try {
      const result = await syncer.tick();
      readiness.ingestStalled = result.stalled;
      readiness.quarantineCount = await state.quarantineCount();
      readiness.lastTickAt = Date.now();
      logEvent({
        createdCount: result.created,
        durationMs: Date.now() - startedAt,
        event: "email_sync_tick",
        page: result.pages,
        quarantinedCount: result.quarantined,
        requestCount: client.requestCount,
        skippedCount: result.skipped,
        status: result.stalled ? "stalled" : "ok",
        updatedCount: result.updated,
      });
    } catch (error) {
      if (isFatalTwentyError(error)) {
        halt(error);
        return;
      }
      logEvent({ category: "sync_error", event: "email_sync_failed", status: "retrying" });
    }
  };

  // The daily sweep's two crawls must be at least ten minutes apart, and that
  // gap is spent *between* scheduler passes rather than inside one job: every
  // job runs on the same serialized queue, so sleeping through the gap would
  // suspend ingest for over ten minutes once a day.
  let pendingSweep: PendingSweep | null = null;

  const runSchedule = async (): Promise<void> => {
    if (readiness.shuttingDown || readiness.syncHalted) return;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    try {
      if (now.getUTCHours() === 2 && await state.claimDailyMarker("nightly-refresh", day)) {
        await refresh.run("window");
      }
      if (
        now.getUTCDay() === 0 && now.getUTCHours() === 4 &&
        await state.claimDailyMarker("weekly-refresh", day)
      ) {
        await refresh.run("all");
      }
      if (
        pendingSweep === null && now.getUTCHours() === 3 &&
        await state.claimDailyMarker("daily-reconcile", day)
      ) {
        pendingSweep = await reconcile.start(now.getTime());
        readiness.sourceCrawlFailed = pendingSweep === null;
        if (pendingSweep === null) {
          logEvent({
            category: reconcile.startFailureCategory ?? "internal_error",
            event: "email_reconcile_aborted",
            status: "crawl_failed",
          });
        }
      } else if (pendingSweep && now.getTime() - pendingSweep.startedAt >= reconcile.crawlGapMs) {
        const sweep = pendingSweep;
        pendingSweep = null;
        const result = await reconcile.finish(sweep, now.getTime());
        readiness.sourceCrawlFailed = result.sourceCrawlFailed;
        if (config.forceReconcile) {
          readiness.forceReconcileNonceSpent = await state.isNonceSpent(config.forceReconcile);
        }
      }
    } catch (error) {
      if (isFatalTwentyError(error)) {
        halt(error);
        return;
      }
      logEvent({ category: "schedule_error", event: "email_schedule_failed", status: "retrying" });
    }
  };

  runExclusive(tick);
  pollTimer = setInterval(() => runExclusive(tick), config.pollIntervalMs);
  scheduleTimer = setInterval(() => runExclusive(runSchedule), 60_000);
}

const healthServer = createHealthServer(config.port, () =>
  inboxReadiness(readiness, Date.now(), staleAfterMs));
logEvent({ event: "health_server_listening", port: config.port, status: "ready" });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  readiness.shuttingDown = true;
  logEvent({ event: "connector_shutdown", signal, status: "stopping" });
  clearInterval(pollTimer);
  clearInterval(scheduleTimer);
  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();
  await new Promise<void>((resolve) => healthServer.close(() => resolve()));
  await inFlight;
  if (redis) await redis.quit();
  clearTimeout(forceExit);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
