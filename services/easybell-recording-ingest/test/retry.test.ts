import assert from "node:assert/strict";
import test from "node:test";
import { ProviderError, withRetries } from "../src/retry.js";

test("bounds retries and succeeds after transient failures", async () => {
  let calls = 0;
  const result = await withRetries(async () => {
    calls += 1;
    if (calls < 3) throw new ProviderError("temporary", true);
    return "ok";
  }, { attempts: 3, baseDelayMs: 1, isRetryable: () => true, sleep: async () => undefined });
  assert.equal(result, "ok");
  assert.equal(calls, 3);
});

test("does not retry permanent failures", async () => {
  let calls = 0;
  await assert.rejects(withRetries(async () => {
    calls += 1;
    throw new ProviderError("permanent", false);
  }, {
    attempts: 3,
    baseDelayMs: 1,
    isRetryable: (error) => error instanceof ProviderError && error.retryable,
    sleep: async () => undefined,
  }));
  assert.equal(calls, 1);
});
