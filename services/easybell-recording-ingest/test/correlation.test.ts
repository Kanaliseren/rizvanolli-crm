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
  extensions: ["employee-a"],
  uploadedAt: "2026-08-27T10:01:10.000Z",
};

test("correlates one conservative AMI candidate", () => {
  assert.equal(correlateCall([candidate], input)?.id, "call-id");
  assert.equal(correlateCall([{ ...candidate, personId: null }], input)?.id, "call-id");
  assert.equal(correlateCall([{ ...candidate, companyId: null }], input)?.id, "call-id");
});

test("correlates an unlinked Call so its transcript can be attached before the contact is known", () => {
  for (const matchStatus of ["NO_MATCH", "AMBIGUOUS", "ANONYMOUS"] as const) {
    assert.equal(correlateCall([{
      ...candidate,
      companyId: null,
      matchStatus,
      personId: null,
    }], input)?.id, "call-id");
  }
});

test("never guesses between multiple candidates", () => {
  assert.equal(correlateCall([candidate, { ...candidate, id: "other" }], input), null);
});

test("rejects mismatched extensions, status, provider IDs, and duration", () => {
  assert.equal(correlateCall([{ ...candidate, internalExtension: "other" }], input), null);
  assert.equal(correlateCall([{ ...candidate, status: "UNANSWERED" }], input), null);
  assert.equal(correlateCall([{ ...candidate, providerCallId: "" }], input), null);
  assert.equal(correlateCall([candidate], { ...input, durationSeconds: 30 }), null);
});

test("accepts any configured extension for the same employee but no other", () => {
  const inbound = { ...candidate, internalExtension: "employee-a-inbound" };
  const multi = { ...input, extensions: ["employee-a", "employee-a-inbound"] };
  assert.equal(correlateCall([inbound], multi)?.id, "call-id");
  assert.equal(correlateCall([candidate], multi)?.id, "call-id");
  assert.equal(correlateCall([{ ...candidate, internalExtension: "employee-b" }], multi), null);
  assert.equal(correlateCall([candidate, inbound], multi), null);
});
