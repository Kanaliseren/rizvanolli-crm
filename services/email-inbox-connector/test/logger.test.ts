import assert from "node:assert/strict";
import { test } from "vitest";
import { logEvent } from "../src/logger.js";

const handle = ["ada", "@", "example", ".invalid"].join("");
const subject = "Quarterly numbers for Acme";

test("structured logs keep counts and identifiers", () => {
  let line = "";
  logEvent({
    category: "network_error",
    count: 3,
    event: "email_sync_tick",
    messageId: "11111111-1111-4111-8111-111111111111",
    status: "ok",
  }, (value) => {
    line = value;
  });
  const parsed = JSON.parse(line) as Record<string, unknown>;
  assert.equal(parsed.category, "network_error");
  assert.equal(parsed.count, 3);
  assert.equal(parsed.messageId, "11111111-1111-4111-8111-111111111111");
  assert.equal(typeof parsed.time, "string");
});

test("structured logs discard subjects, bodies, handles, names, and errors", () => {
  let line = "";
  logEvent({
    body: `Hi, ${subject}`,
    displayName: "Ada Lovelace",
    error: `send to ${handle} failed`,
    event: "email_sync_tick",
    fromHandle: handle,
    message: subject,
    name: subject,
    payload: { recipients: handle, subject },
    recipients: handle,
    subject,
    teamMembers: handle,
  }, (value) => {
    line = value;
  });
  const parsed = JSON.parse(line) as Record<string, unknown>;
  assert.equal(parsed.event, "email_sync_tick");
  for (const field of [
    "body",
    "displayName",
    "error",
    "fromHandle",
    "message",
    "name",
    "payload",
    "recipients",
    "subject",
    "teamMembers",
  ]) {
    assert.equal(parsed[field], undefined, `${field} must not be logged`);
  }
  assert.equal(line.includes(handle), false);
  assert.equal(line.includes(subject), false);
  assert.equal(line.includes("Ada"), false);
});

test("undefined allowlisted fields are omitted rather than serialized as null", () => {
  let line = "";
  logEvent({ count: undefined, event: "email_sync_tick" }, (value) => {
    line = value;
  });
  assert.equal(Object.hasOwn(JSON.parse(line) as object, "count"), false);
});
