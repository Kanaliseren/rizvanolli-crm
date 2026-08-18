import {
  NO_SUBJECT,
  TRUNCATION_MARKER,
  type EmailDirection,
  type ExistingEmail,
  type MessageJoin,
  type ProjectedEmail,
  type SourceAssociation,
  type SourceParticipant,
  type SyncCursor,
} from "./emails.js";
import { logEvent } from "./logger.js";
import type { FailureState, InboxState } from "./state.js";
import { isFatalTwentyError, TwentyRequestError, type TwentyClient } from "./twenty.js";

/** Mirrors the Easybell retry contract: twelve attempts, then it is poison. */
const MAX_ATTEMPTS = 12;
const MAX_BACKOFF_MS = 3_600_000;
const BASE_BACKOFF_MS = 10_000;
/**
 * New replicas are written in batches, so a full page costs a couple of
 * mutations instead of one per message (§6 request budget).
 */
const CREATE_BATCH_SIZE = 30;

export type UpsertOutcome = "created" | "updated" | "unchanged" | "duplicate";

/**
 * What a message needs written, decided from the page context alone. Planning
 * is separated from writing so that consecutive creates can be batched while
 * the cursor still advances in strict row order.
 */
export type PlannedWrite =
  | { kind: "create"; projected: ProjectedEmail }
  | { kind: "duplicate" }
  | { kind: "unchanged" }
  | { kind: "update"; id: string; projected: ProjectedEmail };

interface BatchEntry {
  hadFailure: boolean;
  messageId: string;
  projected: ProjectedEmail;
}

export interface TickResult {
  created: number;
  duplicates: number;
  pages: number;
  processed: number;
  quarantined: number;
  skipped: number;
  stalled: boolean;
  unchanged: number;
  updated: number;
}

/** The complete current source state for one page of associations. */
export interface PageContext {
  companyByPersonId: Map<string, string | null>;
  existingBySourceMessageId: Map<string, ExistingEmail[]>;
  joins: Map<string, MessageJoin>;
}

type SyncClient = Pick<
  TwentyClient,
  | "createEmail"
  | "createEmails"
  | "destroyEmail"
  | "findAssociationsByMessageIds"
  | "findDeletedEmailIdsBySourceMessageId"
  | "findEmailsBySourceMessageIds"
  | "findMessagesByIds"
  | "findParticipantsByMessageIds"
  | "findPeopleByIds"
  | "listAssociationsSince"
  | "updateEmail"
>;

type SyncStateStore = Pick<
  InboxState,
  | "clearFailure"
  | "excludedMessageIds"
  | "getCursor"
  | "getFailure"
  | "quarantine"
  | "recordFailure"
  | "setCursor"
>;

export interface EmailSyncerOptions {
  batchSize?: number;
  bodyMaxBytes: number;
  client: SyncClient;
  maxAttempts?: number;
  pageSize: number;
  quarantineAfterMs: number;
  random?: () => number;
  state: SyncStateStore;
  writeLog?: (line: string) => void;
}

// ---------------------------------------------------------------------------
// Cursor arithmetic
// ---------------------------------------------------------------------------

/**
 * True when the row is already covered by the cursor. The association query is
 * `createdAt >= ts`, never `>`, because Twenty's bulk imports give many
 * associations the same millisecond; `doneIdsAtTs` is what keeps that boundary
 * group from being reprocessed on every tick.
 */
export function isProcessed(cursor: SyncCursor, association: SourceAssociation): boolean {
  const rowTime = Date.parse(association.createdAt);
  const cursorTime = Date.parse(cursor.ts);
  if (Number.isFinite(rowTime) && Number.isFinite(cursorTime) && rowTime < cursorTime) return true;
  return association.createdAt === cursor.ts && cursor.doneIdsAtTs.includes(association.id);
}

/**
 * Advancing to a new timestamp resets the done-set, so its size is bounded by
 * a single import batch rather than growing without limit.
 */
export function advanceCursor(cursor: SyncCursor, association: SourceAssociation): SyncCursor {
  if (association.createdAt === cursor.ts) {
    return {
      doneIdsAtTs: cursor.doneIdsAtTs.includes(association.id)
        ? cursor.doneIdsAtTs
        : [...cursor.doneIdsAtTs, association.id],
      ts: cursor.ts,
    };
  }
  const rowTime = Date.parse(association.createdAt);
  const cursorTime = Date.parse(cursor.ts);
  if (Number.isFinite(rowTime) && Number.isFinite(cursorTime) && rowTime < cursorTime) {
    return cursor;
  }
  return { doneIdsAtTs: [association.id], ts: association.createdAt };
}

// ---------------------------------------------------------------------------
// Projection (§4 field table)
// ---------------------------------------------------------------------------

/**
 * Direction is always recomputed from the message's complete current
 * association set: OUTGOING if any current association is OUTGOING, else
 * INCOMING. There is deliberately no "never downgrade" rule — when a channel
 * is deleted the associations disappear and the value must be allowed to fall
 * back to INCOMING.
 */
export function computeDirection(associations: SourceAssociation[]): EmailDirection {
  return associations.some((association) => association.direction.toUpperCase() === "OUTGOING")
    ? "OUTGOING"
    : "INCOMING";
}

/** Byte-bounded truncation that never splits a UTF-8 character. */
export function truncateBody(text: string | null, maxBytes: number): string {
  if (!text) return "";
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= maxBytes) return text;
  let truncated = buffer.subarray(0, maxBytes).toString("utf8");
  while (truncated.endsWith("�")) truncated = truncated.slice(0, -1);
  return `${truncated}${TRUNCATION_MARKER}`;
}

function role(participant: SourceParticipant): string {
  return participant.role.trim().toLowerCase();
}

function handlesOf(participants: SourceParticipant[]): string[] {
  const handles: string[] = [];
  for (const participant of participants) {
    const handle = participant.handle?.trim();
    if (handle && !handles.includes(handle)) handles.push(handle);
  }
  return handles;
}

/**
 * Twenty redacts fields the reader may not see by substituting this literal
 * sentinel for the value — the read succeeds, so nothing else fails. A channel
 * below Everything visibility would therefore silently replicate the sentinel
 * as email content (staging gate finding, 2026-08-18). An exact-match hit is a
 * permission fault, and permission faults fail closed connector-wide (§10);
 * the fix is the runbook's visibility procedure, not a retry.
 */
const REDACTION_SENTINEL = "FIELD_RESTRICTED_ADDITIONAL_PERMISSIONS_REQUIRED";

export function projectEmail(
  join: MessageJoin,
  options: { bodyMaxBytes: number; companyByPersonId: Map<string, string | null> },
): ProjectedEmail {
  const { associations, message, participants } = join;
  if (message.subject === REDACTION_SENTINEL || message.text === REDACTION_SENTINEL) {
    throw new TwentyRequestError("content_redacted", false);
  }
  const direction = computeDirection(associations);
  const from = participants.find((participant) => role(participant) === "from");
  const to = participants.filter((participant) => role(participant) === "to");
  const cc = participants.filter((participant) => role(participant) === "cc");

  const toHandles = handlesOf(to);
  const ccHandles = handlesOf(cc);
  const recipients = ccHandles.length === 0
    ? toHandles.join(", ")
    : [...toHandles, `cc: ${ccHandles.join(", ")}`].filter((part) => part.length > 0).join(", ");

  // Twenty sets workspaceMemberId by exact handle/login-email match, so this
  // lists members involved in the mail. It approximates, and never proves,
  // channel ownership — which the core API does not expose at all.
  const teamMembers = handlesOf(
    participants.filter((participant) => participant.workspaceMemberId !== null),
  ).join(", ");

  const counterparty = direction === "OUTGOING" ? to[0] : from;
  const personId = counterparty?.personId ?? null;
  const companyId = personId ? options.companyByPersonId.get(personId) ?? null : null;

  const subject = message.subject?.trim();
  const sourceCursor = associations
    .map((association) => association.createdAt)
    .sort()
    .at(-1) ?? null;

  return {
    body: truncateBody(message.text, options.bodyMaxBytes),
    companyId,
    direction,
    fromHandle: from?.handle?.trim() ?? "",
    fromName: from?.displayName?.trim() ?? "",
    name: subject && subject.length > 0 ? subject : NO_SUBJECT,
    personId,
    receivedAt: message.receivedAt,
    recipients,
    sourceCursor,
    sourceMessageId: message.id,
    sourceThreadId: message.messageThreadId,
    teamMembers,
  };
}

/** Field-by-field comparison; an unchanged record is never written back. */
export function differs(existing: ProjectedEmail, projected: ProjectedEmail): boolean {
  const fields: (keyof ProjectedEmail)[] = [
    "body",
    "companyId",
    "direction",
    "fromHandle",
    "fromName",
    "name",
    "personId",
    "receivedAt",
    "recipients",
    "sourceCursor",
    "sourceMessageId",
    "sourceThreadId",
    "teamMembers",
  ];
  return fields.some((field) => normalize(existing[field]) !== normalize(projected[field]));
}

function normalize(value: string | null): string {
  if (value === null) return "";
  // Twenty normalizes DATE_TIME values, so compare instants, not spellings.
  const parsed = /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? String(parsed) : value;
}

// ---------------------------------------------------------------------------
// Incremental sync loop
// ---------------------------------------------------------------------------

export class EmailSyncer {
  constructor(private readonly options: EmailSyncerOptions) {}

  /**
   * One incremental pass. Pages are strictly sequential and oldest first; the
   * cursor never advances past a message still inside its retry budget, so
   * nothing is skipped, but the stall is bounded by attempts and by wall clock
   * so a poison message can never halt ingest permanently.
   */
  async tick(now = Date.now()): Promise<TickResult> {
    const result: TickResult = {
      created: 0,
      duplicates: 0,
      pages: 0,
      processed: 0,
      quarantined: 0,
      skipped: 0,
      stalled: false,
      unchanged: 0,
      updated: 0,
    };
    const excluded = await this.options.state.excludedMessageIds();
    let cursor = await this.options.state.getCursor();
    // The filter timestamp is fixed for the whole tick: the GraphQL `after`
    // cursor belongs to one query, so narrowing the filter mid-pagination
    // would make the two disagree. The Redis cursor still advances per row,
    // and the next tick starts from it.
    const filterTs = cursor.ts;
    let lastCursorPage: string | null = null;
    const seenPageCursors = new Set<string>();
    const upserted = new Set<string>();

    for (;;) {
      const page = await this.options.client.listAssociationsSince(
        filterTs,
        this.options.pageSize,
        lastCursorPage,
      );
      result.pages += 1;
      const pending = page.rows.filter((row) => !isProcessed(cursor, row));

      if (pending.length > 0) {
        const context = await this.loadMessages(
          [...new Set(pending.map((row) => row.messageId))],
        );
        const outcome = await this.runPage(pending, context, {
          cursor,
          excluded,
          now,
          result,
          upserted,
        });
        cursor = outcome.cursor;
        if (outcome.stalled) {
          result.stalled = true;
          return result;
        }
      }

      if (!page.hasNextPage) return result;
      // A missing or repeated page cursor is a server-side pagination fault
      // that would otherwise spin this tick forever, blocking every other
      // scheduled job. It fails closed and non-retryably, exactly as the bulk
      // join does.
      const next = page.endCursor;
      if (next === null || seenPageCursors.has(next)) {
        throw new TwentyRequestError("invalid_pagination", false);
      }
      seenPageCursors.add(next);
      lastCursorPage = next;
    }
  }

  /**
   * One page of association rows. Creates are buffered and written in batches,
   * so the cursor may only advance across a row once every write that row
   * depends on has landed: rows behind an unwritten batch stay staged, and a
   * failed write commits only the rows that precede it.
   */
  private async runPage(
    rows: SourceAssociation[],
    context: PageContext,
    scope: {
      cursor: SyncCursor;
      excluded: Set<string>;
      now: number;
      result: TickResult;
      upserted: Set<string>;
    },
  ): Promise<{ cursor: SyncCursor; stalled: boolean }> {
    const { excluded, now, result, upserted } = scope;
    let cursor = scope.cursor;
    let batch: BatchEntry[] = [];
    let staged: SourceAssociation[] = [];

    const commit = async (committed: SourceAssociation[]): Promise<void> => {
      if (committed.length === 0) return;
      for (const row of committed) cursor = advanceCursor(cursor, row);
      await this.options.state.setCursor(cursor);
    };

    /** Writes the buffered creates and commits the rows they cover. */
    const flush = async (): Promise<string | null> => {
      const failedAt = batch.length === 0 ? null : await this.writeBatch(batch, result, now);
      const boundary = failedAt === null
        ? staged.length
        : staged.findIndex((row) => row.messageId === failedAt);
      await commit(staged.slice(0, boundary < 0 ? staged.length : boundary));
      batch = [];
      staged = [];
      return failedAt;
    };

    for (const row of rows) {
      const messageId = row.messageId;
      const message = context.joins.get(messageId)?.message;

      // Drafts, campaign mail, quarantined IDs, and rows for a message already
      // handled earlier in this tick need no write at all; they only have to
      // stay in row order behind any unwritten batch.
      if (excluded.has(messageId) || !message || message.isDraft ||
        message.messageCampaignId !== null) {
        if (!upserted.has(messageId)) result.skipped += 1;
        staged.push(row);
        continue;
      }
      if (upserted.has(messageId)) {
        staged.push(row);
        continue;
      }

      const failure = await this.options.state.getFailure(messageId);
      if (failure) {
        if (this.isExhausted(failure, now)) {
          await this.quarantine(messageId, failure, now);
          excluded.add(messageId);
          result.quarantined += 1;
          staged.push(row);
          continue;
        }
        if (now < this.nextAttemptAt(failure)) {
          // The cursor must not pass a message still inside its retry budget.
          await flush();
          return { cursor, stalled: true };
        }
      }

      const planned = this.planMessage(messageId, context);
      if (planned.kind === "create") {
        batch.push({ hadFailure: failure !== null, messageId, projected: planned.projected });
        upserted.add(messageId);
        staged.push(row);
        if (batch.length >= (this.options.batchSize ?? CREATE_BATCH_SIZE)) {
          if (await flush() !== null) return { cursor, stalled: true };
        }
        continue;
      }

      // Every other action is at most one request, so the buffered creates are
      // written first and the cursor stays in row order.
      if (await flush() !== null) return { cursor, stalled: true };

      if (planned.kind === "update") {
        try {
          await this.options.client.updateEmail(planned.id, planned.projected);
          result.updated += 1;
        } catch (error) {
          const decision = await this.handleFailure(messageId, error, now, result);
          if (decision === "stall") return { cursor, stalled: true };
          excluded.add(messageId);
          await commit([row]);
          continue;
        }
      } else if (planned.kind === "unchanged") {
        result.unchanged += 1;
      } else {
        result.duplicates += 1;
      }

      if (failure) await this.options.state.clearFailure(messageId);
      upserted.add(messageId);
      result.processed += 1;
      await commit([row]);
    }

    // The final flush advances the cursor, so it must complete before the
    // result is built.
    const stalled = await flush() !== null;
    return { cursor, stalled };
  }

  /**
   * Writes one batch of new replicas in a single request, falling back to
   * single-record creates only when the batch itself could not land — the
   * per-message retry, twin-repair and quarantine contract is unchanged on
   * that path. Returns the message ID that stalls the tick, if any.
   */
  private async writeBatch(
    entries: BatchEntry[],
    result: TickResult,
    now: number,
  ): Promise<string | null> {
    const batch = await this.options.client.createEmails(entries.map((entry) => entry.projected));
    if (batch.written) {
      for (const entry of entries) {
        if (entry.hadFailure) await this.options.state.clearFailure(entry.messageId);
      }
      result.created += entries.length;
      result.processed += entries.length;
      return null;
    }

    this.log({
      category: batch.category ?? "unknown",
      count: entries.length,
      event: "email_batch_create_degraded",
      status: "single_record_fallback",
    });
    for (const entry of entries) {
      try {
        await this.createOne(entry.projected, entry.messageId);
        if (entry.hadFailure) await this.options.state.clearFailure(entry.messageId);
        result.created += 1;
        result.processed += 1;
      } catch (error) {
        const decision = await this.handleFailure(entry.messageId, error, now, result);
        if (decision === "stall") return entry.messageId;
      }
    }
    return null;
  }

  /**
   * Bulk join for a set of messages: their complete current associations and
   * participants, the Person→Company links, and any existing replicas. Never a
   * per-message request loop.
   */
  async loadMessages(messageIds: string[]): Promise<PageContext> {
    const messages = await this.options.client.findMessagesByIds(messageIds);
    const associations = await this.options.client.findAssociationsByMessageIds(messageIds);
    const participants = await this.options.client.findParticipantsByMessageIds(messageIds);
    const personIds = [
      ...new Set(
        participants
          .map((participant) => participant.personId)
          .filter((personId): personId is string => personId !== null),
      ),
    ];
    const people = personIds.length === 0 ? [] : await this.options.client.findPeopleByIds(personIds);
    const existing = await this.options.client.findEmailsBySourceMessageIds(messageIds);

    const joins = new Map<string, MessageJoin>();
    for (const message of messages) {
      joins.set(message.id, { associations: [], message, participants: [] });
    }
    for (const association of associations) {
      joins.get(association.messageId)?.associations.push(association);
    }
    for (const participant of participants) {
      joins.get(participant.messageId)?.participants.push(participant);
    }
    const companyByPersonId = new Map<string, string | null>(
      people.map((person) => [person.id, person.companyId]),
    );
    const existingBySourceMessageId = new Map<string, ExistingEmail[]>();
    for (const record of existing) {
      const records = existingBySourceMessageId.get(record.sourceMessageId) ?? [];
      records.push(record);
      existingBySourceMessageId.set(record.sourceMessageId, records);
    }
    return { companyByPersonId, existingBySourceMessageId, joins };
  }

  /**
   * The §6 step 5 upsert protocol: 0 live matches → create, 1 → update only
   * when a projected field differs, 2 → impossible under the unique index, so
   * it is logged opaquely and nothing is touched.
   */
  planMessage(messageId: string, context: PageContext): PlannedWrite {
    const join = context.joins.get(messageId);
    if (!join) throw new TwentyRequestError("missing_source_message", false);
    const projected = projectEmail(join, {
      bodyMaxBytes: this.options.bodyMaxBytes,
      companyByPersonId: context.companyByPersonId,
    });
    const existing = context.existingBySourceMessageId.get(messageId) ?? [];

    if (existing.length > 1) {
      this.log({
        category: "duplicate_source_message",
        event: "email_upsert_conflict",
        messageId,
        status: "untouched",
      });
      return { kind: "duplicate" };
    }

    const current = existing[0];
    if (current) {
      return differs(current, projected)
        ? { id: current.id, kind: "update", projected }
        : { kind: "unchanged" };
    }
    return { kind: "create", projected };
  }

  /** The single-record path: the nightly refresh and the batch fallback. */
  async upsertMessage(messageId: string, context: PageContext): Promise<UpsertOutcome> {
    const planned = this.planMessage(messageId, context);
    if (planned.kind === "duplicate" || planned.kind === "unchanged") return planned.kind;
    if (planned.kind === "update") {
      await this.options.client.updateEmail(planned.id, planned.projected);
      return "updated";
    }
    await this.createOne(planned.projected, messageId);
    return "created";
  }

  private async createOne(projected: ProjectedEmail, messageId: string): Promise<void> {
    try {
      await this.options.client.createEmail(projected);
    } catch (error) {
      if (!(error instanceof TwentyRequestError) || error.category !== "unique_violation") throw error;
      // Soft-deleted records count toward the unique index, so a unique
      // violation with zero live matches means a soft-deleted twin exists.
      // The connector owns destroy precisely so this repairs itself.
      const twins = await this.options.client.findDeletedEmailIdsBySourceMessageId(messageId);
      if (twins.length === 0) throw error;
      for (const twin of twins) await this.options.client.destroyEmail(twin);
      this.log({
        category: "soft_deleted_twin",
        count: twins.length,
        event: "email_upsert_repaired",
        messageId,
        status: "recreated",
      });
      await this.options.client.createEmail(projected);
    }
  }

  /**
   * Per-message failure accounting. A *connector-wide* fault — authentication,
   * permission, pagination, or messaging-schema — is rethrown instead: §10
   * requires those to stop synchronization and degrade `/readyz`, never to be
   * absorbed as one more poison message while the cursor walks on.
   */
  private async handleFailure(
    messageId: string,
    error: unknown,
    now: number,
    result: TickResult,
  ): Promise<"quarantined" | "stall"> {
    if (isFatalTwentyError(error)) throw error;
    const category = error instanceof TwentyRequestError ? error.category : "internal_error";
    const recorded = await this.options.state.recordFailure(messageId, category, now);
    if (this.isExhausted(recorded, now)) {
      await this.quarantine(messageId, recorded, now);
      result.quarantined += 1;
      return "quarantined";
    }
    this.log({
      attempt: recorded.attempts,
      category,
      event: "email_ingest_retry",
      messageId,
      status: "stalled",
    });
    return "stall";
  }

  /**
   * Bounded by attempts *and* by wall clock, whichever comes first: the cursor
   * is sequential here, so a six-day retry budget would be a six-day outage.
   */
  private isExhausted(failure: FailureState, now: number): boolean {
    return failure.attempts >= (this.options.maxAttempts ?? MAX_ATTEMPTS) ||
      now - failure.firstFailedAt >= this.options.quarantineAfterMs;
  }

  private nextAttemptAt(failure: FailureState): number {
    const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (failure.attempts - 1));
    const delay = Math.floor((this.options.random ?? Math.random)() * ceiling);
    return failure.lastFailedAt + delay;
  }

  private async quarantine(messageId: string, failure: FailureState, now: number): Promise<void> {
    await this.options.state.quarantine(messageId, failure, now);
    this.log({
      attempt: failure.attempts,
      category: failure.category,
      event: "email_ingest_quarantined",
      messageId,
      status: "quarantined",
    });
  }

  private log(fields: Record<string, unknown>): void {
    logEvent(fields, this.options.writeLog);
  }
}
