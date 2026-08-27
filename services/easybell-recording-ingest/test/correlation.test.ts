import assert from "node:assert/strict";
import test from "node:test";
import { correlateCall, type CallCandidate } from "../src/correlation.js";

const candidate: CallCandidate = {
  answeredAt: "2026-08-27T10:00:00.000Z",
  companyId: "company-id",
  durationSeconds: 70,
  endedAt: "2026-08-27T10:01:00.000Z",
  id: "call-id",
  internalExtension: "employee-a",
  matchStatus: "MATCHED",
  personId: "person-id",
  providerCallId: "provider-id",
  providerCallKey: "provider-key",
  status: "ANSWERED",
};

const input = {
  durationSeconds: 60,
  extension: "employee-a",
  uploadedAt: "2026-08-27T10:01:10.000Z",
};

test("correlates one conservative AMI candidate", () => {
  assert.equal(correlateCall([candidate], input)?.id, "call-id");
  assert.equal(correlateCall([{ ...candidate, personId: null }], input)?.id, "call-id");
  assert.equal(correlateCall([{ ...candidate, companyId: null }], input)?.id, "call-id");
});

test("never guesses between multiple candidates", () => {
  assert.equal(correlateCall([candidate, { ...candidate, id: "other" }], input), null);
});

test("rejects duration, identity, and match-status mismatches", () => {
  assert.equal(correlateCall([{ ...candidate, internalExtension: "other" }], input), null);
  assert.equal(correlateCall([{ ...candidate, matchStatus: "AMBIGUOUS" }], input), null);
  assert.equal(correlateCall([candidate], { ...input, durationSeconds: 30 }), null);
});
