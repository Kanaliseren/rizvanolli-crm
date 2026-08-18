import assert from "node:assert/strict";
import { test } from "vitest";
import { inboxReadiness, type InboxHealth } from "../src/health.js";

const healthy: InboxHealth = {
  forceReconcileNonceSpent: false,
  ingestStalled: false,
  lastTickAt: 1_000_000,
  quarantineCount: 0,
  redisReady: true,
  shuttingDown: false,
  sourceCrawlFailed: false,
  syncEnabled: true,
  syncHalted: false,
};

const now = 1_060_000;
const staleAfterMs = 180_000;

test("a healthy connector is ready", () => {
  assert.deepEqual(inboxReadiness(healthy, now, staleAfterMs), {
    ready: true,
    reason: "Email sync is healthy",
  });
});

test("a staged, disabled connector is ready, as the Phase 3 deploy gate requires", () => {
  // §9 Phase 3.3 deploys with EMAIL_SYNC_ENABLED=false and requires a healthy
  // /readyz before sync is switched on, so the disabled process must be ready.
  const state = inboxReadiness({ ...healthy, syncEnabled: false }, now, staleAfterMs);
  assert.equal(state.ready, true);
  assert.match(state.reason, /staged and disabled/);
});

test("a disabled connector reports ready without a tick or Redis", () => {
  const staged = { ...healthy, redisReady: false, syncEnabled: false };
  delete staged.lastTickAt;
  assert.equal(inboxReadiness(staged, now, staleAfterMs).ready, true);
});

test("shutdown still overrides a staged, disabled connector", () => {
  const state = inboxReadiness(
    { ...healthy, shuttingDown: true, syncEnabled: false },
    now,
    staleAfterMs,
  );
  assert.equal(state.ready, false);
});

test("a halted connector degrades readiness and names the opaque category", () => {
  const state = inboxReadiness(
    { ...healthy, haltCategory: "http_403", syncHalted: true },
    now,
    staleAfterMs,
  );
  assert.equal(state.ready, false);
  assert.match(state.reason, /halted/);
  assert.match(state.reason, /http_403/);
});

test("Redis unavailability degrades readiness", () => {
  const state = inboxReadiness({ ...healthy, redisReady: false }, now, staleAfterMs);
  assert.equal(state.ready, false);
  assert.match(state.reason, /Redis/);
});

test("a non-empty quarantine degrades readiness", () => {
  const state = inboxReadiness({ ...healthy, quarantineCount: 1 }, now, staleAfterMs);
  assert.equal(state.ready, false);
  assert.match(state.reason, /Quarantine/);
});

test("an ingest stall on a retrying message degrades readiness", () => {
  const state = inboxReadiness({ ...healthy, ingestStalled: true }, now, staleAfterMs);
  assert.equal(state.ready, false);
  assert.match(state.reason, /stalled/);
});

test("a spent FORCE_RECONCILE nonce degrades readiness until it is removed", () => {
  const state = inboxReadiness({ ...healthy, forceReconcileNonceSpent: true }, now, staleAfterMs);
  assert.equal(state.ready, false);
  assert.match(state.reason, /FORCE_RECONCILE/);
});

test("a failed source crawl degrades readiness and suspends reconciliation", () => {
  const state = inboxReadiness({ ...healthy, sourceCrawlFailed: true }, now, staleAfterMs);
  assert.equal(state.ready, false);
  assert.match(state.reason, /crawl failed/);
});

test("a stale or missing tick degrades readiness", () => {
  assert.equal(inboxReadiness({ ...healthy, lastTickAt: 1 }, now, staleAfterMs).ready, false);
  const missing = { ...healthy };
  delete missing.lastTickAt;
  assert.equal(inboxReadiness(missing, now, staleAfterMs).ready, false);
});

test("shutdown marks the process unready before the socket closes", () => {
  const state = inboxReadiness({ ...healthy, shuttingDown: true }, now, staleAfterMs);
  assert.equal(state.ready, false);
  assert.match(state.reason, /shutting down/);
});
