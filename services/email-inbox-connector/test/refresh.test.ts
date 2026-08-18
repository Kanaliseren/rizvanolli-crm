import assert from "node:assert/strict";
import { test } from "vitest";
import type { ExistingEmail, MessageJoin } from "../src/emails.js";
import { RefreshRunner } from "../src/refresh.js";
import type { PageContext, UpsertOutcome } from "../src/sync.js";
import { TwentyRequestError } from "../src/twenty.js";

function replica(sourceMessageId: string): ExistingEmail {
  return {
    body: "",
    companyId: null,
    direction: "INCOMING",
    fromHandle: "",
    fromName: "",
    id: `email-${sourceMessageId}`,
    name: "(no subject)",
    personId: null,
    receivedAt: "2026-08-18T10:00:00.000Z",
    recipients: "",
    sourceCursor: null,
    sourceMessageId,
    sourceThreadId: null,
    teamMembers: "",
  };
}

function join(id: string, overrides: Partial<MessageJoin["message"]> = {}): MessageJoin {
  return {
    associations: [],
    message: {
      id,
      isDraft: false,
      messageCampaignId: null,
      messageThreadId: null,
      receivedAt: "2026-08-18T10:00:00.000Z",
      subject: "Subject",
      text: null,
      ...overrides,
    },
    participants: [],
  };
}

function context(ids: string[], overrides: Record<string, Partial<MessageJoin["message"]>> = {}) {
  const joins = new Map<string, MessageJoin>();
  for (const id of ids) joins.set(id, join(id, overrides[id] ?? {}));
  return {
    companyByPersonId: new Map<string, string | null>(),
    existingBySourceMessageId: new Map<string, ExistingEmail[]>(),
    joins,
  } satisfies PageContext;
}

test("the nightly pass re-projects only records inside the refresh window", async () => {
  const windows: (string | null)[] = [];
  const outcomes: UpsertOutcome[] = ["updated", "unchanged"];
  const runner = new RefreshRunner({
    chunkSize: 60,
    client: {
      listEmailsReceivedSince: async (receivedSince) => {
        windows.push(receivedSince);
        return [replica("m1"), replica("m2")];
      },
    },
    refreshWindowDays: 90,
    syncer: {
      loadMessages: async (ids) => context(ids),
      upsertMessage: async () => outcomes.shift() ?? "unchanged",
    },
    writeLog: () => {},
  });

  const now = Date.parse("2026-08-18T00:00:00.000Z");
  const result = await runner.run("window", now);
  assert.equal(result.scanned, 2);
  assert.equal(result.updated, 1);
  assert.equal(result.unchanged, 1);
  assert.equal(windows[0], new Date(now - 90 * 24 * 60 * 60 * 1_000).toISOString());
});

test("the weekly pass covers all records regardless of age", async () => {
  const windows: (string | null)[] = [];
  const runner = new RefreshRunner({
    chunkSize: 60,
    client: {
      listEmailsReceivedSince: async (receivedSince) => {
        windows.push(receivedSince);
        return [replica("m1")];
      },
    },
    refreshWindowDays: 90,
    syncer: {
      loadMessages: async (ids) => context(ids),
      upsertMessage: async () => "updated",
    },
    writeLog: () => {},
  });

  await runner.run("all", Date.parse("2026-08-18T00:00:00.000Z"));
  assert.deepEqual(windows, [null]);
});

test("records are re-projected in chunks, never one request per record", async () => {
  const chunks: string[][] = [];
  const runner = new RefreshRunner({
    chunkSize: 2,
    client: { listEmailsReceivedSince: async () => ["m1", "m2", "m3"].map(replica) },
    refreshWindowDays: 90,
    syncer: {
      loadMessages: async (ids) => {
        chunks.push(ids);
        return context(ids);
      },
      upsertMessage: async () => "unchanged",
    },
    writeLog: () => {},
  });

  await runner.run("window");
  assert.deepEqual(chunks, [["m1", "m2"], ["m3"]]);
});

test("a vanished or newly ineligible source message is left to the deletion sweep", async () => {
  const upserted: string[] = [];
  const runner = new RefreshRunner({
    chunkSize: 60,
    client: { listEmailsReceivedSince: async () => ["m1", "m2", "m3"].map(replica) },
    refreshWindowDays: 90,
    syncer: {
      loadMessages: async () => context(["m1", "m2"], { m2: { isDraft: true } }),
      upsertMessage: async (messageId) => {
        upserted.push(messageId);
        return "updated";
      },
    },
    writeLog: () => {},
  });

  const result = await runner.run("window");
  assert.deepEqual(upserted, ["m1"]);
  assert.equal(result.missing, 2);
  assert.equal(result.updated, 1);
});

test("one failing record does not abort the pass", async () => {
  const lines: string[] = [];
  const runner = new RefreshRunner({
    chunkSize: 60,
    client: { listEmailsReceivedSince: async () => ["m1", "m2"].map(replica) },
    refreshWindowDays: 90,
    syncer: {
      loadMessages: async (ids) => context(ids),
      upsertMessage: async (messageId) => {
        if (messageId === "m1") throw new TwentyRequestError("http_500", true);
        return "updated";
      },
    },
    writeLog: (line) => lines.push(line),
  });

  const result = await runner.run("window");
  assert.equal(result.failed, 1);
  assert.equal(result.updated, 1);
  const failure = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  assert.equal(failure.category, "http_500");
  assert.equal(failure.messageId, "m1");
});
