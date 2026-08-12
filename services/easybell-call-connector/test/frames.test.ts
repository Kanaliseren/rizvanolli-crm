import assert from "node:assert/strict";
import test from "node:test";
import { AmiFrameDecoder, parseAmiFrames } from "../src/frames.js";

test("parses complete frames and keeps a partial tail", () => {
  const parsed = parseAmiFrames(
    "Asterisk Call Manager/6.0\r\n\r\nEvent: DialBegin\r\nLinkedid: 123\r\n\r\nEvent: Han",
  );
  assert.deepEqual(parsed.frames, [{ Event: "DialBegin", Linkedid: "123" }]);
  assert.equal(parsed.rest, "Event: Han");
});

test("preserves repeated AMI headers", () => {
  const parsed = parseAmiFrames(
    "Event: VarSet\r\nChanVariable: FOO=one\r\nChanVariable: BAR=two\r\n\r\n",
  );
  assert.deepEqual(parsed.frames, [
    { Event: "VarSet", ChanVariable: ["FOO=one", "BAR=two"] },
  ]);
});

test("preserves UTF-8 split across chunks", () => {
  const decoder = new AmiFrameDecoder();
  const encoded = Buffer.from("Event: DialBegin\r\nCallerIDName: Jörg\r\n\r\n");
  const split = encoded.indexOf(Buffer.from("ö")) + 1;
  assert.deepEqual(decoder.push(encoded.subarray(0, split)), []);
  assert.deepEqual(decoder.push(encoded.subarray(split)), [
    { Event: "DialBegin", CallerIDName: "Jörg" },
  ]);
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
