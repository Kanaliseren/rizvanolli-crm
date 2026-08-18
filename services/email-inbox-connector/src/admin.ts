import { Redis } from "ioredis";
import { loadConfig } from "./config.js";
import { RefreshRunner } from "./refresh.js";
import { InboxState } from "./state.js";
import { EmailSyncer } from "./sync.js";
import { RequestBudgeter, TwentyClient } from "./twenty.js";

const USAGE =
  "Usage: npm run admin -- list | retry <message-id> | discard <message-id> | reset-cursor | reproject-all";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const [, , command, id] = process.argv;
const commands = new Set(["list", "retry", "discard", "reset-cursor", "reproject-all"]);
if (!commands.has(command ?? "")) throw new Error(USAGE);
if ((command === "retry" || command === "discard") && !UUID.test(id ?? "")) {
  throw new Error(`${USAGE}\n<message-id> must be a source message UUID`);
}

const config = loadConfig();
// Administration deliberately does not require EMAIL_SYNC_ENABLED=true: the
// documented post-restore recovery and quarantine triage both run while the
// master switch is off. Only Redis is needed, because that is where cursor and
// quarantine state live.
if (!config.redisUrl) {
  throw new Error("REDIS_URL is required for inbox administration");
}
const redis = new Redis(config.redisUrl, { enableReadyCheck: true, maxRetriesPerRequest: null });
const state = new InboxState(redis);

try {
  await state.assertReady();
  if (command === "list") {
    process.stdout.write(`${JSON.stringify(await state.listQuarantine())}\n`);
  } else if (command === "retry" && id) {
    await state.releaseQuarantined(id);
    process.stdout.write('{"status":"queued"}\n');
  } else if (command === "discard" && id) {
    await state.discardQuarantined(id);
    process.stdout.write('{"status":"discarded"}\n');
  } else if (command === "reset-cursor") {
    await state.resetCursor();
    process.stdout.write('{"status":"reset"}\n');
  } else {
    const twentyApiKey = config.twentyApiKey;
    const twentyBaseUrl = config.twentyBaseUrl;
    if (!twentyApiKey || !twentyBaseUrl) {
      throw new Error("TWENTY_API_KEY and TWENTY_BASE_URL are required for reproject-all");
    }
    const client = new TwentyClient({
      apiKey: twentyApiKey,
      baseUrl: twentyBaseUrl,
      budgeter: new RequestBudgeter({ requestsPerMinute: config.throttleRpm }),
      pageSize: config.pageSize,
    });
    const result = await new RefreshRunner({
      chunkSize: config.pageSize,
      client,
      refreshWindowDays: config.refreshWindowDays,
      syncer: new EmailSyncer({
        bodyMaxBytes: config.bodyMaxBytes,
        client,
        pageSize: config.pageSize,
        quarantineAfterMs: config.quarantineAfterMs,
        state,
      }),
    }).run("all");
    process.stdout.write(`${JSON.stringify({ status: "reprojected", ...result })}\n`);
  }
} finally {
  await redis.quit();
}
