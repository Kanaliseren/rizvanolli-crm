import type {
  ExistingEmail,
  PersonCompanyRecord,
  ProjectedEmail,
  SourceAssociation,
  SourceMessage,
  SourceParticipant,
} from "./emails.js";

/**
 * Twenty caps any core-API response at 200 top-level records. Bulk joins ask
 * for exactly that and then paginate to exhaustion, because 60 messages can
 * easily carry more than 200 participants across TO/CC/BCC.
 */
const MAX_RESPONSE_RECORDS = 200;

const ASSOCIATION_NODE = "id createdAt direction messageId";
const MESSAGE_NODE = "id isDraft messageCampaignId messageThreadId receivedAt subject text";
const PARTICIPANT_NODE = "id messageId handle displayName role personId workspaceMemberId";
const EMAIL_NODE = `
  id
  name
  body
  direction
  fromHandle
  fromName
  recipients
  teamMembers
  receivedAt
  personId
  companyId
  sourceMessageId
  sourceThreadId
  sourceCursor`;

const FIND_ASSOCIATIONS_SINCE = `
query FindInboxAssociationsSince($filter: MessageChannelMessageAssociationFilterInput!, $limit: Int!, $lastCursor: String) {
  messageChannelMessageAssociations(
    filter: $filter
    orderBy: [{ createdAt: AscNullsLast }, { id: AscNullsLast }]
    first: $limit
    after: $lastCursor
  ) {
    edges { node { ${ASSOCIATION_NODE} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_ASSOCIATIONS_BY_MESSAGE = `
query FindInboxAssociationsByMessage($filter: MessageChannelMessageAssociationFilterInput!, $limit: Int!, $lastCursor: String) {
  messageChannelMessageAssociations(filter: $filter, first: $limit, after: $lastCursor) {
    edges { node { ${ASSOCIATION_NODE} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_MESSAGES = `
query FindInboxMessages($filter: MessageFilterInput!, $limit: Int!, $lastCursor: String) {
  messages(filter: $filter, first: $limit, after: $lastCursor) {
    edges { node { ${MESSAGE_NODE} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_PARTICIPANTS = `
query FindInboxParticipants($filter: MessageParticipantFilterInput!, $limit: Int!, $lastCursor: String) {
  messageParticipants(filter: $filter, first: $limit, after: $lastCursor) {
    edges { node { ${PARTICIPANT_NODE} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_PEOPLE = `
query FindInboxPeople($filter: PersonFilterInput!, $limit: Int!, $lastCursor: String) {
  people(filter: $filter, first: $limit, after: $lastCursor) {
    edges { node { id companyId } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_EMAILS = `
query FindInboxEmails($filter: InboxEmailFilterInput!, $limit: Int!, $lastCursor: String) {
  inboxEmails(filter: $filter, first: $limit, after: $lastCursor) {
    edges { node { ${EMAIL_NODE} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_EMAILS_BY_SOURCE_MESSAGE_ID = `
query FindInboxEmailBySourceMessageId($sourceMessageId: String!, $limit: Int!) {
  inboxEmails(filter: { sourceMessageId: { eq: $sourceMessageId } }, first: $limit) {
    edges { node { ${EMAIL_NODE} } }
  }
}`;

const FIND_DELETED_EMAILS_BY_SOURCE_MESSAGE_ID = `
query FindDeletedInboxEmailBySourceMessageId($sourceMessageId: String!, $limit: Int!) {
  inboxEmails(
    filter: { sourceMessageId: { eq: $sourceMessageId }, deletedAt: { is: NOT_NULL } }
    first: $limit
  ) {
    edges { node { id } }
  }
}`;

const CRAWL_MESSAGES = `
query CrawlInboxSourceMessages($limit: Int!, $lastCursor: String) {
  messages(first: $limit, after: $lastCursor, orderBy: [{ id: AscNullsLast }]) {
    edges { node { id isDraft messageCampaignId } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const CRAWL_EMAILS = `
query CrawlInboxEmails($limit: Int!, $lastCursor: String) {
  inboxEmails(first: $limit, after: $lastCursor, orderBy: [{ id: AscNullsLast }]) {
    edges { node { id sourceMessageId } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const CREATE_EMAIL = `
mutation CreateInboxEmail($input: InboxEmailCreateInput!) {
  createInboxEmail(data: $input) { id }
}`;

/**
 * The batched create of the §6 request budget: one mutation per batch of new
 * replicas instead of one per message. `createInboxEmails` is Twenty's
 * generated plural create for the custom object.
 */
const CREATE_EMAILS = `
mutation CreateInboxEmails($input: [InboxEmailCreateInput!]!) {
  createInboxEmails(data: $input) { id }
}`;

const UPDATE_EMAIL = `
mutation UpdateInboxEmail($id: UUID!, $input: InboxEmailUpdateInput!) {
  updateInboxEmail(id: $id, data: $input) { id }
}`;

const DESTROY_EMAIL = `
mutation DestroyInboxEmail($id: UUID!) {
  destroyInboxEmail(id: $id) { id }
}`;

export class TwentyRequestError extends Error {
  constructor(
    readonly category: string,
    readonly retryable: boolean,
  ) {
    super(category);
  }
}

/**
 * Categories that describe one specific message rather than the connector's
 * ability to talk to Twenty at all. They are retried per message and end in
 * quarantine; everything else non-retryable — an authentication, permission,
 * pagination, or messaging-schema fault — is connector-wide and must fail
 * closed instead of being mistaken for a poison message (§10).
 */
const MESSAGE_SCOPED_CATEGORIES = new Set(["missing_source_message", "unique_violation"]);

export function isFatalTwentyError(error: unknown): boolean {
  return error instanceof TwentyRequestError && !error.retryable &&
    !MESSAGE_SCOPED_CATEGORIES.has(error.category);
}

/** The outcome of a batched write: whether it landed, and why it did not. */
export interface BatchWriteResult {
  category: string | null;
  written: boolean;
}

/**
 * A sliding-window request budget. Twenty v2.35.0 enforces a workspace-wide
 * limit of 100 requests/minute shared across every API key, so the connector
 * self-limits to THROTTLE_RPM and simply waits rather than burning the shared
 * bucket and failing other clients.
 */
export class RequestBudgeter {
  private readonly issuedAt: number[] = [];

  constructor(
    private readonly options: {
      now?: () => number;
      requestsPerMinute: number;
      sleep?: (milliseconds: number) => Promise<void>;
    },
  ) {}

  async take(): Promise<void> {
    const now = this.options.now ?? Date.now;
    const sleep = this.options.sleep ?? pause;
    for (;;) {
      const current = now();
      while (this.issuedAt.length > 0 && current - (this.issuedAt[0] ?? 0) >= 60_000) {
        this.issuedAt.shift();
      }
      if (this.issuedAt.length < this.options.requestsPerMinute) {
        this.issuedAt.push(current);
        return;
      }
      await sleep(Math.max(1, 60_000 - (current - (this.issuedAt[0] ?? current))));
    }
  }
}

export interface AssociationPage {
  endCursor: string | null;
  hasNextPage: boolean;
  rows: SourceAssociation[];
}

export interface CrawledMessage {
  id: string;
  isDraft: boolean;
  messageCampaignId: string | null;
}

export interface CrawledEmail {
  id: string;
  sourceMessageId: string;
}

export interface TwentyClientOptions {
  apiKey: string;
  baseUrl: string;
  budgeter?: RequestBudgeter;
  fetchImpl?: typeof fetch;
  pageSize?: number;
  requestTimeoutMs?: number;
  throttleRpm?: number;
}

export class TwentyClient {
  /** Cleared for the process once a server rejects the plural create. */
  private batchCreateSupported = true;
  private readonly budgeter: RequestBudgeter;
  private readonly fetchImpl: typeof fetch;
  private readonly pageSize: number;
  private readonly requestTimeoutMs: number;
  /** Requests issued since process start; a counter, never a request log. */
  requestCount = 0;

  constructor(private readonly options: TwentyClientOptions) {
    this.budgeter = options.budgeter ??
      new RequestBudgeter({ requestsPerMinute: options.throttleRpm ?? 30 });
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pageSize = options.pageSize ?? 60;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  /**
   * One page of associations at or after the cursor timestamp, oldest first.
   * The caller applies the `doneIdsAtTs` skip: the filter is deliberately
   * `gte`, never `gt`, so a bulk import sharing one millisecond is never
   * partially skipped.
   */
  async listAssociationsSince(
    sinceTs: string,
    pageSize: number,
    lastCursor: string | null = null,
  ): Promise<AssociationPage> {
    const data = await this.graphql(FIND_ASSOCIATIONS_SINCE, {
      filter: { createdAt: { gte: sinceTs } },
      lastCursor,
      limit: pageSize,
    });
    const connection = recordProperty(data, "messageChannelMessageAssociations");
    const pageInfo = recordProperty(connection, "pageInfo");
    const hasNextPage = booleanProperty(pageInfo, "hasNextPage");
    return {
      endCursor: hasNextPage ? stringProperty(pageInfo, "endCursor") : null,
      hasNextPage,
      rows: arrayProperty(connection, "edges").map((edge) =>
        toAssociation(recordProperty(edge, "node"))),
    };
  }

  /** The complete current association set for the given messages. */
  async findAssociationsByMessageIds(messageIds: string[]): Promise<SourceAssociation[]> {
    return this.chunked(messageIds, (ids) =>
      this.paginate(
        FIND_ASSOCIATIONS_BY_MESSAGE,
        { filter: { messageId: { in: ids } } },
        "messageChannelMessageAssociations",
        toAssociation,
      ));
  }

  async findMessagesByIds(messageIds: string[]): Promise<SourceMessage[]> {
    return this.chunked(messageIds, (ids) =>
      this.paginate(FIND_MESSAGES, { filter: { id: { in: ids } } }, "messages", toMessage));
  }

  /** The complete current participant set for the given messages. */
  async findParticipantsByMessageIds(messageIds: string[]): Promise<SourceParticipant[]> {
    return this.chunked(messageIds, (ids) =>
      this.paginate(
        FIND_PARTICIPANTS,
        { filter: { messageId: { in: ids } } },
        "messageParticipants",
        toParticipant,
      ));
  }

  async findPeopleByIds(personIds: string[]): Promise<PersonCompanyRecord[]> {
    return this.chunked(personIds, (ids) =>
      this.paginate(FIND_PEOPLE, { filter: { id: { in: ids } } }, "people", (node) => ({
        companyId: nullableStringProperty(node, "companyId"),
        id: stringProperty(node, "id"),
      })));
  }

  async findEmailsBySourceMessageIds(sourceMessageIds: string[]): Promise<ExistingEmail[]> {
    return this.chunked(sourceMessageIds, (ids) =>
      this.paginate(FIND_EMAILS, { filter: { sourceMessageId: { in: ids } } }, "inboxEmails", toEmail));
  }

  /**
   * The exact-match lookup of the upsert protocol, deliberately limited to two
   * live records: the third case is impossible under the unique index and is
   * only ever logged, never repaired by guessing a winner.
   */
  async findEmailsBySourceMessageId(sourceMessageId: string): Promise<ExistingEmail[]> {
    const data = await this.graphql(FIND_EMAILS_BY_SOURCE_MESSAGE_ID, { limit: 2, sourceMessageId });
    return edgeNodes(data, "inboxEmails").map(toEmail);
  }

  /**
   * Soft-deleted records count toward the unique index in Twenty, so a unique
   * violation with zero live matches means a soft-deleted twin exists.
   */
  async findDeletedEmailIdsBySourceMessageId(sourceMessageId: string): Promise<string[]> {
    const data = await this.graphql(FIND_DELETED_EMAILS_BY_SOURCE_MESSAGE_ID, {
      limit: 2,
      sourceMessageId,
    });
    return edgeNodes(data, "inboxEmails").map((node) => stringProperty(node, "id"));
  }

  /** Every source message ID with the two flags that decide eligibility. */
  async crawlMessages(): Promise<CrawledMessage[]> {
    return this.paginate(CRAWL_MESSAGES, {}, "messages", (node) => ({
      id: stringProperty(node, "id"),
      isDraft: node.isDraft === true,
      messageCampaignId: nullableStringProperty(node, "messageCampaignId"),
    }));
  }

  async crawlEmails(): Promise<CrawledEmail[]> {
    return this.paginate(CRAWL_EMAILS, {}, "inboxEmails", (node) => ({
      id: stringProperty(node, "id"),
      sourceMessageId: stringProperty(node, "sourceMessageId"),
    }));
  }

  /** All replica records whose `receivedAt` falls inside the refresh window. */
  async listEmailsReceivedSince(receivedSince: string | null): Promise<ExistingEmail[]> {
    const filter = receivedSince === null ? {} : { receivedAt: { gte: receivedSince } };
    return this.paginate(FIND_EMAILS, { filter }, "inboxEmails", toEmail);
  }

  async createEmail(email: ProjectedEmail): Promise<string> {
    const data = await this.graphql(CREATE_EMAIL, { input: toEmailInput(email) });
    return stringProperty(recordProperty(data, "createInboxEmail"), "id");
  }

  /**
   * Batched create: one request for a whole batch of new replicas, which is
   * what keeps a full page inside the §6 request budget instead of turning it
   * into a per-message mutation loop.
   *
   * It never throws. A batch is all-or-nothing on the server, and the caller
   * cannot tell *which* record a batch error belongs to, so any failure hands
   * the batch back to the single-record path, where the existing per-message
   * retry, twin-repair and quarantine contract applies unchanged. A permanent
   * rejection — a server without the plural mutation — also disables batching
   * for the rest of the process instead of being retried every page.
   */
  async createEmails(emails: ProjectedEmail[]): Promise<BatchWriteResult> {
    if (emails.length === 0) return { category: null, written: true };
    if (!this.batchCreateSupported) return { category: "batch_unsupported", written: false };
    try {
      await this.graphql(CREATE_EMAILS, { input: emails.map(toEmailInput) });
      return { category: null, written: true };
    } catch (error) {
      const category = error instanceof TwentyRequestError ? error.category : "internal_error";
      if (
        error instanceof TwentyRequestError && !error.retryable &&
        error.category !== "unique_violation"
      ) {
        this.batchCreateSupported = false;
      }
      return { category, written: false };
    }
  }

  async updateEmail(id: string, email: ProjectedEmail): Promise<string> {
    const data = await this.graphql(UPDATE_EMAIL, { id, input: toEmailInput(email) });
    return stringProperty(recordProperty(data, "updateInboxEmail"), "id");
  }

  /** Permanent delete. §2 forbids leaving a readable soft-deleted shadow copy. */
  async destroyEmail(id: string): Promise<string> {
    const data = await this.graphql(DESTROY_EMAIL, { id });
    return stringProperty(recordProperty(data, "destroyInboxEmail"), "id");
  }

  private async chunked<T>(ids: string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const results: T[] = [];
    for (let index = 0; index < unique.length; index += this.pageSize) {
      results.push(...(await run(unique.slice(index, index + this.pageSize))));
    }
    return results;
  }

  /**
   * Cursor pagination to exhaustion. A repeated cursor is a server-side fault
   * that would otherwise loop forever, so it fails closed and non-retryably.
   */
  private async paginate<T>(
    query: string,
    variables: Record<string, unknown>,
    connectionKey: string,
    mapNode: (node: Record<string, unknown>) => T,
  ): Promise<T[]> {
    const nodes: T[] = [];
    let lastCursor: string | null = null;
    const seenCursors = new Set<string>();
    for (;;) {
      const data = await this.graphql(query, {
        ...variables,
        lastCursor,
        limit: MAX_RESPONSE_RECORDS,
      });
      const connection = recordProperty(data, connectionKey);
      for (const edge of arrayProperty(connection, "edges")) {
        nodes.push(mapNode(recordProperty(edge, "node")));
      }
      const pageInfo = recordProperty(connection, "pageInfo");
      if (!booleanProperty(pageInfo, "hasNextPage")) return nodes;
      lastCursor = stringProperty(pageInfo, "endCursor");
      if (seenCursors.has(lastCursor)) throw new TwentyRequestError("invalid_pagination", false);
      seenCursors.add(lastCursor);
    }
  }

  private async graphql(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await this.budgeter.take();
    this.requestCount += 1;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.options.baseUrl}/graphql`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch {
      throw new TwentyRequestError("network_error", true);
    }
    if (!response.ok) {
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      throw new TwentyRequestError(`http_${response.status}`, retryable);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new TwentyRequestError("invalid_response", true);
    }
    if (!isRecord(payload)) throw new TwentyRequestError("invalid_response", true);
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      throw classifyGraphqlErrors(payload.errors);
    }
    if (!isRecord(payload.data)) throw new TwentyRequestError("invalid_response", true);
    return payload.data;
  }
}

/**
 * GraphQL errors are classified by code and by a unique-violation signature.
 * The signature is inspected here and immediately discarded: neither the
 * message nor the response body ever leaves this function.
 *
 * A live v2.31.1 staging run reported a unique violation as
 * `message: "A duplicate entry was detected"` under `code: BAD_USER_INPUT`,
 * with the "already exists"
 * phrasing only in `extensions.userFriendlyMessage` — the PostgreSQL driver
 * wording never reaches the GraphQL surface. All three shapes are matched so
 * the violation classifies as message-scoped, not as a permanent fault.
 */
const UNIQUE_VIOLATION_SIGNATURE =
  /duplicate key value violates unique constraint|already exists|duplicate entry was detected/i;

function classifyGraphqlErrors(errors: unknown[]): TwentyRequestError {
  const permanentCodes = new Set([
    "BAD_USER_INPUT",
    "FORBIDDEN",
    "GRAPHQL_VALIDATION_FAILED",
    "UNAUTHENTICATED",
  ]);
  let permanent = false;
  for (const error of errors) {
    if (!isRecord(error)) continue;
    const message = typeof error.message === "string" ? error.message : "";
    const friendly =
      isRecord(error.extensions) && typeof error.extensions.userFriendlyMessage === "string"
        ? error.extensions.userFriendlyMessage
        : "";
    if (UNIQUE_VIOLATION_SIGNATURE.test(message) || UNIQUE_VIOLATION_SIGNATURE.test(friendly)) {
      return new TwentyRequestError("unique_violation", false);
    }
    if (isRecord(error.extensions)) {
      const code = error.extensions.code;
      if (code === "CONFLICT") return new TwentyRequestError("unique_violation", false);
      if (typeof code === "string" && permanentCodes.has(code)) permanent = true;
    }
  }
  return new TwentyRequestError("graphql_error", !permanent);
}

function toEmailInput(email: ProjectedEmail): Record<string, unknown> {
  return {
    body: email.body,
    companyId: email.companyId,
    direction: email.direction,
    fromHandle: email.fromHandle,
    fromName: email.fromName,
    name: email.name,
    personId: email.personId,
    receivedAt: email.receivedAt,
    recipients: email.recipients,
    sourceCursor: email.sourceCursor,
    sourceMessageId: email.sourceMessageId,
    sourceThreadId: email.sourceThreadId,
    teamMembers: email.teamMembers,
  };
}

function toAssociation(node: Record<string, unknown>): SourceAssociation {
  return {
    createdAt: stringProperty(node, "createdAt"),
    direction: stringProperty(node, "direction"),
    id: stringProperty(node, "id"),
    messageId: stringProperty(node, "messageId"),
  };
}

function toMessage(node: Record<string, unknown>): SourceMessage {
  return {
    id: stringProperty(node, "id"),
    isDraft: node.isDraft === true,
    messageCampaignId: nullableStringProperty(node, "messageCampaignId"),
    messageThreadId: nullableStringProperty(node, "messageThreadId"),
    receivedAt: nullableStringProperty(node, "receivedAt"),
    subject: nullableStringProperty(node, "subject"),
    text: nullableStringProperty(node, "text"),
  };
}

function toParticipant(node: Record<string, unknown>): SourceParticipant {
  return {
    displayName: nullableStringProperty(node, "displayName"),
    handle: nullableStringProperty(node, "handle"),
    id: stringProperty(node, "id"),
    messageId: stringProperty(node, "messageId"),
    personId: nullableStringProperty(node, "personId"),
    role: stringProperty(node, "role"),
    workspaceMemberId: nullableStringProperty(node, "workspaceMemberId"),
  };
}

function toEmail(node: Record<string, unknown>): ExistingEmail {
  return {
    body: textProperty(node, "body"),
    companyId: nullableStringProperty(node, "companyId"),
    direction: node.direction === "OUTGOING" ? "OUTGOING" : "INCOMING",
    fromHandle: textProperty(node, "fromHandle"),
    fromName: textProperty(node, "fromName"),
    id: stringProperty(node, "id"),
    name: textProperty(node, "name"),
    personId: nullableStringProperty(node, "personId"),
    receivedAt: nullableStringProperty(node, "receivedAt"),
    recipients: textProperty(node, "recipients"),
    sourceCursor: nullableStringProperty(node, "sourceCursor"),
    sourceMessageId: stringProperty(node, "sourceMessageId"),
    sourceThreadId: nullableStringProperty(node, "sourceThreadId"),
    teamMembers: textProperty(node, "teamMembers"),
  };
}

function edgeNodes(data: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const connection = recordProperty(data, key);
  return arrayProperty(connection, "edges").map((edge) => recordProperty(edge, "node"));
}

function recordProperty(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const property = value[key];
  if (!isRecord(property)) throw new TwentyRequestError("invalid_response", true);
  return property;
}

function arrayProperty(value: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const property = value[key];
  if (!Array.isArray(property) || !property.every(isRecord)) {
    throw new TwentyRequestError("invalid_response", true);
  }
  return property;
}

function stringProperty(value: Record<string, unknown>, key: string): string {
  const property = value[key];
  if (typeof property !== "string" || property.length === 0) {
    throw new TwentyRequestError("invalid_response", true);
  }
  return property;
}

/** A TEXT field in Twenty is never null but is very often the empty string. */
function textProperty(value: Record<string, unknown>, key: string): string {
  const property = value[key];
  if (property === null || property === undefined) return "";
  if (typeof property !== "string") throw new TwentyRequestError("invalid_response", true);
  return property;
}

function nullableStringProperty(value: Record<string, unknown>, key: string): string | null {
  const property = value[key];
  if (property === null || property === undefined || property === "") return null;
  if (typeof property !== "string") throw new TwentyRequestError("invalid_response", true);
  return property;
}

function booleanProperty(value: Record<string, unknown>, key: string): boolean {
  const property = value[key];
  if (typeof property !== "boolean") throw new TwentyRequestError("invalid_response", true);
  return property;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
