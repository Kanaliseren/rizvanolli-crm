import { createServer } from "node:http";
import Redis from "ioredis";
import { loadConfig } from "./config.js";
import { logEvent } from "./logger.js";
import { Outbox } from "./outbox.js";
import { createSmtpServer } from "./smtp.js";
import { DeliveryWorker } from "./worker.js";

const config = loadConfig();
const redis = new Redis(config.redisUrl, {
  enableReadyCheck: true,
  maxRetriesPerRequest: null,
});
const outbox = new Outbox(redis);
await outbox.assertReady();

const smtp = createSmtpServer({ config, outbox });
const worker = new DeliveryWorker({ apiKey: config.resendApiKey, outbox });
let smtpReady = false;

const health = createServer(async (request, response) => {
  if (request.url !== "/healthz") {
    response.writeHead(404).end();
    return;
  }
  try {
    if (!smtpReady || !worker.running || (await redis.ping()) !== "PONG") throw new Error("not ready");
    response.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
  } catch {
    response.writeHead(503, { "content-type": "application/json" }).end('{"status":"unavailable"}');
  }
});

await new Promise((resolve, reject) => {
  smtp.once("error", reject);
  smtp.listen(config.smtpPort, "::", () => {
    smtp.off("error", reject);
    smtpReady = true;
    resolve();
  });
});
await new Promise((resolve, reject) => {
  health.once("error", reject);
  health.listen(config.httpPort, "::", resolve);
});
const workerPromise = worker.start();
logEvent({ event: "bridge_started", status: "ready" });

const shutdown = async () => {
  smtpReady = false;
  worker.stop();
  await Promise.all([
    new Promise((resolve) => smtp.close(resolve)),
    new Promise((resolve) => health.close(resolve)),
  ]);
  await workerPromise;
  await redis.quit();
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
