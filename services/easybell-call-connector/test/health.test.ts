import assert from "node:assert/strict";
import test from "node:test";
import { amiReadiness } from "../src/health.js";

test("staged service is live but not ready", () => {
  assert.deepEqual(
    amiReadiness(false, { connected: false, authenticated: false }, 100_000, 90_000),
    { ready: false, reason: "AMI connection is staged but disabled" },
  );
});

test("authenticated fresh stream is ready", () => {
  assert.equal(
    amiReadiness(true, { connected: true, authenticated: true, lastFrameAt: 99_000 }, 100_000, 90_000).ready,
    true,
  );
});

test("stale stream is not ready", () => {
  assert.equal(
    amiReadiness(true, { connected: true, authenticated: true, lastFrameAt: 1 }, 100_000, 90_000).ready,
    false,
  );
});
