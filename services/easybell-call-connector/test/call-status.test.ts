import assert from "node:assert/strict";
import test from "node:test";
import {
  CallStatusTracker,
  finalCallStatuses,
} from "../src/call-status.js";

test("exposes exactly the two values accepted by Twenty Call Status", () => {
  assert.deepEqual(finalCallStatuses, ["ANSWERED", "UNANSWERED"]);
});

test("classifies a fully hung-up answered call", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 100 });

  tracker.ingest({ Event: "DialBegin", Linkedid: "call-1", Uniqueid: "a", DestUniqueid: "b" }, 1_000);
  tracker.ingest({ Event: "DialEnd", Linkedid: "call-1", Uniqueid: "a", DestUniqueid: "b", DialStatus: "ANSWER" }, 1_100);
  tracker.ingest({ Event: "Hangup", Linkedid: "call-1", Uniqueid: "b" }, 2_000);
  tracker.ingest({ Event: "Hangup", Linkedid: "call-1", Uniqueid: "a" }, 2_100);

  assert.deepEqual(tracker.sweep(2_199), []);
  assert.deepEqual(tracker.sweep(2_200), [
    {
      providerCallKey: "call-1",
      status: "ANSWERED",
      startedAt: 1_000,
      answeredAt: 1_100,
      endedAt: 2_100,
    },
  ]);
});

test("classifies every recognized terminal dial without answer evidence as unanswered", () => {
  for (const dialStatus of [
    "ABORT",
    "BUSY",
    "CANCEL",
    "CHANUNAVAIL",
    "CONGESTION",
    "NOANSWER",
  ]) {
    const tracker = new CallStatusTracker({ quietAfterHangupMs: 10 });
    tracker.ingest({ Event: "DialBegin", Linkedid: dialStatus, Uniqueid: "a", DestUniqueid: "b" }, 100);
    tracker.ingest({ Event: "DialEnd", Linkedid: dialStatus, Uniqueid: "a", DestUniqueid: "b", DialStatus: dialStatus }, 200);
    tracker.ingest({ Event: "Hangup", Linkedid: dialStatus, Uniqueid: "b" }, 300);
    tracker.ingest({ Event: "Hangup", Linkedid: dialStatus, Uniqueid: "a" }, 310);

    const [result] = tracker.sweep(320);
    assert.equal(result?.status, "UNANSWERED");
  }
});

test("an answered parallel leg wins over an earlier unanswered leg", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 100 });

  tracker.ingest({ Event: "DialBegin", Linkedid: "parallel", Uniqueid: "source", DestUniqueid: "leg-1" }, 100);
  tracker.ingest({ Event: "DialBegin", Linkedid: "parallel", Uniqueid: "source", DestUniqueid: "leg-2" }, 110);
  tracker.ingest({ Event: "DialEnd", Linkedid: "parallel", DestUniqueid: "leg-1", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "parallel", Uniqueid: "leg-1" }, 210);
  tracker.ingest({ Event: "BridgeEnter", Linkedid: "parallel", Uniqueid: "leg-2" }, 220);
  tracker.ingest({ Event: "DialEnd", Linkedid: "parallel", DestUniqueid: "leg-2", DialStatus: "ANSWER" }, 230);
  tracker.ingest({ Event: "Hangup", Linkedid: "parallel", Uniqueid: "leg-2" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "parallel", Uniqueid: "source" }, 310);

  assert.equal(tracker.sweep(410)[0]?.status, "ANSWERED");
});

test("waits for every known channel and the quiet period", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 100 });

  tracker.ingest({ Event: "DialBegin", Linkedid: "call-2", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "call-2", Uniqueid: "a", DestUniqueid: "b", DialStatus: "NOANSWER" }, 150);
  tracker.ingest({ Event: "Hangup", Linkedid: "call-2", Uniqueid: "b" }, 200);
  assert.deepEqual(tracker.sweep(1_000), []);

  tracker.ingest({ Event: "Hangup", Linkedid: "call-2", Uniqueid: "a" }, 1_100);
  assert.deepEqual(tracker.sweep(1_199), []);
  assert.equal(tracker.sweep(1_200)[0]?.status, "UNANSWERED");
});

test("does not classify the same provider call twice", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "duplicate", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "duplicate", Uniqueid: "a", DestUniqueid: "b", DialStatus: "NOANSWER" }, 110);
  tracker.ingest({ Event: "Hangup", Linkedid: "duplicate", Uniqueid: "b" }, 120);
  tracker.ingest({ Event: "Hangup", Linkedid: "duplicate", Uniqueid: "a" }, 130);
  assert.equal(tracker.sweep(130).length, 1);

  tracker.ingest({ Event: "DialBegin", Linkedid: "duplicate", Uniqueid: "a", DestUniqueid: "b" }, 200);
  assert.deepEqual(tracker.sweep(200), []);
});

test("does not classify a lone hangup or a lifecycle missing DialBegin", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "Hangup", Linkedid: "lone", Uniqueid: "a" }, 100);
  assert.deepEqual(tracker.sweep(100), []);

  tracker.ingest({ Event: "DialEnd", Linkedid: "midstream", Uniqueid: "b", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "midstream", Uniqueid: "b" }, 210);
  assert.deepEqual(tracker.sweep(210), []);
});

test("does not classify an unknown DialEnd result", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "unknown", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "unknown", Uniqueid: "a", DestUniqueid: "b", DialStatus: "GOTO" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "unknown", Uniqueid: "b" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "unknown", Uniqueid: "a" }, 310);
  assert.deepEqual(tracker.sweep(310), []);
});

test("does not use a generic bridge event as answer evidence", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "bridge", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.ingest({ Event: "BridgeEnter", Linkedid: "bridge", Uniqueid: "b" }, 150);
  tracker.ingest({ Event: "DialEnd", Linkedid: "bridge", Uniqueid: "a", DestUniqueid: "b", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "bridge", Uniqueid: "b" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "bridge", Uniqueid: "a" }, 310);
  assert.equal(tracker.sweep(310)[0]?.status, "UNANSWERED");
});

test("deduplicates a late leg that arrives after the quiet period", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 10 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "late", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "late", Uniqueid: "a", DestUniqueid: "b", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "late", Uniqueid: "b" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "late", Uniqueid: "a" }, 310);
  assert.equal(tracker.sweep(320).length, 1);

  tracker.ingest({ Event: "Newchannel", Linkedid: "late", Uniqueid: "late-leg" }, 400);
  tracker.ingest({ Event: "Hangup", Linkedid: "late", Uniqueid: "late-leg" }, 410);
  assert.deepEqual(tracker.sweep(500), []);
});

test("merges Uniqueid-only frames when Linkedid appears later", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "Newchannel", Uniqueid: "source" }, 90);
  tracker.ingest({ Event: "DialBegin", Linkedid: "logical", Uniqueid: "source", DestUniqueid: "destination" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "logical", Uniqueid: "source", DestUniqueid: "destination", DialStatus: "ANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "logical", Uniqueid: "destination" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "logical", Uniqueid: "source" }, 310);

  assert.deepEqual(tracker.sweep(310), [{
    providerCallKey: "logical",
    status: "ANSWERED",
    startedAt: 90,
    answeredAt: 200,
    endedAt: 310,
  }]);
});

test("DestLinkedid joins an otherwise separate destination leg", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "source-call", Uniqueid: "source", DestUniqueid: "destination" }, 100);
  tracker.ingest({ Event: "Newstate", Linkedid: "destination-call", Uniqueid: "destination" }, 110);
  tracker.ingest({ Event: "DialEnd", Linkedid: "source-call", DestLinkedid: "destination-call", Uniqueid: "source", DestUniqueid: "destination", DialStatus: "ANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "destination-call", Uniqueid: "destination" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "source-call", Uniqueid: "source" }, 310);

  assert.equal(tracker.sweep(310)[0]?.status, "ANSWERED");
});

test("does not classify unanswered while a parallel dial attempt lacks a result", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "parallel-incomplete", Uniqueid: "source", DestUniqueid: "leg-1" }, 100);
  tracker.ingest({ Event: "DialBegin", Linkedid: "parallel-incomplete", Uniqueid: "source", DestUniqueid: "leg-2" }, 110);
  tracker.ingest({ Event: "DialEnd", Linkedid: "parallel-incomplete", Uniqueid: "source", DestUniqueid: "leg-1", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "parallel-incomplete", Uniqueid: "leg-1" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "parallel-incomplete", Uniqueid: "leg-2" }, 310);
  tracker.ingest({ Event: "Hangup", Linkedid: "parallel-incomplete", Uniqueid: "source" }, 320);
  assert.deepEqual(tracker.sweep(320), []);
});

test("conservatively counts parallel attempts when destination identifiers are missing", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "fallback", Uniqueid: "source" }, 100);
  tracker.ingest({ Event: "DialBegin", Linkedid: "fallback", Uniqueid: "source" }, 110);
  tracker.ingest({ Event: "DialEnd", Linkedid: "fallback", Uniqueid: "source", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "fallback", Uniqueid: "source" }, 300);
  assert.deepEqual(tracker.sweep(300), []);
});

test("an explicit same-call answer wins even when that attempt begin was missed", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "mismatch", Uniqueid: "source", DestUniqueid: "known-leg" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "mismatch", Uniqueid: "source", DestUniqueid: "known-leg", DialStatus: "NOANSWER" }, 150);
  tracker.ingest({ Event: "DialEnd", Linkedid: "mismatch", Uniqueid: "source", DestUniqueid: "unknown-leg", DialStatus: "ANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "mismatch", Uniqueid: "known-leg" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "mismatch", Uniqueid: "source" }, 310);
  assert.equal(tracker.sweep(310)[0]?.status, "ANSWERED");
});

test("keeps the first observed Linkedid as the stable provider key", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "Newchannel", Uniqueid: "source" }, 90);
  tracker.ingest({ Event: "DialBegin", Linkedid: "first-linked", Uniqueid: "source", DestUniqueid: "destination" }, 100);
  tracker.ingest({ Event: "DialEnd", Linkedid: "later-linked", DestLinkedid: "first-linked", Uniqueid: "source", DestUniqueid: "destination", DialStatus: "ANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "later-linked", Uniqueid: "destination" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "first-linked", Uniqueid: "source" }, 310);
  assert.equal(tracker.sweep(310)[0]?.providerCallKey, "first-linked");
});

test("discards incomplete calls across a connection gap", () => {
  const tracker = new CallStatusTracker({ quietAfterHangupMs: 0 });
  tracker.ingest({ Event: "DialBegin", Linkedid: "interrupted", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.discardActiveCalls();
  tracker.ingest({ Event: "DialEnd", Linkedid: "interrupted", DialStatus: "NOANSWER" }, 200);
  tracker.ingest({ Event: "Hangup", Linkedid: "interrupted", Uniqueid: "b" }, 300);
  tracker.ingest({ Event: "Hangup", Linkedid: "interrupted", Uniqueid: "a" }, 310);
  assert.deepEqual(tracker.sweep(310), []);
});

test("bounds active calls and completed aliases", () => {
  const tracker = new CallStatusTracker({
    quietAfterHangupMs: 0,
    maxTrackedCalls: 1,
    maxCompletedAliases: 2,
  });
  tracker.ingest({ Event: "DialBegin", Linkedid: "evicted", Uniqueid: "a", DestUniqueid: "b" }, 100);
  tracker.ingest({ Event: "DialBegin", Linkedid: "kept", Uniqueid: "c", DestUniqueid: "d" }, 200);
  tracker.ingest({ Event: "DialEnd", Linkedid: "kept", Uniqueid: "c", DestUniqueid: "d", DialStatus: "NOANSWER" }, 210);
  tracker.ingest({ Event: "Hangup", Linkedid: "kept", Uniqueid: "d" }, 220);
  tracker.ingest({ Event: "Hangup", Linkedid: "kept", Uniqueid: "c" }, 230);
  assert.equal(tracker.sweep(230)[0]?.providerCallKey, "kept");

  tracker.ingest({ Event: "DialBegin", Linkedid: "evicted", Uniqueid: "a", DestUniqueid: "b" }, 300);
  tracker.ingest({ Event: "DialEnd", Linkedid: "evicted", Uniqueid: "a", DestUniqueid: "b", DialStatus: "NOANSWER" }, 310);
  tracker.ingest({ Event: "Hangup", Linkedid: "evicted", Uniqueid: "b" }, 320);
  tracker.ingest({ Event: "Hangup", Linkedid: "evicted", Uniqueid: "a" }, 330);
  assert.equal(tracker.sweep(330)[0]?.providerCallKey, "evicted");
});
