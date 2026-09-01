import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOutreachPlan,
  DAILY_LIMIT,
  OUTREACH_LEGAL_BASIS,
  OUTREACH_STATUS,
  OutreachPlanError,
} from "../src/planner.js";

const DATE = "2026-09-01";

function person(overrides) {
  const status = overrides.status ?? OUTREACH_STATUS.NOT_STARTED;
  return {
    id: overrides.id,
    firstName: "Ada",
    lastName: "Jansen",
    email: `${overrides.id}@example.test`,
    companyId: overrides.companyId,
    companyName: overrides.companyName ?? overrides.companyId,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    eligible: true,
    legalBasis: OUTREACH_LEGAL_BASIS.CONSENT,
    permissionEvidence: "consent-record-1",
    optedOut: false,
    priority: overrides.priority ?? null,
    status,
    batchDate: status === OUTREACH_STATUS.NOT_STARTED ? null : DATE,
    round: status === OUTREACH_STATUS.NOT_STARTED ? null : 1,
    ...overrides,
  };
}

test("selects no more than thirty and one person per company", () => {
  const people = Array.from({ length: 45 }, (_, index) =>
    person({ id: `person-${index}`, companyId: `company-${index}` }),
  );
  const plan = buildOutreachPlan(people, { date: DATE });

  assert.equal(plan.selected.length, DAILY_LIMIT);
  assert.equal(new Set(plan.selected.map((entry) => entry.companyId)).size, DAILY_LIMIT);
  assert.equal(plan.currentRound, 1);
});

test("does not begin round two until every round-one contact is terminal", () => {
  const people = [
    person({
      id: "a1",
      companyId: "a",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: "2026-08-31",
    }),
    person({ id: "a2", companyId: "a", priority: 2 }),
    person({ id: "b1", companyId: "b", priority: 1 }),
    person({ id: "b2", companyId: "b", priority: 2 }),
  ];

  const plan = buildOutreachPlan(people, { date: DATE });
  assert.equal(plan.currentRound, 1);
  assert.deepEqual(plan.selected.map((entry) => entry.id), ["b1"]);
});

test("starts round two after all round-one contacts are terminal", () => {
  const people = [
    person({
      id: "a1",
      companyId: "a",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: "2026-08-31",
    }),
    person({ id: "a2", companyId: "a", priority: 2 }),
    person({
      id: "b1",
      companyId: "b",
      priority: 1,
      status: OUTREACH_STATUS.SKIPPED,
      batchDate: "2026-08-31",
    }),
    person({ id: "b2", companyId: "b", priority: 2 }),
  ];

  const plan = buildOutreachPlan(people, { date: DATE });
  assert.equal(plan.currentRound, 2);
  assert.deepEqual(plan.selected.map((entry) => entry.id), ["a2", "b2"]);
});

test("subtracts records already reserved today from the hard daily limit", () => {
  const people = [
    ...Array.from({ length: 29 }, (_, index) =>
      person({
        id: `sent-${index}`,
        companyId: `sent-company-${index}`,
        status: OUTREACH_STATUS.SENT,
        batchDate: DATE,
      }),
    ),
    person({ id: "new-a", companyId: "new-company-a" }),
    person({ id: "new-b", companyId: "new-company-b" }),
  ];
  const plan = buildOutreachPlan(people, { date: DATE });

  assert.equal(plan.reservedToday, 29);
  assert.equal(plan.selected.length, 1);
});

test("an ineligible historical record still consumes the daily cap", () => {
  const people = [
    ...Array.from({ length: 30 }, (_, index) =>
      person({
        id: `sent-${index}`,
        companyId: `sent-company-${index}`,
        eligible: false,
        status: OUTREACH_STATUS.SENT,
        batchDate: DATE,
      }),
    ),
    person({ id: "new", companyId: "new-company" }),
  ];

  const plan = buildOutreachPlan(people, { date: DATE });
  assert.equal(plan.reservedToday, 30);
  assert.equal(plan.selected.length, 0);
});

test("an ineligible sent contact remains part of company round history", () => {
  const people = [
    person({
      id: "a1",
      companyId: "a",
      eligible: false,
      priority: 1,
      status: OUTREACH_STATUS.SENT,
    }),
    person({ id: "a2", companyId: "a", priority: 2 }),
    person({ id: "b1", companyId: "b", priority: 1 }),
    person({ id: "b2", companyId: "b", priority: 2 }),
  ];

  const plan = buildOutreachPlan(people, { date: DATE });
  assert.equal(plan.currentRound, 1);
  assert.deepEqual(plan.selected.map((entry) => entry.id), ["b1"]);
});

test("fails closed when a prior ready batch is stale", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({
            id: "stale",
            companyId: "company-a",
            status: OUTREACH_STATUS.READY,
            batchDate: "2026-08-31",
          }),
        ],
        { date: DATE },
      ),
    (error) => error instanceof OutreachPlanError && error.code === "stale_ready_records",
  );
});

test("fails closed on out-of-order progress within a company", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({ id: "first", companyId: "company-a", priority: 1 }),
          person({
            id: "second",
            companyId: "company-a",
            priority: 2,
            status: OUTREACH_STATUS.SENT,
          }),
        ],
        { date: DATE },
      ),
    (error) =>
      error instanceof OutreachPlanError && error.code === "out_of_order_company_progress",
  );
});

test("excludes incomplete records instead of risking incorrect personalization", () => {
  const plan = buildOutreachPlan(
    [
      person({ id: "no-email", companyId: "company-a", email: "" }),
      person({ id: "valid", companyId: "company-b" }),
    ],
    { date: DATE },
  );
  assert.deepEqual(plan.selected.map((entry) => entry.id), ["valid"]);
  assert.equal(plan.exclusions.missingEmail, 1);
});

test("rejects a requested limit above the fixed safety cap", () => {
  assert.throws(
    () => buildOutreachPlan([], { date: DATE, limit: 31 }),
    (error) => error instanceof OutreachPlanError && error.code === "invalid_limit",
  );
});

test("does not select a business-relevant person without a permitted legal basis", () => {
  const plan = buildOutreachPlan(
    [
      person({
        id: "cold-list-person",
        companyId: "company-a",
        legalBasis: OUTREACH_LEGAL_BASIS.NONE,
        permissionEvidence: "",
      }),
    ],
    { date: DATE },
  );

  assert.equal(plan.selected.length, 0);
  assert.equal(plan.exclusions.noLegalBasis, 1);
});

test("does not select a person who opted out even when consent was recorded", () => {
  const plan = buildOutreachPlan(
    [person({ id: "opted-out", companyId: "company-a", optedOut: true })],
    { date: DATE },
  );

  assert.equal(plan.selected.length, 0);
  assert.equal(plan.exclusions.optedOut, 1);
});

test("treats a missing opt-out value as blocked", () => {
  const plan = buildOutreachPlan(
    [person({ id: "unset-opt-out", companyId: "company-a", optedOut: null })],
    { date: DATE },
  );

  assert.equal(plan.selected.length, 0);
  assert.equal(plan.exclusions.optedOut, 1);
});

test("requires evidence for consent or the similar-existing-customer exception", () => {
  const plan = buildOutreachPlan(
    [
      person({
        id: "missing-evidence",
        companyId: "company-a",
        legalBasis: OUTREACH_LEGAL_BASIS.EXISTING_CUSTOMER_SIMILAR,
        permissionEvidence: "",
      }),
    ],
    { date: DATE },
  );

  assert.equal(plan.selected.length, 0);
  assert.equal(plan.exclusions.missingPermissionEvidence, 1);
});

test("READY and FAILED contacts keep the workflow in the current round", () => {
  const people = [
    person({
      id: "a1",
      companyId: "a",
      priority: 1,
      status: OUTREACH_STATUS.READY,
      batchDate: DATE,
    }),
    person({ id: "a2", companyId: "a", priority: 2 }),
    person({
      id: "b1",
      companyId: "b",
      priority: 1,
      status: OUTREACH_STATUS.FAILED,
    }),
    person({ id: "b2", companyId: "b", priority: 2 }),
    person({ id: "c1", companyId: "c", priority: 1 }),
  ];

  const plan = buildOutreachPlan(people, { date: DATE });
  assert.equal(plan.currentRound, 1);
  assert.deepEqual(plan.blockers.map((entry) => entry.id), ["a1", "b1"]);
  assert.deepEqual(plan.selected.map((entry) => entry.id), ["c1"]);
});

test("a rerun after partial apply reserves successes and fills only remaining capacity", () => {
  const people = [
    ...Array.from({ length: 10 }, (_, index) =>
      person({
        id: `ready-${index}`,
        companyId: `ready-company-${index}`,
        status: OUTREACH_STATUS.READY,
        batchDate: DATE,
      }),
    ),
    ...Array.from({ length: 25 }, (_, index) =>
      person({ id: `new-${index}`, companyId: `new-company-${index}` }),
    ),
  ];

  const plan = buildOutreachPlan(people, { date: DATE });
  assert.equal(plan.reservedToday, 10);
  assert.equal(plan.selected.length, 20);
});

test("fails closed when two target People share one normalized email", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({ id: "a", companyId: "company-a", email: "Same@Example.test" }),
          person({ id: "b", companyId: "company-b", email: "same@example.test" }),
        ],
        { date: DATE },
      ),
    (error) => error instanceof OutreachPlanError && error.code === "duplicate_target_email",
  );
});

test("fails closed when today's reservations contain two People from one company", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({
            id: "a1",
            companyId: "company-a",
            priority: 1,
            status: OUTREACH_STATUS.SENT,
            batchDate: DATE,
          }),
          person({
            id: "a2",
            companyId: "company-a",
            priority: 2,
            status: OUTREACH_STATUS.READY,
            batchDate: DATE,
            round: 2,
          }),
        ],
        { date: DATE },
      ),
    (error) =>
      error instanceof OutreachPlanError && error.code === "duplicate_company_reserved_today",
  );
});

test("does not start round two at a company already reserved today", () => {
  const people = [
    person({
      id: "a1",
      companyId: "a",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: DATE,
    }),
    person({ id: "a2", companyId: "a", priority: 2 }),
    person({
      id: "b1",
      companyId: "b",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: DATE,
    }),
    person({ id: "b2", companyId: "b", priority: 2 }),
  ];

  const sameDayPlan = buildOutreachPlan(people, { date: DATE });
  assert.equal(sameDayPlan.currentRound, 2);
  assert.deepEqual(sameDayPlan.selected, []);

  const nextDayPlan = buildOutreachPlan(people, { date: "2026-09-02" });
  assert.deepEqual(nextDayPlan.selected.map((entry) => entry.id), ["a2", "b2"]);
});

test("a partial later-day rerun fills other companies but never repeats today's company", () => {
  const people = [
    person({
      id: "a1",
      companyId: "a",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: "2026-09-01",
    }),
    person({
      id: "b1",
      companyId: "b",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: "2026-09-01",
    }),
    person({
      id: "c1",
      companyId: "c",
      priority: 1,
      status: OUTREACH_STATUS.SENT,
      batchDate: "2026-09-02",
    }),
    person({
      id: "a2",
      companyId: "a",
      priority: 2,
      status: OUTREACH_STATUS.SENT,
      batchDate: "2026-09-03",
      round: 2,
    }),
    person({ id: "a3", companyId: "a", priority: 3 }),
    person({ id: "b2", companyId: "b", priority: 2 }),
    person({ id: "c2", companyId: "c", priority: 2 }),
  ];

  const plan = buildOutreachPlan(people, { date: "2026-09-03" });
  assert.equal(plan.currentRound, 2);
  assert.deepEqual(plan.selected.map((entry) => entry.id), ["b2", "c2"]);
  assert.equal(plan.selected.some((entry) => entry.companyId === "a"), false);
});

test("historical ineligible People still participate in duplicate email protection", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({
            id: "historical",
            companyId: "company-a",
            email: "same@example.test",
            eligible: false,
            status: OUTREACH_STATUS.SENT,
          }),
          person({ id: "new", companyId: "company-b", email: "same@example.test" }),
        ],
        { date: DATE },
      ),
    (error) => error instanceof OutreachPlanError && error.code === "duplicate_target_email",
  );
});

test("fails closed when processed outreach state has no positive stored round", () => {
  for (const status of [
    OUTREACH_STATUS.READY,
    OUTREACH_STATUS.SENT,
    OUTREACH_STATUS.REPLIED,
    OUTREACH_STATUS.SKIPPED,
    OUTREACH_STATUS.FAILED,
  ]) {
    assert.throws(
      () =>
        buildOutreachPlan(
          [person({ id: status, companyId: "company-a", status, round: null })],
          { date: DATE },
        ),
      (error) =>
        error instanceof OutreachPlanError &&
        error.code === "processed_record_invalid_round",
    );
  }
});

test("fails closed when processed outreach state has no valid batch date", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({
            id: "failed",
            companyId: "company-a",
            status: OUTREACH_STATUS.FAILED,
            batchDate: "not-a-date",
          }),
        ],
        { date: DATE },
      ),
    (error) =>
      error instanceof OutreachPlanError &&
      error.code === "processed_record_invalid_batch_date",
  );
});

test("fails closed when NOT_STARTED retains queue metadata", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({
            id: "dirty-retry",
            companyId: "company-a",
            batchDate: "2026-08-31",
            round: 1,
          }),
        ],
        { date: DATE },
      ),
    (error) =>
      error instanceof OutreachPlanError &&
      error.code === "not_started_has_queue_metadata",
  );
});

test("stored rounds prevent a skipped queued contact from being reordered into a duplicate round", () => {
  assert.throws(
    () =>
      buildOutreachPlan(
        [
          person({
            id: "queued-then-skipped",
            companyId: "company-a",
            priority: 2,
            status: OUTREACH_STATUS.SKIPPED,
            round: 1,
          }),
          person({
            id: "new-first-position",
            companyId: "company-a",
            priority: 1,
          }),
        ],
        { date: "2026-09-02" },
      ),
    (error) =>
      error instanceof OutreachPlanError &&
      error.code === "stored_round_position_mismatch",
  );
});

test("pre-queue suppression stays NOT_STARTED with no queue metadata", () => {
  const plan = buildOutreachPlan(
    [
      person({
        id: "suppressed-before-queue",
        companyId: "company-a",
        eligible: false,
        optedOut: true,
      }),
      person({ id: "target", companyId: "company-b" }),
    ],
    { date: DATE },
  );

  assert.deepEqual(plan.selected.map((entry) => entry.id), ["target"]);
});
