import Redis from "ioredis";
import { loadConfig } from "./config.js";
import { Outbox } from "./outbox.js";

const [, , command, id] = process.argv;
if (!new Set(["list", "retry", "discard"]).has(command) || (command !== "list" && !id)) {
  throw new Error("Usage: npm run admin -- list | retry <job-id> | discard <job-id>");
}

const config = loadConfig();
const redis = new Redis(config.redisUrl, { enableReadyCheck: true, maxRetriesPerRequest: null });
const outbox = new Outbox(redis);

try {
  await outbox.assertReady();
  if (command === "list") {
    process.stdout.write(`${JSON.stringify(await outbox.listDeadLetters())}\n`);
  } else if (command === "retry") {
    await outbox.retryDeadLetter(id);
    process.stdout.write('{"status":"queued"}\n');
  } else {
    await outbox.discardDeadLetter(id);
    process.stdout.write('{"status":"discarded"}\n');
  }
} finally {
  await redis.quit();
}
