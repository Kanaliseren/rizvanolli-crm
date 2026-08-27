import assert from "node:assert/strict";
import test from "node:test";
import { logEvent } from "../src/logger.js";

test("drops secrets, phone data, transcripts, paths, and request URLs", () => {
  let line = "";
  logEvent({
    apiKey: "secret",
    event: "safe_event",
    externalPhone: "sensitive",
    jobId: "opaque",
    path: "/easybell/recordings?token=secret",
    transcript: "sensitive",
  }, (value) => { line = value; });
  assert.match(line, /safe_event/);
  assert.match(line, /opaque/);
  assert.doesNotMatch(line, /secret|sensitive|path|transcript|apiKey/);
});
