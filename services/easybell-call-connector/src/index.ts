import { Redis } from "ioredis";
import { AmiClient } from "./ami.js";
import { CallStatusTracker } from "./call-status.js";
import type { FinalizedCallEnvelope } from "./calls.js";
import { loadConfig } from "./config.js";
import { CallCorrelator } from "./correlation.js";
import type { AmiFrame } from "./frames.js";
import { amiReadiness, createHealthServer } from "./health.js";
import { logEvent } from "./logger.js";
import { CallOutbox } from "./outbox.js";
import { TwentyClient } from "./twenty.js";
import { CallDeliveryWorker } from "./worker.js";

const config = loadConfig();
let client: AmiClient | undefined;
const statusTracker = new CallStatusTracker();
let correlator: CallCorrelator | undefined;
let redis: Redis | undefined;
let worker: CallDeliveryWorker | undefined;
let workerPromise: Promise<void> | undefined;
let correlationTimer: NodeJS.Timeout | undefined;
let statusSweepTimer: NodeJS.Timeout | undefined;
let syncReady = !config.callSyncEnabled;

if (config.amiEnabled) {
  if (!config.amiTls) {
    logEvent({ event: "ami_plaintext_enabled", status: "acknowledged" });
  }
  client = new AmiClient({
    host: config.amiHost,
    port: config.amiPort,
    username: config.amiUsername!,
    secret: config.amiSecret!,
    tls: config.amiTls,
    staleAfterMs: config.staleAfterMs,
  });
  client.on("connectionError", () => {
    logEvent({ category: "connection_error", event: "ami_connection_failed", status: "retrying" });
  });
  client.on("status", (status: { connected: boolean; authenticated: boolean }) => {
    if (!status.connected) {
      statusTracker.discardActiveCalls();
      correlator?.discardActiveCalls();
    }
    logEvent({
      authenticated: status.authenticated,
      connected: status.connected,
      event: "ami_connection_status",
      status: status.authenticated ? "ready" : "unavailable",
    });
  });
} else {
  logEvent({ event: "ami_connector_staged", status: "disabled" });
}

if (config.callSyncEnabled) {
  const redisUrl = config.redisUrl;
  const accountNamespace = config.accountNamespace;
  const twentyBaseUrl = config.twentyBaseUrl;
  const twentyApiKey = config.twentyApiKey;
  if (!redisUrl || !accountNamespace || !twentyBaseUrl || !twentyApiKey) {
    throw new Error("Call synchronization configuration is incomplete");
  }
  redis = new Redis(redisUrl, { enableReadyCheck: true, maxRetriesPerRequest: null });
  redis.on("ready", () => {
    syncReady = true;
  });
  redis.on("close", () => {
    syncReady = false;
  });
  redis.on("error", () => {
    syncReady = false;
    logEvent({ category: "redis_error", event: "call_sync_dependency_error", status: "retrying" });
  });
  const outbox = new CallOutbox(redis);
  await outbox.assertReady();
  syncReady = true;
  const callCorrelator = new CallCorrelator({
    accountNamespace,
    defaultCountry: config.defaultCountry,
    destinationNumberFields: config.destinationNumberFields,
    internalNumberMap: config.internalNumberMap,
    quietPeriodMs: config.quietPeriodMs,
    sourceNumberFields: config.sourceNumberFields,
  });
  correlator = callCorrelator;
  const synchronizer = new TwentyClient({
    apiKey: twentyApiKey,
    baseUrl: twentyBaseUrl,
    defaultCountry: config.defaultCountry,
  });
  worker = new CallDeliveryWorker({ outbox, synchronizer });
  workerPromise = worker.start();

  const pendingAdmissions = new Map<string, FinalizedCallEnvelope>();
  let admissionRunning = false;
  const flush = async () => {
    if (admissionRunning) return;
    admissionRunning = true;
    try {
      if (pendingAdmissions.size === 0) {
        const batch = callCorrelator.finalizeDue();
        for (const failure of batch.failures) {
          logEvent({
            category: failure.category,
            event: "call_correlation_failed",
            jobId: failure.jobId,
            status: "discarded",
          });
        }
        for (const diagnostics of batch.diagnostics) {
          logEvent({ ...diagnostics, event: "call_finalized", status: "classified" });
        }
        for (const envelope of batch.envelopes) {
          pendingAdmissions.set(envelope.providerCallKey, envelope);
        }
      }
      for (const [jobId, envelope] of pendingAdmissions) {
        try {
          const result = await outbox.enqueue(envelope);
          pendingAdmissions.delete(jobId);
          syncReady = true;
          logEvent({ event: "call_outbox_accepted", jobId, status: result.toLowerCase() });
        } catch (error) {
          if (error instanceof Error && error.message === "Provider-key payload conflict") {
            pendingAdmissions.delete(jobId);
            logEvent({
              category: "payload_conflict",
              event: "call_outbox_conflict",
              jobId,
              status: "reconciliation_required",
            });
          } else {
            syncReady = false;
            logEvent({
              category: "outbox_admission_error",
              event: "call_outbox_admission_failed",
              jobId,
              status: "retrying",
            });
            break;
          }
        }
      }
    } finally {
      admissionRunning = false;
    }
  };
  client?.on("frame", (frame: AmiFrame) => callCorrelator.ingest(frame));
  correlationTimer = setInterval(() => void flush(), 1_000);
} else if (config.amiEnabled) {
  client?.on("frame", (frame: AmiFrame) => statusTracker.ingest(frame));
  statusSweepTimer = setInterval(() => {
    for (const finalizedStatus of statusTracker.sweep()) {
      logEvent({ event: "ami_call_classified", status: finalizedStatus.status });
    }
  }, 1_000);
}

client?.start();

const healthServer = createHealthServer(config.port, () =>
  amiReadiness(
    config.amiEnabled,
    client?.getStatus() ?? { connected: false, authenticated: false },
    Date.now(),
    config.staleAfterMs,
    syncReady,
  ),
);
logEvent({ event: "health_server_listening", port: config.port, status: "ready" });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  syncReady = false;
  logEvent({ event: "connector_shutdown", signal, status: "stopping" });
  clearInterval(correlationTimer);
  clearInterval(statusSweepTimer);
  client?.stop();
  worker?.stop();
  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();
  await new Promise<void>((resolve) => healthServer.close(() => resolve()));
  await workerPromise;
  if (redis) await redis.quit();
  clearTimeout(forceExit);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
