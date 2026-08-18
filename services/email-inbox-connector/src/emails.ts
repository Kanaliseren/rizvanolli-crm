/**
 * Shared domain types for the workspace email inbox connector.
 *
 * Everything in this module is a plain data contract between the Twenty core
 * API client, the projection in `sync.ts`, and the refresh/reconcile passes.
 * None of these values are ever written to Redis: Redis holds cursor state,
 * retry counters, quarantine metadata, and sweep markers only.
 */

export type EmailDirection = "INCOMING" | "OUTGOING";

/** A `messageChannelMessageAssociation` row as read from the core API. */
export interface SourceAssociation {
  createdAt: string;
  direction: string;
  id: string;
  messageId: string;
}

/** A `messageParticipant` row as read from the core API. */
export interface SourceParticipant {
  displayName: string | null;
  handle: string | null;
  id: string;
  messageId: string;
  personId: string | null;
  role: string;
  workspaceMemberId: string | null;
}

/** A `message` row as read from the core API. */
export interface SourceMessage {
  id: string;
  isDraft: boolean;
  messageCampaignId: string | null;
  messageThreadId: string | null;
  receivedAt: string | null;
  subject: string | null;
  text: string | null;
}

/** A Person row used to resolve the counterparty Company. */
export interface PersonCompanyRecord {
  companyId: string | null;
  id: string;
}

/**
 * The complete current source state for one message. The projection always
 * consumes the message's complete current association and participant sets,
 * never just the rows observed on the page that triggered the tick.
 */
export interface MessageJoin {
  associations: SourceAssociation[];
  message: SourceMessage;
  participants: SourceParticipant[];
}

/** The projected `inboxEmail` record body — every field is derived. */
export interface ProjectedEmail {
  body: string;
  companyId: string | null;
  direction: EmailDirection;
  fromHandle: string;
  fromName: string;
  name: string;
  personId: string | null;
  receivedAt: string | null;
  recipients: string;
  sourceCursor: string | null;
  sourceMessageId: string;
  sourceThreadId: string | null;
  teamMembers: string;
}

/** An existing `inboxEmail` record as read back for the upsert comparison. */
export interface ExistingEmail extends ProjectedEmail {
  id: string;
}

/**
 * The Redis sync cursor: the newest fully processed association `createdAt`
 * plus the association IDs already processed at exactly that timestamp.
 */
export interface SyncCursor {
  doneIdsAtTs: string[];
  ts: string;
}

export const EPOCH_TS = "1970-01-01T00:00:00.000Z";

export const NO_SUBJECT = "(no subject)";

export const TRUNCATION_MARKER = "\n… [truncated]";
