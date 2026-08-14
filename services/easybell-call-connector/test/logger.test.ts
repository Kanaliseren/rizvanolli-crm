import assert from "node:assert/strict";
import test from "node:test";
import { logEvent } from "../src/logger.js";

test("structured logs discard phone numbers, payloads, and arbitrary errors", () => {
  let line = "";
  const phone = ["+1", "202", "555", "0123"].join("");
  logEvent({
    category: "test_category",
    error: `provider returned ${phone}`,
    event: "test_event",
    payload: { CallerIDNum: phone },
    status: "testing",
  }, (value) => {
    line = value;
  });
  const parsed = JSON.parse(line) as Record<string, unknown>;
  assert.equal(parsed.category, "test_category");
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.payload, undefined);
  assert.equal(line.includes(phone), false);
});
