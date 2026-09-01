export const DAILY_LIMIT = 30;
export const APPROVED_SENDER = "dren@vlair.ai";

export const OUTREACH_LEGAL_BASIS = Object.freeze({
  NONE: "NONE",
  CONSENT: "CONSENT",
  EXISTING_CUSTOMER_SIMILAR: "EXISTING_CUSTOMER_SIMILAR",
});

export const OUTREACH_STATUS = Object.freeze({
  NOT_STARTED: "NOT_STARTED",
  READY: "READY",
  SENT: "SENT",
  REPLIED: "REPLIED",
  SKIPPED: "SKIPPED",
  FAILED: "FAILED",
});

const KNOWN_STATUSES = new Set(Object.values(OUTREACH_STATUS));
const KNOWN_LEGAL_BASES = new Set(Object.values(OUTREACH_LEGAL_BASIS));
const TERMINAL_STATUSES = new Set([
  OUTREACH_STATUS.SENT,
  OUTREACH_STATUS.REPLIED,
  OUTREACH_STATUS.SKIPPED,
]);
const OUT_OF_ORDER_STATUSES = new Set([
  OUTREACH_STATUS.READY,
  OUTREACH_STATUS.SENT,
  OUTREACH_STATUS.REPLIED,
  OUTREACH_STATUS.FAILED,
]);

export class OutreachPlanError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "OutreachPlanError";
    this.code = code;
    this.details = details;
  }
}

export function buildOutreachPlan(people, options) {
  const date = requireIsoDate(options?.date);
  const requestedLimit = options?.limit ?? DAILY_LIMIT;

  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > DAILY_LIMIT) {
    throw new OutreachPlanError("invalid_limit", { maximum: DAILY_LIMIT });
  }

  const normalized = normalizePeople(people);
  const businessEligible = normalized.filter((person) => person.eligible);
  const exclusions = summarizeExclusions(businessEligible);
  const programPeople = normalized.filter(
    (person) => canTarget(person) || person.status !== OUTREACH_STATUS.NOT_STARTED,
  );
  const usable = programPeople.filter(isUsableProgramPerson);

  assertUniqueIds(normalized);
  assertKnownStatuses(normalized);
  assertKnownLegalBases(normalized);
  assertProcessedPeopleKeepCompany(programPeople);
  assertValidProgramState(programPeople);
  assertUniqueTargetEmails(programPeople);

  const groups = groupAndSortByCompany(usable);
  assertNoOutOfOrderProgress(groups);
  assertStoredRoundsMatchOrdering(groups);

  const staleReady = normalized.filter(
    (person) =>
      person.status === OUTREACH_STATUS.READY && person.batchDate !== date,
  );
  if (staleReady.length > 0) {
    throw new OutreachPlanError("stale_ready_records", {
      count: staleReady.length,
      personIds: staleReady.map((person) => person.id).sort(),
    });
  }

  const reservedToday = normalized.filter(
    (person) => person.batchDate === date && person.status !== OUTREACH_STATUS.NOT_STARTED,
  );
  if (reservedToday.length > DAILY_LIMIT) {
    throw new OutreachPlanError("daily_limit_already_exceeded", {
      count: reservedToday.length,
      maximum: DAILY_LIMIT,
    });
  }
  assertOneCompanyPerReservedDay(reservedToday);
  const reservedCompanyIdsToday = new Set(
    reservedToday.map((person) => person.companyId).filter(Boolean),
  );

  const roundState = findCurrentRound(groups);
  const remainingCapacity = Math.min(
    requestedLimit,
    DAILY_LIMIT - reservedToday.length,
  );

  if (roundState === null) {
    return {
      date,
      sender: APPROVED_SENDER,
      maximumPerDay: DAILY_LIMIT,
      requestedLimit,
      reservedToday: reservedToday.length,
      remainingCapacity,
      currentRound: null,
      selected: [],
      blockers: [],
      exclusions,
      eligibleCompanies: groups.size,
      complete: true,
    };
  }

  const candidates = roundState.candidates;
  const blockers = candidates
    .filter((person) => person.status !== OUTREACH_STATUS.NOT_STARTED)
    .map(toPlanPerson);
  const selectable = candidates
    .filter(
      (person) =>
        person.status === OUTREACH_STATUS.NOT_STARTED &&
        !reservedCompanyIdsToday.has(person.companyId),
    )
    .sort(compareCompanyThenPerson)
    .slice(0, remainingCapacity)
    .map((person) => ({ ...toPlanPerson(person), round: roundState.round }));

  assertOneCompanyPerBatch(selectable);

  return {
    date,
    sender: APPROVED_SENDER,
    maximumPerDay: DAILY_LIMIT,
    requestedLimit,
    reservedToday: reservedToday.length,
    remainingCapacity,
    currentRound: roundState.round,
    selected: selectable,
    blockers,
    exclusions,
    eligibleCompanies: groups.size,
    complete: false,
  };
}

function normalizePeople(people) {
  if (!Array.isArray(people)) throw new OutreachPlanError("invalid_people_input");

  return people.map((person) => {
    if (!person || typeof person !== "object") {
      throw new OutreachPlanError("invalid_person_record");
    }
    return {
      id: stringOrEmpty(person.id),
      firstName: stringOrEmpty(person.firstName).trim(),
      lastName: stringOrEmpty(person.lastName).trim(),
      email: stringOrEmpty(person.email).trim().toLowerCase(),
      companyId: stringOrEmpty(person.companyId).trim(),
      companyName: stringOrEmpty(person.companyName).trim(),
      createdAt: stringOrEmpty(person.createdAt),
      eligible: person.eligible === true,
      legalBasis: stringOrEmpty(person.legalBasis).trim() || OUTREACH_LEGAL_BASIS.NONE,
      permissionEvidence: stringOrEmpty(person.permissionEvidence).trim(),
      // Null or missing is treated as opted out. An operator must explicitly
      // clear this gate before the record can ever become targetable.
      optedOut: person.optedOut !== false,
      priority:
        typeof person.priority === "number" && Number.isFinite(person.priority)
          ? person.priority
          : null,
      status: stringOrEmpty(person.status).trim() || OUTREACH_STATUS.NOT_STARTED,
      batchDate: stringOrEmpty(person.batchDate).trim() || null,
      round:
        typeof person.round === "number" && Number.isInteger(person.round)
          ? person.round
          : null,
    };
  });
}

function summarizeExclusions(people) {
  const counts = {
    optedOut: 0,
    noLegalBasis: 0,
    missingPermissionEvidence: 0,
    missingCompany: 0,
    missingCompanyName: 0,
    missingEmail: 0,
    missingFirstName: 0,
  };

  for (const person of people) {
    if (person.optedOut) counts.optedOut += 1;
    if (person.legalBasis === OUTREACH_LEGAL_BASIS.NONE) counts.noLegalBasis += 1;
    if (
      person.legalBasis !== OUTREACH_LEGAL_BASIS.NONE &&
      !person.permissionEvidence
    ) counts.missingPermissionEvidence += 1;
    if (!person.companyId) counts.missingCompany += 1;
    if (!person.companyName) counts.missingCompanyName += 1;
    if (!person.email) counts.missingEmail += 1;
    if (!person.firstName) counts.missingFirstName += 1;
  }
  return counts;
}

function canTarget(person) {
  return (
    person.eligible === true &&
    person.optedOut === false &&
    person.legalBasis !== OUTREACH_LEGAL_BASIS.NONE &&
    person.permissionEvidence.length > 0
  );
}

function isUsableProgramPerson(person) {
  if (!person.id || !person.companyId || !person.companyName) return false;
  if (person.status !== OUTREACH_STATUS.NOT_STARTED) return true;
  return Boolean(person.email && person.firstName);
}

function assertUniqueIds(people) {
  const seen = new Set();
  for (const person of people) {
    if (!person.id) throw new OutreachPlanError("missing_person_id");
    if (seen.has(person.id)) {
      throw new OutreachPlanError("duplicate_person_id", { personId: person.id });
    }
    seen.add(person.id);
  }
}

function assertKnownStatuses(people) {
  const unknown = people.filter((person) => !KNOWN_STATUSES.has(person.status));
  if (unknown.length > 0) {
    throw new OutreachPlanError("unknown_status", {
      personIds: unknown.map((person) => person.id).sort(),
    });
  }
}

function assertKnownLegalBases(people) {
  const unknown = people.filter((person) => !KNOWN_LEGAL_BASES.has(person.legalBasis));
  if (unknown.length > 0) {
    throw new OutreachPlanError("unknown_legal_basis", {
      personIds: unknown.map((person) => person.id).sort(),
    });
  }
}

function assertProcessedPeopleKeepCompany(people) {
  const invalid = people.filter(
    (person) =>
      person.status !== OUTREACH_STATUS.NOT_STARTED &&
      (!person.companyId || !person.companyName),
  );
  if (invalid.length > 0) {
    throw new OutreachPlanError("processed_record_missing_company", {
      personIds: invalid.map((person) => person.id).sort(),
    });
  }
}

function assertValidProgramState(people) {
  const dirtyNotStarted = people.filter(
    (person) =>
      person.status === OUTREACH_STATUS.NOT_STARTED &&
      (person.batchDate !== null || person.round !== null),
  );
  if (dirtyNotStarted.length > 0) {
    throw new OutreachPlanError("not_started_has_queue_metadata", {
      personIds: dirtyNotStarted.map((person) => person.id).sort(),
    });
  }

  const processedWithoutRound = people.filter(
    (person) =>
      person.status !== OUTREACH_STATUS.NOT_STARTED &&
      (!Number.isInteger(person.round) || person.round < 1),
  );
  if (processedWithoutRound.length > 0) {
    throw new OutreachPlanError("processed_record_invalid_round", {
      personIds: processedWithoutRound.map((person) => person.id).sort(),
    });
  }

  const processedWithoutBatchDate = people.filter(
    (person) =>
      person.status !== OUTREACH_STATUS.NOT_STARTED &&
      !isIsoDate(person.batchDate),
  );
  if (processedWithoutBatchDate.length > 0) {
    throw new OutreachPlanError("processed_record_invalid_batch_date", {
      personIds: processedWithoutBatchDate.map((person) => person.id).sort(),
    });
  }
}

function assertUniqueTargetEmails(people) {
  const idsByEmail = new Map();
  for (const person of people) {
    if (!person.email) continue;
    const ids = idsByEmail.get(person.email) ?? [];
    ids.push(person.id);
    idsByEmail.set(person.email, ids);
  }
  const duplicates = [...idsByEmail.entries()].filter(([, ids]) => ids.length > 1);
  if (duplicates.length > 0) {
    throw new OutreachPlanError("duplicate_target_email", {
      personIds: duplicates.flatMap(([, ids]) => ids).sort(),
    });
  }
}

function assertOneCompanyPerReservedDay(people) {
  const counts = new Map();
  for (const person of people) {
    if (!person.companyId) continue;
    counts.set(person.companyId, (counts.get(person.companyId) ?? 0) + 1);
  }
  const duplicateCompanyIds = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([companyId]) => companyId)
    .sort();
  if (duplicateCompanyIds.length > 0) {
    throw new OutreachPlanError("duplicate_company_reserved_today", {
      companyIds: duplicateCompanyIds,
    });
  }
}

function groupAndSortByCompany(people) {
  const groups = new Map();
  for (const person of people) {
    const group = groups.get(person.companyId) ?? [];
    group.push(person);
    groups.set(person.companyId, group);
  }
  for (const group of groups.values()) group.sort(comparePersonPriority);
  return groups;
}

function comparePersonPriority(left, right) {
  const leftPriority = left.priority ?? Number.POSITIVE_INFINITY;
  const rightPriority = right.priority ?? Number.POSITIVE_INFINITY;
  return (
    leftPriority - rightPriority ||
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

function compareCompanyThenPerson(left, right) {
  return (
    left.companyName.localeCompare(right.companyName, "nl") ||
    left.companyId.localeCompare(right.companyId) ||
    comparePersonPriority(left, right)
  );
}

function assertNoOutOfOrderProgress(groups) {
  for (const [companyId, people] of groups) {
    let earlierUnfinished = false;
    for (const person of people) {
      if (earlierUnfinished && OUT_OF_ORDER_STATUSES.has(person.status)) {
        throw new OutreachPlanError("out_of_order_company_progress", {
          companyId,
          personId: person.id,
        });
      }
      if (!TERMINAL_STATUSES.has(person.status)) earlierUnfinished = true;
    }
  }
}

function assertStoredRoundsMatchOrdering(groups) {
  for (const [companyId, people] of groups) {
    for (let index = 0; index < people.length; index += 1) {
      const person = people[index];
      if (
        person.status !== OUTREACH_STATUS.NOT_STARTED &&
        person.round !== index + 1
      ) {
        throw new OutreachPlanError("stored_round_position_mismatch", {
          companyId,
          personId: person.id,
          storedRound: person.round,
          expectedRound: index + 1,
        });
      }
    }
  }
}

function findCurrentRound(groups) {
  const maximumRound = Math.max(0, ...[...groups.values()].map((group) => group.length));
  for (let round = 1; round <= maximumRound; round += 1) {
    const candidates = [...groups.values()]
      .map((group) => group[round - 1])
      .filter(Boolean);
    if (candidates.some((person) => !TERMINAL_STATUSES.has(person.status))) {
      return { round, candidates };
    }
  }
  return null;
}

function assertOneCompanyPerBatch(selected) {
  const companyIds = selected.map((person) => person.companyId);
  if (new Set(companyIds).size !== companyIds.length) {
    throw new OutreachPlanError("duplicate_company_in_batch");
  }
}

function toPlanPerson(person) {
  return {
    id: person.id,
    firstName: person.firstName,
    lastName: person.lastName,
    companyId: person.companyId,
    companyName: person.companyName,
    status: person.status,
  };
}

function requireIsoDate(value) {
  if (!isIsoDate(value)) {
    throw new OutreachPlanError("invalid_date");
  }
  return value;
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function stringOrEmpty(value) {
  return typeof value === "string" ? value : "";
}
