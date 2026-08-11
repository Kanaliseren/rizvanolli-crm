import assert from "node:assert/strict";
import test from "node:test";
import { AmiFrameDecoder, anonymizeFrame, parseAmiFrames } from "../src/frames.js";

test("parses complete frames and keeps a partial tail", () => {
  const parsed = parseAmiFrames(
    "Asterisk Call Manager/6.0\r\n\r\nEvent: DialBegin\r\nLinkedid: 123\r\n\r\nEvent: Han",
  );
  assert.deepEqual(parsed.frames, [{ Event: "DialBegin", Linkedid: "123" }]);
  assert.equal(parsed.rest, "Event: Han");
});

test("redacts identifiers while retaining event semantics", () => {
  const frame = anonymizeFrame(
    { Event: "DialEnd", Linkedid: "private-id", CallerIDNum: "+31612345678", DialStatus: "BUSY" },
    "test-key",
  );
  assert.equal(frame.Event, "DialEnd");
  assert.equal(frame.DialStatus, "BUSY");
  assert.notEqual(frame.Linkedid, "private-id");
  assert.notEqual(frame.CallerIDNum, "+31612345678");
  assert.equal(frame.Linkedid.length, 16);
});

test("redacts free-form AMI messages", () => {
  const frame = anonymizeFrame({ Response: "Error", Message: "caller +31612345678" }, "test-key");
  assert.equal(frame.Response, "Error");
  assert.notEqual(frame.Message, "caller +31612345678");
});

test("rejects an oversized unterminated frame", () => {
  assert.throws(() => parseAmiFrames("x".repeat(33), 32), /byte limit/);
});

test("decoder reset prevents partial frames crossing connections", () => {
  const decoder = new AmiFrameDecoder();
  assert.deepEqual(decoder.push("Event: Dial"), []);
  decoder.reset();
  assert.deepEqual(decoder.push("End\r\n\r\n"), []);
});
