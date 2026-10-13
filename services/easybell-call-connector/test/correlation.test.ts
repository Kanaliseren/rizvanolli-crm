import assert from "node:assert/strict";
import test from "node:test";
import { CallCorrelator } from "../src/correlation.js";
import type { AmiFrame } from "../src/frames.js";

const external = ["+1", "202", "555", "0123"].join("");

function correlator(): CallCorrelator {
  return new CallCorrelator({
    accountNamespace: "test-account",
    defaultCountry: "NL",
    destinationNumberFields: ["Exten", "DestCallerIDNum"],
    internalNumberMap: { "101": "101", "102": "102" },
    quietPeriodMs: 100,
    sourceNumberFields: ["CallerIDNum"],
  });
}

function ingest(
  target: CallCorrelator,
  now: number,
  fields: AmiFrame,
): number {
  target.ingest(fields, now);
  return now + 10;
}

function finalizeOne(target: CallCorrelator, now: number) {
  assert.equal(target.finalizeDue(now - 1).envelopes.length, 0);
  const batch = target.finalizeDue(now);
  assert.deepEqual(batch.failures, []);
  assert.equal(batch.envelopes.length, 1);
  const envelope = batch.envelopes[0];
  assert(envelope);
  return envelope;
}

test("finalizes one answered inbound call only after every leg and the quiet window", () => {
  const target = correlator();
  let now = 1_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "inbound-answered", Uniqueid: "source",
    DestUniqueid: "destination", CallerIDNum: external, DestCallerIDNum: "101",
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "inbound-answered", Uniqueid: "source",
    DestUniqueid: "destination", DialStatus: "ANSWER", CallerIDNum: external,
    DestCallerIDNum: "101",
  });
  now = ingest(target, now, {
    Event: "BridgeEnter", Linkedid: "inbound-answered", Uniqueid: "destination",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "inbound-answered", Uniqueid: "source" });
  assert.equal(target.finalizeDue(now + 1_000).envelopes.length, 0);
  now = ingest(target, now, { Event: "Hangup", Linkedid: "inbound-answered", Uniqueid: "destination" });

  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.direction, "INBOUND");
  assert.equal(envelope.status, "ANSWERED");
  assert.equal(envelope.externalPhoneE164, external);
  assert.equal(envelope.internalExtension, "101");
  assert.match(envelope.providerCallKey, /^[a-f0-9]{64}$/);
});

test("classifies an inbound multi-leg missed call as unanswered", () => {
  const target = correlator();
  let now = 2_000_000;
  for (const [leg, extension] of [["destination-1", "101"], ["destination-2", "102"]]) {
    now = ingest(target, now, {
      Event: "DialBegin", Linkedid: "inbound-missed", Uniqueid: "source",
      DestUniqueid: leg, CallerIDNum: external, DestCallerIDNum: extension,
    });
  }
  for (const leg of ["destination-1", "destination-2"]) {
    now = ingest(target, now, {
      Event: "DialEnd", Linkedid: "inbound-missed", Uniqueid: "source",
      DestUniqueid: leg, DialStatus: "CANCEL",
    });
  }
  now = ingest(target, now, {
    Event: "Hangup", Linkedid: "inbound-missed", Uniqueid: "source",
    Cause: "127",
  });

  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.status, "UNANSWERED");
  assert.equal(envelope.answeredAt, null);
  assert.equal(envelope.internalExtension, "101");
});

test("finalizes one answered outbound call", () => {
  const target = correlator();
  let now = 3_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "outbound-answered", Uniqueid: "source",
    DestUniqueid: "destination", CallerIDNum: "101", Exten: "unmapped",
    DestCallerIDNum: external,
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "outbound-answered", Uniqueid: "source",
    DestUniqueid: "destination", DialStatus: "ANSWER",
  });
  now = ingest(target, now, { Event: "BridgeEnter", Linkedid: "outbound-answered", Uniqueid: "destination" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "outbound-answered", Uniqueid: "source" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "outbound-answered", Uniqueid: "destination" });

  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.direction, "OUTBOUND");
  assert.equal(envelope.status, "ANSWERED");
  assert.equal(envelope.internalExtension, "101");
});

test("NOANSWER and abandoned PROGRESS/CANCEL attempts remain unanswered", () => {
  const target = correlator();
  let now = 4_000_000;
  for (const linkedId of ["invalid-destination", "abandoned-attempt"]) {
    now = ingest(target, now, {
      Event: "DialBegin", Linkedid: linkedId, Uniqueid: `${linkedId}-source`,
      DestUniqueid: `${linkedId}-destination`, CallerIDNum: "101", DestCallerIDNum: external,
    });
    if (linkedId === "abandoned-attempt") {
      now = ingest(target, now, { Event: "Progress", Linkedid: linkedId, Uniqueid: `${linkedId}-destination` });
    }
    now = ingest(target, now, {
      Event: "DialEnd", Linkedid: linkedId, Uniqueid: `${linkedId}-source`,
      DestUniqueid: `${linkedId}-destination`,
      DialStatus: linkedId === "invalid-destination" ? "NOANSWER" : "CANCEL",
    });
    now = ingest(target, now, {
      Event: "Hangup", Linkedid: linkedId, Uniqueid: `${linkedId}-source`,
      Cause: linkedId === "invalid-destination" ? "1" : "127",
    });
  }

  const batch = target.finalizeDue(now + 100);
  assert.equal(batch.envelopes.length, 2);
  assert(batch.envelopes.every(({ status }) => status === "UNANSWERED"));
});

test("a blind transfer cancels pending finalization and remains one Call", () => {
  const target = correlator();
  let now = 5_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "blind-transfer", Uniqueid: "source",
    DestUniqueid: "first-destination", CallerIDNum: external, DestCallerIDNum: "101",
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "blind-transfer", Uniqueid: "source",
    DestUniqueid: "first-destination", DialStatus: "ANSWER",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "blind-transfer", Uniqueid: "source" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "blind-transfer", Uniqueid: "first-destination" });
  now = ingest(target, now + 50, {
    Event: "DialBegin", Linkedid: "blind-transfer", Uniqueid: "transfer-source",
    DestUniqueid: "second-destination", CallerIDNum: "101", DestCallerIDNum: "102",
  });
  assert.equal(target.finalizeDue(now + 1_000).envelopes.length, 0);
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "blind-transfer", Uniqueid: "transfer-source",
    DestUniqueid: "second-destination", DialStatus: "ANSWER",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "blind-transfer", Uniqueid: "transfer-source" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "blind-transfer", Uniqueid: "second-destination" });

  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.providerCallId, "blind-transfer");
  assert.equal(envelope.status, "ANSWERED");
  assert.equal(target.finalizeDue(now + 10_000).envelopes.length, 0);
});

test("parallel ring emits one answered Call and selects the answered extension", () => {
  const target = correlator();
  let now = 6_000_000;
  for (const [leg, extension] of [["answered-leg", "101"], ["cancelled-leg", "102"]]) {
    now = ingest(target, now, {
      Event: "DialBegin", Linkedid: "parallel-ring", Uniqueid: "source",
      DestUniqueid: leg, CallerIDNum: external, DestCallerIDNum: extension,
    });
  }
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "parallel-ring", Uniqueid: "source",
    DestUniqueid: "answered-leg", DialStatus: "ANSWER",
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "parallel-ring", Uniqueid: "source",
    DestUniqueid: "cancelled-leg", DialStatus: "CANCEL", Cause: "26",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "parallel-ring", Uniqueid: "cancelled-leg" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "parallel-ring", Uniqueid: "source" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "parallel-ring", Uniqueid: "answered-leg" });

  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.status, "ANSWERED");
  assert.equal(envelope.internalExtension, "101");
});

test("withheld inbound identity is normalized as anonymous", () => {
  const target = correlator();
  let now = 7_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "anonymous", Uniqueid: "source",
    DestUniqueid: "destination", CallerIDNum: "withheld", DestCallerIDNum: "101",
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "anonymous", Uniqueid: "source",
    DestUniqueid: "destination", DialStatus: "NOANSWER",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "anonymous", Uniqueid: "source" });
  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.externalPhoneE164, null);
});

test("a generic bridge event alone is not answer evidence", () => {
  const target = correlator();
  let now = 8_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "bridge-only", Uniqueid: "source",
    DestUniqueid: "destination", CallerIDNum: external, DestCallerIDNum: "101",
  });
  now = ingest(target, now, {
    Event: "BridgeEnter", Linkedid: "bridge-only", Uniqueid: "destination",
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "bridge-only", Uniqueid: "source",
    DestUniqueid: "destination", DialStatus: "CANCEL",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "bridge-only", Uniqueid: "source" });

  const envelope = finalizeOne(target, now - 10 + 100);
  assert.equal(envelope.status, "UNANSWERED");
});

test("does not finalize a call without dial-begin evidence", () => {
  const target = correlator();
  target.ingest({
    Event: "Hangup", Linkedid: "incomplete", Uniqueid: "source",
    CallerIDNum: external, DestCallerIDNum: "101",
  }, 9_000_000);

  assert.deepEqual(target.finalizeDue(10_000_000), { diagnostics: [], envelopes: [], failures: [] });
});

test("discards in-flight calls after an AMI observation gap", () => {
  const target = correlator();
  let now = 10_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "connection-gap", Uniqueid: "source",
    DestUniqueid: "destination", CallerIDNum: external, DestCallerIDNum: "101",
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "connection-gap", Uniqueid: "source",
    DestUniqueid: "destination", DialStatus: "ANSWER",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "connection-gap", Uniqueid: "source" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "connection-gap", Uniqueid: "destination" });
  target.discardActiveCalls();

  assert.deepEqual(target.finalizeDue(now + 1_000), { diagnostics: [], envelopes: [], failures: [] });
});

test("reports privacy-safe answer evidence and hangup causes for every finalized call", () => {
  const target = correlator();
  let now = 11_000_000;
  now = ingest(target, now, {
    Event: "DialBegin", Linkedid: "announcement", Uniqueid: "source",
    DestUniqueid: "destination", CallerIDNum: "101", DestCallerIDNum: external,
  });
  now = ingest(target, now, {
    Event: "DialEnd", Linkedid: "announcement", Uniqueid: "source",
    DestUniqueid: "destination", DialStatus: "ANSWER",
  });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "announcement", Uniqueid: "destination", Cause: "16" });
  now = ingest(target, now, { Event: "Hangup", Linkedid: "announcement", Uniqueid: "source", Cause: "16" });
  const batch = target.finalizeDue(now + 100);
  assert.equal(batch.envelopes.length, 1);
  assert.equal(batch.diagnostics.length, 1);
  const diagnostics = batch.diagnostics[0]!;
  assert.deepEqual(diagnostics, {
    answerEvidence: ["dial_answer"],
    callStatus: "ANSWERED",
    direction: "OUTBOUND",
    hangupCauses: ["16"],
    jobId: batch.envelopes[0]!.providerCallKey,
    legs: 2,
    talkSeconds: 0,
  });
  assert.equal(JSON.stringify(diagnostics).includes(external), false);
});
