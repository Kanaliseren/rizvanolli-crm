import assert from "node:assert/strict";
import { test } from "vitest";
import {
  EPOCH_TS,
  type ExistingEmail,
  type MessageJoin,
  type PersonCompanyRecord,
  type ProjectedEmail,
  type SourceAssociation,
  type SourceMessage,
  type SourceParticipant,
  type SyncCursor,
} from "../src/emails.js";
import type { FailureState } from "../src/state.js";
import {
  advanceCursor,
  computeDirection,
  differs,
  EmailSyncer,
  isProcessed,
  projectEmail,
  truncateBody,
} from "../src/sync.js";
import { isFatalTwentyError, TwentyRequestError } from "../src/twenty.js";

const PERSON = "aaaaaaaa-1111-4111-8111-111111111111";
const COMPANY = "bbbbbbbb-1111-4111-8111-111111111111";

function message(overrides: Partial<SourceMessage> = {}): SourceMessage {
  return {
    id: "m1",
    isDraft: false,
    messageCampaignId: null,
    messageThreadId: "t1",
    receivedAt: "2026-08-18T10:00:00.000Z",
    subject: "Contract draft",
    text: "Hello there",
    ...overrides,
  };
}

function participant(overrides: Partial<SourceParticipant> = {}): SourceParticipant {
  return {
    displayName: null,
    handle: "someone@example.invalid",
    id: `p${Math.random()}`,
    messageId: "m1",
    personId: null,
    role: "to",
    workspaceMemberId: null,
    ...overrides,
  };
}

function association(overrides: Partial<SourceAssociation> = {}): SourceAssociation {
  return {
    createdAt: "2026-08-18T10:00:00.000Z",
    direction: "INCOMING",
    id: `a${Math.random()}`,
    messageId: "m1",
    ...overrides,
  };
}

function project(join: Partial<MessageJoin>, bodyMaxBytes = 100_000): ProjectedEmail {
  return projectEmail(
    {
      associations: join.associations ?? [association()],
      message: join.message ?? message(),
      participants: join.participants ?? [],
    },
    { bodyMaxBytes, companyByPersonId: new Map([[PERSON, COMPANY]]) },
  );
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

test("a redaction sentinel in subject or body fails closed instead of replicating", () => {
  // Twenty substitutes this literal for fields the reader may not see; a
  // channel below Everything visibility would otherwise store it as content.
  const SENTINEL = "FIELD_RESTRICTED_ADDITIONAL_PERMISSIONS_REQUIRED";
  for (const overrides of [{ text: SENTINEL }, { subject: SENTINEL }]) {
    assert.throws(
      () => project({ message: message(overrides) }),
      (error: unknown) => {
        const failure = error as TwentyRequestError;
        assert.equal(failure.category, "content_redacted");
        assert.equal(failure.retryable, false);
        assert.equal(isFatalTwentyError(failure), true);
        return true;
      },
    );
  }
  // A body that merely mentions the sentinel inside longer text is real mail.
  const mentioning = project({
    message: message({ text: `The API returned FIELD_RESTRICTED_ADDITIONAL_PERMISSIONS_REQUIRED today.` }),
  });
  assert.equal(mentioning.body.includes("FIELD_RESTRICTED"), true);
});

test("direction is recomputed from the complete current association set", () => {
  assert.equal(computeDirection([association({ direction: "INCOMING" })]), "INCOMING");
  assert.equal(
    computeDirection([association({ direction: "INCOMING" }), association({ direction: "OUTGOING" })]),
    "OUTGOING",
  );
  // No downgrade protection: removing the outgoing association must be allowed
  // to move the record back to INCOMING.
  assert.equal(computeDirection([association({ direction: "INCOMING" })]), "INCOMING");
  assert.equal(computeDirection([]), "INCOMING");
});

test("an OUTGOING record falls back to INCOMING once its association is removed", () => {
  const outgoing = project({
    associations: [association({ direction: "OUTGOING" })],
  });
  const afterRemoval = project({ associations: [association({ direction: "INCOMING" })] });
  assert.equal(outgoing.direction, "OUTGOING");
  assert.equal(afterRemoval.direction, "INCOMING");
  assert.equal(differs(outgoing, afterRemoval), true);
});

test("the body is truncated on a byte boundary with a marker", () => {
  assert.equal(truncateBody(null, 10), "");
  assert.equal(truncateBody("short", 10), "short");
  const truncated = truncateBody("abcdefghij", 4);
  assert.equal(truncated.startsWith("abcd"), true);
  assert.match(truncated, /truncated/);
  // A multi-byte character is never split into a replacement character.
  const multibyte = truncateBody("äää", 3);
  assert.equal(multibyte.includes("�"), false);
  assert.equal(multibyte.startsWith("ä"), true);
});

test("an empty subject becomes the record label (no subject)", () => {
  assert.equal(project({ message: message({ subject: "" }) }).name, "(no subject)");
  assert.equal(project({ message: message({ subject: "   " }) }).name, "(no subject)");
  assert.equal(project({ message: message({ subject: null }) }).name, "(no subject)");
  assert.equal(project({}).name, "Contract draft");
});

test("recipients are TO handles with CC appended when present", () => {
  const withoutCc = project({
    participants: [
      participant({ handle: "a@example.invalid", role: "to" }),
      participant({ handle: "b@example.invalid", role: "to" }),
    ],
  });
  assert.equal(withoutCc.recipients, "a@example.invalid, b@example.invalid");

  const withCc = project({
    participants: [
      participant({ handle: "a@example.invalid", role: "to" }),
      participant({ handle: "c@example.invalid", role: "cc" }),
      participant({ handle: "d@example.invalid", role: "cc" }),
      participant({ handle: "secret@example.invalid", role: "bcc" }),
    ],
  });
  assert.equal(withCc.recipients, "a@example.invalid, cc: c@example.invalid, d@example.invalid");
});

test("team members are deduplicated handles of participants with a member link", () => {
  const projected = project({
    participants: [
      participant({ handle: "nand@example.invalid", role: "from", workspaceMemberId: "w1" }),
      participant({ handle: "nand@example.invalid", role: "to", workspaceMemberId: "w1" }),
      participant({ handle: "dren@example.invalid", role: "cc", workspaceMemberId: "w2" }),
      participant({ handle: "outsider@example.invalid", role: "to" }),
    ],
  });
  assert.equal(projected.teamMembers, "nand@example.invalid, dren@example.invalid");
});

test("the counterparty link follows direction and the company follows the person", () => {
  const incoming = project({
    associations: [association({ direction: "INCOMING" })],
    participants: [
      participant({ handle: "them@example.invalid", personId: PERSON, role: "from" }),
      participant({ handle: "us@example.invalid", role: "to" }),
    ],
  });
  assert.equal(incoming.personId, PERSON);
  assert.equal(incoming.companyId, COMPANY);
  assert.equal(incoming.fromHandle, "them@example.invalid");

  const outgoing = project({
    associations: [association({ direction: "OUTGOING" })],
    participants: [
      participant({ handle: "us@example.invalid", role: "from", workspaceMemberId: "w1" }),
      participant({ handle: "them@example.invalid", personId: PERSON, role: "to" }),
      participant({ handle: "other@example.invalid", role: "to" }),
    ],
  });
  assert.equal(outgoing.personId, PERSON);
  assert.equal(outgoing.companyId, COMPANY);

  const unmatched = project({
    participants: [participant({ handle: "them@example.invalid", role: "from" })],
  });
  assert.equal(unmatched.personId, null);
  assert.equal(unmatched.companyId, null);
});

test("sourceCursor records the newest current association timestamp", () => {
  const projected = project({
    associations: [
      association({ createdAt: "2026-08-18T10:00:00.000Z" }),
      association({ createdAt: "2026-08-18T12:00:00.000Z" }),
    ],
  });
  assert.equal(projected.sourceCursor, "2026-08-18T12:00:00.000Z");
});

test("an unchanged projection is not written back", () => {
  const projected = project({});
  assert.equal(differs({ ...projected }, projected), false);
  assert.equal(differs({ ...projected, name: "Other" }, projected), true);
  // DATE_TIME values are compared as instants, not as spellings.
  assert.equal(
    differs({ ...projected, receivedAt: "2026-08-18T12:00:00+02:00" }, projected),
    false,
  );
});

// ---------------------------------------------------------------------------
// Cursor semantics
// ---------------------------------------------------------------------------

test("the cursor skips only IDs already done at exactly its timestamp", () => {
  const cursor: SyncCursor = { doneIdsAtTs: ["a1"], ts: "2026-08-18T10:00:00.000Z" };
  assert.equal(isProcessed(cursor, association({ createdAt: cursor.ts, id: "a1" })), true);
  assert.equal(isProcessed(cursor, association({ createdAt: cursor.ts, id: "a2" })), false);
  assert.equal(
    isProcessed(cursor, association({ createdAt: "2026-08-18T09:00:00.000Z", id: "a0" })),
    true,
  );
  assert.equal(
    isProcessed(cursor, association({ createdAt: "2026-08-18T11:00:00.000Z", id: "a3" })),
    false,
  );
});

test("advancing within one millisecond grows the done-set and a new instant resets it", () => {
  const start: SyncCursor = { doneIdsAtTs: [], ts: EPOCH_TS };
  const first = advanceCursor(start, association({ createdAt: "2026-08-18T10:00:00.000Z", id: "a1" }));
  assert.deepEqual(first, { doneIdsAtTs: ["a1"], ts: "2026-08-18T10:00:00.000Z" });

  const second = advanceCursor(first, association({ createdAt: "2026-08-18T10:00:00.000Z", id: "a2" }));
  assert.deepEqual(second.doneIdsAtTs, ["a1", "a2"]);

  const third = advanceCursor(second, association({ createdAt: "2026-08-18T10:00:01.000Z", id: "a3" }));
  assert.deepEqual(third, { doneIdsAtTs: ["a3"], ts: "2026-08-18T10:00:01.000Z" });

  // The cursor never moves backwards.
  assert.deepEqual(
    advanceCursor(third, association({ createdAt: "2026-08-18T09:00:00.000Z", id: "a0" })),
    third,
  );
});

// ---------------------------------------------------------------------------
// Fakes for the loop
// ---------------------------------------------------------------------------

class FakeSource {
  associations: SourceAssociation[] = [];
  batches: ProjectedEmail[][] = [];
  batchSupported = true;
  created: ProjectedEmail[] = [];
  destroyed: string[] = [];
  emails: ExistingEmail[] = [];
  messages: SourceMessage[] = [];
  participants: SourceParticipant[] = [];
  people: PersonCompanyRecord[] = [];
  singleCreates = 0;
  softDeletedTwins: string[] = [];
  stuckPageCursor = false;
  updated: { email: ProjectedEmail; id: string }[] = [];
  createError: (() => Error) | null = null;
  failCreateFor: string | null = null;

  async listAssociationsSince(sinceTs: string, pageSize: number, lastCursor: string | null = null) {
    const ordered = [...this.associations]
      .filter((row) => Date.parse(row.createdAt) >= Date.parse(sinceTs))
      .sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id.localeCompare(right.id)
          : left.createdAt.localeCompare(right.createdAt));
    const offset = lastCursor === null ? 0 : Number(lastCursor);
    const rows = ordered.slice(offset, offset + pageSize);
    if (this.stuckPageCursor) return { endCursor: "stuck", hasNextPage: true, rows };
    const hasNextPage = offset + pageSize < ordered.length;
    return { endCursor: hasNextPage ? String(offset + pageSize) : null, hasNextPage, rows };
  }

  async findMessagesByIds(ids: string[]) {
    return this.messages.filter((row) => ids.includes(row.id));
  }

  async findAssociationsByMessageIds(ids: string[]) {
    return this.associations.filter((row) => ids.includes(row.messageId));
  }

  async findParticipantsByMessageIds(ids: string[]) {
    return this.participants.filter((row) => ids.includes(row.messageId));
  }

  async findPeopleByIds(ids: string[]) {
    return this.people.filter((row) => ids.includes(row.id));
  }

  async findEmailsBySourceMessageIds(ids: string[]) {
    return this.emails.filter((row) => ids.includes(row.sourceMessageId));
  }

  async findEmailsBySourceMessageId(id: string) {
    return this.emails.filter((row) => row.sourceMessageId === id).slice(0, 2);
  }

  async findDeletedEmailIdsBySourceMessageId(_id: string) {
    return this.softDeletedTwins;
  }

  /**
   * Mirrors the real client: a batch never throws, and any failure hands the
   * whole batch back to the single-record path.
   */
  async createEmails(emails: ProjectedEmail[]) {
    if (!this.batchSupported) return { category: "batch_unsupported", written: false };
    if (this.createError) return { category: "graphql_error", written: false };
    this.batches.push(emails);
    this.created.push(...emails);
    return { category: null, written: true };
  }

  async createEmail(email: ProjectedEmail) {
    if (this.failCreateFor === email.sourceMessageId) {
      throw new TwentyRequestError("http_500", true);
    }
    if (this.createError) {
      const error = this.createError();
      this.createError = null;
      throw error;
    }
    this.singleCreates += 1;
    this.created.push(email);
    return `email-${this.created.length}`;
  }

  async updateEmail(id: string, email: ProjectedEmail) {
    this.updated.push({ email, id });
    return id;
  }

  async destroyEmail(id: string) {
    this.destroyed.push(id);
    return id;
  }
}

class FakeState {
  cursor: SyncCursor = { doneIdsAtTs: [], ts: EPOCH_TS };
  cursorWrites: SyncCursor[] = [];
  discarded = new Set<string>();
  failures = new Map<string, FailureState>();
  quarantined = new Map<string, FailureState>();

  async getCursor() {
    return this.cursor;
  }

  async setCursor(cursor: SyncCursor) {
    this.cursor = cursor;
    this.cursorWrites.push(cursor);
  }

  async excludedMessageIds() {
    return new Set([...this.quarantined.keys(), ...this.discarded]);
  }

  async getFailure(messageId: string) {
    return this.failures.get(messageId) ?? null;
  }

  async recordFailure(messageId: string, category: string, now: number) {
    const previous = this.failures.get(messageId);
    const failure: FailureState = {
      attempts: (previous?.attempts ?? 0) + 1,
      category,
      firstFailedAt: previous?.firstFailedAt ?? now,
      lastFailedAt: now,
    };
    this.failures.set(messageId, failure);
    return failure;
  }

  async clearFailure(messageId: string) {
    this.failures.delete(messageId);
  }

  async quarantine(messageId: string, failure: FailureState, _now: number) {
    this.quarantined.set(messageId, failure);
    this.failures.delete(messageId);
  }
}

function syncer(source: FakeSource, state: FakeState, overrides: Record<string, unknown> = {}) {
  return new EmailSyncer({
    bodyMaxBytes: 100_000,
    client: source,
    pageSize: 2,
    quarantineAfterMs: 21_600_000,
    random: () => 0,
    state,
    writeLog: () => {},
    ...overrides,
  });
}

function seedMessage(source: FakeSource, id: string, createdAt: string): void {
  source.messages.push(message({ id, subject: `Subject ${id}` }));
  source.associations.push(association({ createdAt, id: `assoc-${id}`, messageId: id }));
  source.participants.push(participant({ messageId: id, role: "from", handle: `${id}@example.invalid` }));
}

// ---------------------------------------------------------------------------
// Incremental loop
// ---------------------------------------------------------------------------

test("a first run backfills every association oldest first", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  seedMessage(source, "m3", "2026-08-18T10:00:02.000Z");

  const result = await syncer(source, state).tick(1_000);
  assert.equal(result.created, 3);
  assert.equal(result.stalled, false);
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m1", "m2", "m3"]);
  assert.deepEqual(state.cursor, {
    doneIdsAtTs: ["assoc-m3"],
    ts: "2026-08-18T10:00:02.000Z",
  });
});

test("a same-timestamp batch is neither skipped nor reprocessed on the next tick", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  const sharedTs = "2026-08-18T10:00:00.000Z";
  seedMessage(source, "m1", sharedTs);
  seedMessage(source, "m2", sharedTs);
  seedMessage(source, "m3", sharedTs);

  const first = await syncer(source, state).tick(1_000);
  assert.equal(first.created, 3);
  assert.deepEqual(state.cursor.doneIdsAtTs.sort(), ["assoc-m1", "assoc-m2", "assoc-m3"]);
  assert.equal(state.cursor.ts, sharedTs);

  // Everything at the boundary millisecond is already done: a second tick must
  // create nothing, and must not lose the rows either.
  for (const email of source.created) {
    source.emails.push({ ...email, id: `email-${email.sourceMessageId}` });
  }
  const second = await syncer(source, state).tick(2_000);
  assert.equal(second.created, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.processed, 0);
  assert.equal(source.created.length, 3);

  // A later association at the same millisecond is still picked up.
  seedMessage(source, "m4", sharedTs);
  const third = await syncer(source, state).tick(3_000);
  assert.equal(third.created, 1);
});

test("a late association on an imported message updates the existing record", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  await syncer(source, state).tick(1_000);
  const created = source.created[0];
  assert.ok(created);
  source.emails.push({ ...created, id: "email-1" });

  source.associations.push(association({
    createdAt: "2026-08-18T11:00:00.000Z",
    direction: "OUTGOING",
    id: "assoc-late",
    messageId: "m1",
  }));
  const result = await syncer(source, state).tick(2_000);
  assert.equal(result.updated, 1);
  assert.equal(source.updated[0]?.email.direction, "OUTGOING");
});

test("drafts, campaign mail and quarantined IDs are skipped without blocking the page", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  seedMessage(source, "m3", "2026-08-18T10:00:02.000Z");
  seedMessage(source, "m4", "2026-08-18T10:00:03.000Z");
  source.messages[0] = message({ id: "m1", isDraft: true });
  source.messages[1] = message({ id: "m2", messageCampaignId: "campaign-1" });
  state.quarantined.set("m3", {
    attempts: 12,
    category: "graphql_error",
    firstFailedAt: 0,
    lastFailedAt: 0,
  });

  const result = await syncer(source, state).tick(1_000);
  assert.equal(result.skipped, 3);
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m4"]);
  assert.equal(state.cursor.ts, "2026-08-18T10:00:03.000Z");
});

// ---------------------------------------------------------------------------
// Request budget
// ---------------------------------------------------------------------------

test("a page of new messages is written with batched creates, not one request each", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  for (let index = 0; index < 12; index += 1) {
    seedMessage(source, `m${index}`, `2026-08-18T10:00:${String(index).padStart(2, "0")}.000Z`);
  }

  const result = await syncer(source, state, { batchSize: 4, pageSize: 12 }).tick(1_000);
  assert.equal(result.created, 12);
  // Twelve new replicas cost three mutations, never twelve.
  assert.deepEqual(source.batches.map((batch) => batch.length), [4, 4, 4]);
  assert.equal(source.singleCreates, 0);
  assert.equal(state.cursor.ts, "2026-08-18T10:00:11.000Z");
});

test("a rejected batch falls back to single-record creates without losing a message", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  source.batchSupported = false;
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");

  const result = await syncer(source, state, { pageSize: 10 }).tick(1_000);
  assert.equal(result.created, 2);
  assert.equal(source.batches.length, 0);
  assert.equal(source.singleCreates, 2);
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m1", "m2"]);
});

test("a failed batch commits the cursor only up to the failing message", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  seedMessage(source, "m3", "2026-08-18T10:00:02.000Z");
  // The batch is handed back to the single-record path, where m2 fails.
  source.batchSupported = false;
  source.failCreateFor = "m2";

  const result = await syncer(source, state, { pageSize: 10 }).tick(1_000);
  assert.equal(result.stalled, true);
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m1"]);
  assert.equal(state.cursor.ts, "2026-08-18T10:00:00.000Z");
  assert.equal(state.failures.get("m2")?.attempts, 1);
});

test("a repeated page cursor fails closed instead of looping forever", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  source.stuckPageCursor = true;

  await assert.rejects(syncer(source, state).tick(1_000), /invalid_pagination/);
});

// ---------------------------------------------------------------------------
// Fail-closed boundary
// ---------------------------------------------------------------------------

test("a permanent API or permission fault stops the tick instead of quarantining", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  source.batchSupported = false;
  source.createError = () => new TwentyRequestError("http_403", false);

  await assert.rejects(syncer(source, state).tick(1_000), /http_403/);
  // Nothing is retried, quarantined, or written past the fault.
  assert.equal(state.failures.size, 0);
  assert.equal(state.quarantined.size, 0);
  assert.equal(source.created.length, 0);
  assert.deepEqual(state.cursor, { doneIdsAtTs: [], ts: EPOCH_TS });
});

test("a unique violation stays a per-message failure, not a connector-wide halt", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  source.batchSupported = false;
  source.createError = () => new TwentyRequestError("unique_violation", false);

  const result = await syncer(source, state).tick(1_000);
  assert.equal(result.stalled, true);
  assert.equal(state.failures.get("m1")?.category, "unique_violation");
});

// ---------------------------------------------------------------------------
// Upsert protocol
// ---------------------------------------------------------------------------

test("the upsert protocol creates on zero, updates on one, and touches nothing on two", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  const subject = syncer(source, state);

  let context = await subject.loadMessages(["m1"]);
  assert.equal(await subject.upsertMessage("m1", context), "created");

  const created = source.created[0];
  assert.ok(created);
  source.emails.push({ ...created, id: "email-1" });
  context = await subject.loadMessages(["m1"]);
  assert.equal(await subject.upsertMessage("m1", context), "unchanged");
  assert.equal(source.updated.length, 0);

  source.emails[0] = { ...source.emails[0]!, name: "Stale subject" };
  context = await subject.loadMessages(["m1"]);
  assert.equal(await subject.upsertMessage("m1", context), "updated");
  assert.equal(source.updated.length, 1);

  source.emails.push({ ...created, id: "email-2" });
  context = await subject.loadMessages(["m1"]);
  assert.equal(await subject.upsertMessage("m1", context), "duplicate");
  assert.equal(source.updated.length, 1);
  assert.equal(source.created.length, 1);
});

test("a unique violation with zero live matches destroys the soft-deleted twin and recreates", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  source.softDeletedTwins = ["twin-1"];
  source.createError = () => new TwentyRequestError("unique_violation", false);

  const subject = syncer(source, state);
  const context = await subject.loadMessages(["m1"]);
  assert.equal(await subject.upsertMessage("m1", context), "created");
  assert.deepEqual(source.destroyed, ["twin-1"]);
  assert.equal(source.created.length, 1);
});

test("a unique violation with no twin is rethrown rather than looping", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  source.softDeletedTwins = [];
  source.createError = () => new TwentyRequestError("unique_violation", false);

  const subject = syncer(source, state);
  const context = await subject.loadMessages(["m1"]);
  await assert.rejects(subject.upsertMessage("m1", context), /unique_violation/);
  assert.deepEqual(source.destroyed, []);
});

// ---------------------------------------------------------------------------
// Retry and quarantine
// ---------------------------------------------------------------------------

test("a failing message stalls the cursor instead of being skipped", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  source.createError = () => new TwentyRequestError("http_500", true);

  const result = await syncer(source, state).tick(1_000);
  assert.equal(result.stalled, true);
  assert.equal(result.created, 0);
  // The cursor stays before the failing row, so m2 is not skipped.
  assert.deepEqual(state.cursor, { doneIdsAtTs: [], ts: EPOCH_TS });
  assert.equal(state.failures.get("m1")?.attempts, 1);

  const recovered = await syncer(source, state).tick(2_000);
  assert.equal(recovered.stalled, false);
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m1", "m2"]);
  assert.equal(state.failures.has("m1"), false);
});

test("the attempt bound quarantines a poison message and lets the cursor pass", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  state.failures.set("m1", {
    attempts: 11,
    category: "graphql_error",
    firstFailedAt: 1_000,
    lastFailedAt: 1_000,
  });
  source.createError = () => new TwentyRequestError("graphql_error", true);

  const result = await syncer(source, state).tick(2_000);
  assert.equal(result.quarantined, 1);
  assert.equal(result.stalled, false);
  assert.equal(state.quarantined.get("m1")?.attempts, 12);
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m2"]);
  assert.equal(state.cursor.ts, "2026-08-18T10:00:01.000Z");
});

test("the wall-clock bound quarantines well before twelve attempts", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  seedMessage(source, "m2", "2026-08-18T10:00:01.000Z");
  state.failures.set("m1", {
    attempts: 3,
    category: "http_500",
    firstFailedAt: 1_000,
    lastFailedAt: 1_000,
  });
  source.createError = () => new TwentyRequestError("http_500", true);

  const stillWithinBudget = await syncer(source, state).tick(1_000 + 21_599_999);
  assert.equal(stillWithinBudget.quarantined, 0);
  assert.equal(stillWithinBudget.stalled, true);

  const result = await syncer(source, state).tick(1_000 + 21_600_000);
  assert.equal(result.quarantined, 1);
  assert.equal(state.quarantined.get("m1")?.attempts, 4);
  assert.equal(state.quarantined.get("m1")?.category, "http_500");
  assert.deepEqual(source.created.map((email) => email.sourceMessageId), ["m2"]);
});

test("exponential backoff holds a retry back within a tick", async () => {
  const source = new FakeSource();
  const state = new FakeState();
  seedMessage(source, "m1", "2026-08-18T10:00:00.000Z");
  state.failures.set("m1", {
    attempts: 2,
    category: "http_500",
    firstFailedAt: 1_000,
    lastFailedAt: 100_000,
  });

  // Full jitter of 1.0 on attempt 2 delays the next attempt by 20 seconds.
  const held = await syncer(source, state, { random: () => 0.999 }).tick(105_000);
  assert.equal(held.stalled, true);
  assert.equal(source.created.length, 0);

  const due = await syncer(source, state, { random: () => 0.999 }).tick(121_000);
  assert.equal(due.stalled, false);
  assert.equal(source.created.length, 1);
});
