import { Redis } from "ioredis";
import { loadConfig } from "./config.js";
import { DeepgramClient } from "./deepgram.js";
import { logEvent } from "./logger.js";
import { RecordingOutbox } from "./outbox.js";
import { createIngestServer } from "./server.js";
import { AudioStorage } from "./storage.js";
import { Summarizer } from "./summary.js";
import { TwentyClient } from "./twenty.js";
import { RecordingWorker } from "./worker.js";

const config = loadConfig();
const redis = new Redis(config.redisUrl, {
  enableOfflineQueue: false,
  lazyConnect: true,
  maxRetriesPerRequest: 1,
});
redis.on("error", () => logEvent({ category: "redis_error", event: "dependency_error", provider: "redis" }));
await redis.connect();

const outbox = new RecordingOutbox(redis);
const storage = new AudioStorage(config.s3);
await storage.assertVersioningEnabled();
await storage.sweepExpired();
let retentionHealthy = true;
const twenty = new TwentyClient({ apiKey: config.twentyApiKey, baseUrl: config.twentyBaseUrl });
const worker = new RecordingWorker({
  config,
  deepgram: new DeepgramClient({ apiKey: config.deepgramApiKey }),
  outbox,
  storage,
  summarizer: new Summarizer({ baseUrl: config.cliproxyBaseUrl }),
  twenty,
});
const ingest = createIngestServer({ config, outbox, retentionReady: () => retentionHealthy, storage });
await ingest.initialize();
ingest.server.listen(config.port, "0.0.0.0", () => {
  logEvent({ event: "server_listening", status: "ready" });
});
const workerPromise = worker.start();
const sweepTimer = setInterval(() => {
  void storage.sweepExpired()
    .then(() => { retentionHealthy = true; })
    .catch(() => {
      retentionHealthy = false;
      logEvent({ category: "s3_sweep_failed", event: "dependency_error", provider: "s3" });
    });
}, 6 * 60 * 60_000);
sweepTimer.unref();

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  ingest.setNotReady();
  worker.stop();
  clearInterval(sweepTimer);
  logEvent({ event: "shutdown", signal, status: "stopping" });
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
  await workerPromise;
  await redis.quit();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal).finally(() => process.exit(0));
  });
}
