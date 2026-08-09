import assert from "node:assert/strict";
import test from "node:test";
import { ResendDeliveryError, sendWithResend } from "../src/resend.js";

const TEST_API_TOKEN = "test-only-resend-token-not-a-credential";

const response = (status, body = {}, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("sends the exact persisted payload with a stable idempotency key", async () => {
  let request;
  await sendWithResend({
    apiKey: TEST_API_TOKEN,
    id: "abc",
    payloadJson: '{"subject":"Welcome"}',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(200, { id: "provider-id" });
    },
  });
  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(request.options.headers["Idempotency-Key"], "twenty-system/abc");
  assert.equal(request.options.body, '{"subject":"Welcome"}');
});

test("classifies retryable and permanent Resend responses", async () => {
  await assert.rejects(
    sendWithResend({
      apiKey: TEST_API_TOKEN,
      id: "abc",
      payloadJson: "{}",
      fetchImpl: async () => response(429, { name: "rate_limit_exceeded" }, { "retry-after": "2" }),
    }),
    (error) =>
      error instanceof ResendDeliveryError &&
      error.retryable === true &&
      error.category === "rate_limit_exceeded" &&
      error.retryAfterMs === 2000,
  );
  await assert.rejects(
    sendWithResend({
      apiKey: TEST_API_TOKEN,
      id: "abc",
      payloadJson: "{}",
      fetchImpl: async () => response(422, { name: "invalid_from_address" }),
    }),
    (error) => error instanceof ResendDeliveryError && error.retryable === false,
  );
});

test("retries only the concurrent form of an idempotency conflict", async () => {
  await assert.rejects(
    sendWithResend({
      apiKey: TEST_API_TOKEN,
      id: "abc",
      payloadJson: "{}",
      fetchImpl: async () => response(409, { name: "concurrent_idempotent_requests" }),
    }),
    (error) => error.retryable === true,
  );
  await assert.rejects(
    sendWithResend({
      apiKey: TEST_API_TOKEN,
      id: "abc",
      payloadJson: "{}",
      fetchImpl: async () => response(409, { name: "invalid_idempotent_request" }),
    }),
    (error) => error.retryable === false,
  );
});
