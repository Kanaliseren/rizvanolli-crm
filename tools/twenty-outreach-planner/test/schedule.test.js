import assert from "node:assert/strict";
import test from "node:test";

import {
  AMSTERDAM_TIME_ZONE,
  OutreachScheduleError,
  resolveScheduledRun,
} from "../src/schedule.js";

test("uses the 07:35 UTC event during Amsterdam summer time", () => {
  const active = resolveScheduledRun({
    schedule: "35 7 * * 1-5",
    now: "2026-09-02T07:52:00Z",
  });
  const inactive = resolveScheduledRun({
    schedule: "35 8 * * 1-5",
    now: "2026-09-02T08:52:00Z",
  });

  assert.deepEqual(active, { active: true, businessDate: "2026-09-02" });
  assert.deepEqual(inactive, { active: false, businessDate: null });
});

test("uses the 08:35 UTC event during Amsterdam winter time", () => {
  const inactive = resolveScheduledRun({
    schedule: "35 7 * * 1-5",
    now: "2026-12-02T07:40:00Z",
  });
  const active = resolveScheduledRun({
    schedule: "35 8 * * 1-5",
    now: "2026-12-02T08:40:00Z",
  });

  assert.deepEqual(inactive, { active: false, businessDate: null });
  assert.deepEqual(active, { active: true, businessDate: "2026-12-02" });
});

test("keeps the same local time across both daylight-saving transitions", () => {
  assert.deepEqual(
    resolveScheduledRun({
      schedule: "35 7 * * 1-5",
      now: "2027-03-29T07:35:00Z",
    }),
    { active: true, businessDate: "2027-03-29" },
  );
  assert.deepEqual(
    resolveScheduledRun({
      schedule: "35 8 * * 1-5",
      now: "2027-11-01T08:35:00Z",
    }),
    { active: true, businessDate: "2027-11-01" },
  );
});

test("never activates on a weekend", () => {
  assert.deepEqual(
    resolveScheduledRun({
      schedule: "35 7 * * 1-5",
      now: "2026-09-05T07:35:00Z",
    }),
    { active: false, businessDate: null },
  );
});

test("skips an event delayed beyond the bounded send window", () => {
  assert.deepEqual(
    resolveScheduledRun({
      schedule: "35 7 * * 1-5",
      now: "2026-09-02T10:35:01Z",
    }),
    { active: false, businessDate: null },
  );
});

test("rejects an unreviewed schedule", () => {
  assert.throws(
    () =>
      resolveScheduledRun({
        schedule: "* * * * *",
        now: "2026-09-02T07:35:00Z",
      }),
    (error) =>
      error instanceof OutreachScheduleError && error.code === "unsupported_schedule",
  );
});

test("pins the intended IANA timezone", () => {
  assert.equal(AMSTERDAM_TIME_ZONE, "Europe/Amsterdam");
});
