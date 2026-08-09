import assert from "node:assert/strict";
import test from "node:test";
import { logEvent } from "../src/logger.js";

test("structured logs drop sensitive and unknown fields", () => {
  let output;
  logEvent(
    {
      event: "delivery_succeeded",
      jobId: "abc",
      recipientAddress: "person@example.com",
      subject: "Reset secret-token",
      body: "test-only-sensitive-body",
      apiKey: "test-only-sensitive-token",
    },
    (value) => {
      output = value;
    },
  );
  assert.deepEqual(JSON.parse(output), { event: "delivery_succeeded", jobId: "abc" });
  assert.doesNotMatch(output, /person|Reset|sensitive/);
});
