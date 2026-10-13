import assert from "node:assert/strict";
import test from "node:test";
import { DeepgramClient, DeepgramSubmitError, validateDeepgramCallback } from "../src/deepgram.js";

const callbackPayload = {
  metadata: { channels: 2, duration: 60.1, request_id: "11111111-1111-4111-8111-111111111111" },
  results: { channels: [
    { alternatives: [{ transcript: "a", words: [{ word: "a", start: 0, end: 0.1 }] }] },
    { alternatives: [{ transcript: "b", words: [{ word: "b", start: 1, end: 1.1 }] }] },
  ] },
};

test("submits only to Deepgram EU with asynchronous Nova-3 Dutch options", async () => {
  let requestUrl = "";
  const client = new DeepgramClient({
    apiKey: "test-key",
    fetchImpl: async (input) => {
      requestUrl = String(input);
      return new Response(JSON.stringify({ request_id: "11111111-1111-4111-8111-111111111111" }), { status: 200 });
    },
  });
  const requestId = await client.submit(
    Buffer.from("audio"),
    "https://callback.example.invalid/deepgram/callback?opaque=1",
    ["Nand", "Vlair", "  Kitty   Blank ", "nand", "Flux", "", "   ", "x".repeat(65)],
  );
  assert.equal(requestId, "11111111-1111-4111-8111-111111111111");
  const url = new URL(requestUrl);
  assert.equal(url.origin, "https://api.eu.deepgram.com");
  assert.equal(url.pathname, "/v1/listen");
  assert.equal(url.searchParams.get("model"), "nova-3");
  assert.equal(url.searchParams.get("language"), "nl");
  assert.equal(url.searchParams.get("multichannel"), "true");
  assert.equal(url.searchParams.get("smart_format"), "true");
  assert.equal(url.searchParams.get("mip_opt_out"), "true");
  assert.deepEqual(url.searchParams.getAll("keyterm"), [
    "Flux",
    "Kate",
    "TaxatieWeb",
    "woningtaxatie",
    "zakelijke taxatie",
    "woning in verhuurde staat",
    "taxatiedossier",
    "Kadaster",
    "bestemmingsplan",
    "Nand",
    "Vlair",
    "Kitty Blank",
  ]);
  assert.ok(url.searchParams.has("callback"));
  assert.equal(url.searchParams.has("diarize"), false);
});

test("accepts only a two-channel callback whose duration matches the WAV", () => {
  assert.equal(validateDeepgramCallback(callbackPayload, 60).metadata.duration, 60.1);
  assert.throws(() => validateDeepgramCallback(callbackPayload, 30), /deepgram_duration_mismatch/);
  assert.throws(() => validateDeepgramCallback({ ...callbackPayload, metadata: { channels: 2, duration: 3_601.1 } }, 3_600));
  const { request_id: _requestId, ...metadataWithoutRequestId } = callbackPayload.metadata;
  assert.throws(
    () => validateDeepgramCallback({ ...callbackPayload, metadata: metadataWithoutRequestId }, 60),
    /deepgram_invalid_callback/,
  );
});

test("treats an accepted response without a request id as submission-uncertain", async () => {
  const client = new DeepgramClient({
    apiKey: "test-key",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  await assert.rejects(
    () => client.submit(Buffer.from("audio"), "https://callback.example.invalid/deepgram/callback?opaque=1"),
    (error: unknown) => error instanceof DeepgramSubmitError && error.category === "deepgram_submit_unconfirmed",
  );
});

test("classifies an explicit transient rejection separately from uncertain acceptance", async () => {
  const client = new DeepgramClient({
    apiKey: "test-key",
    fetchImpl: async () => new Response("unavailable", { status: 503 }),
  });
  await assert.rejects(
    () => client.submit(Buffer.from("audio"), "https://callback.example.invalid/deepgram/callback?opaque=1"),
    (error: unknown) => error instanceof DeepgramSubmitError && error.category === "deepgram_http_503",
  );
});
