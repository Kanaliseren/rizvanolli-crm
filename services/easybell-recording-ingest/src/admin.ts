import { Redis } from "ioredis";
import { loadConfig } from "./config.js";
import { RecordingOutbox } from "./outbox.js";

const [command, id] = process.argv.slice(2);
if (command !== "list" && command !== "retry") throw new Error("Usage: admin list | admin retry <opaque-job-id>");
if (command === "retry" && !id) throw new Error("Usage: admin retry <opaque-job-id>");

const config = loadConfig();
const redis = new Redis(config.redisUrl, { enableOfflineQueue: false, lazyConnect: true, maxRetriesPerRequest: 1 });
await redis.connect();
try {
  const outbox = new RecordingOutbox(redis);
  await outbox.assertReady();
  if (command === "list") {
    process.stdout.write(`${JSON.stringify(await outbox.listFailed())}\n`);
  } else {
    await outbox.retryFailed(id!);
    process.stdout.write(`${JSON.stringify({ id, status: "queued" })}\n`);
  }
} finally {
  await redis.quit();
}
