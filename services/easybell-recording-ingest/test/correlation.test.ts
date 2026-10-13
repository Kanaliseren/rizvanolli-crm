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

test("never attaches a second recording to a Call another recording already claimed", () => {
  for (const processingStatus of ["UPLOADED", "TRANSCRIBING", "SUMMARIZING", "COMPLETE", "FAILED"] as const) {
    assert.equal(correlateCall([{ ...candidate, processingStatus }], input), null);
  }
  assert.equal(correlateCall([{ ...candidate, processingStatus: null }], input)?.id, "call-id");
  // A failed older Call keeps its job's reservation, so it neither competes nor blocks a newer one.
  const failedOlder = { ...candidate, answeredAt: "2026-08-27T09:57:00.000Z", endedAt: "2026-08-27T09:58:00.000Z", id: "failed", processingStatus: "FAILED" as const };
  assert.equal(correlateCall([failedOlder, { ...candidate, processingStatus: null }], input)?.id, "call-id");
});

test("regression: a fresh short upload no longer lands on an older short Call", () => {
  // Reconstructed from 2026-10-12: the 3.5 s announcement Call to one contact had already been
  // enriched when a 4.48 s announcement recording for the next contact arrived two seconds before
  // its own Call existed. The older Call is now excluded because it was claimed, and once the new
  // Call exists it is the only candidate.
  const older: CallCandidate = {
    ...candidate,
    answeredAt: "2026-10-12T10:07:29.342Z",
    durationSeconds: 24,
    endedAt: "2026-10-12T10:07:32.872Z",
    id: "older",
    processingStatus: "COMPLETE",
  };
  const newer: CallCandidate = {
    ...candidate,
    answeredAt: "2026-10-12T10:09:03.992Z",
    durationSeconds: 11,
    endedAt: "2026-10-12T10:09:08.537Z",
    id: "newer",
    processingStatus: null,
  };
  const upload = { durationSeconds: 4.48, extensions: ["employee-a"], uploadedAt: "2026-10-12T10:09:11.232Z" };
  assert.equal(correlateCall([older], upload), null);
  assert.equal(correlateCall([older, newer], upload)?.id, "newer");
});

test("tolerance is tight enough to keep 3.5 s and 7.3 s announcement calls apart", () => {
  const short = { ...candidate, answeredAt: "2026-10-12T13:50:21.265Z", endedAt: "2026-10-12T13:50:27.706Z", id: "6s", processingStatus: null };
  const upload = { durationSeconds: 3.46, extensions: ["employee-a"], uploadedAt: "2026-10-12T13:50:30.000Z" };
  assert.equal(correlateCall([short], upload), null);
});

test("a fresh upload wins over an equally long Call that ended minutes earlier", () => {
  const stale = { ...candidate, answeredAt: "2026-08-27T09:40:00.000Z", endedAt: "2026-08-27T09:41:00.000Z", id: "stale", processingStatus: null };
  const fresh = { ...candidate, processingStatus: null };
  assert.equal(correlateCall([stale, fresh], input)?.id, "call-id");
  // Two Calls of the same length within the margin remain ambiguous.
  const close = { ...stale, answeredAt: "2026-08-27T09:58:00.000Z", endedAt: "2026-08-27T09:59:00.000Z" };
  assert.equal(correlateCall([close, fresh], input), null);
  // An upload that arrives long after both Calls cannot use recency either.
  assert.equal(correlateCall([stale, fresh], { ...input, uploadedAt: "2026-08-27T10:10:00.000Z" }), null);
});

test("never falls back to an older Call when a fresher matching Call was already claimed", () => {
  // Two uploads selected the same fresh Call; the loser's retry must not take the stale one.
  const stale = { ...candidate, answeredAt: "2026-08-27T09:49:00.000Z", endedAt: "2026-08-27T09:50:00.000Z", id: "stale", processingStatus: null };
  const fresh = { ...candidate, answeredAt: "2026-08-27T09:59:00.000Z", endedAt: "2026-08-27T10:00:00.000Z", id: "fresh", processingStatus: null };
  const upload = { ...input, uploadedAt: "2026-08-27T10:00:03.000Z" };
  assert.equal(correlateCall([stale, fresh], upload)?.id, "fresh");
  assert.equal(correlateCall([stale, { ...fresh, processingStatus: "TRANSCRIBING" }], upload), null);
  // A claimed Call that is older than the winner is the normal case and does not interfere.
  assert.equal(correlateCall([{ ...stale, processingStatus: "COMPLETE" }, fresh], upload)?.id, "fresh");
});
