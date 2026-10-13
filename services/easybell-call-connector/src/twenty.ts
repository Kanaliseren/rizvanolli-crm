import type { CountryCode } from "libphonenumber-js";
import type { FinalizedCallEnvelope, MatchedCall } from "./calls.js";
import {
  matchCompanyByExactPhone,
  matchPersonByExactPhone,
  type CompanyPhoneRecord,
  type PersonPhoneRecord,
  type PhoneMatch,
} from "./phone.js";

const FIND_CALLS = `
query FindCallsByProviderKey($filter: CallFilterInput!, $limit: Int!) {
  calls(filter: $filter, first: $limit) {
    edges { node { id } }
  }
}`;

const FIND_PEOPLE = `
query FindPeopleForCallMatching($lastCursor: String, $limit: Int!) {
  people(first: $limit, after: $lastCursor) {
    edges {
      cursor
      node {
        id
        companyId
        phones {
          primaryPhoneNumber
          primaryPhoneCountryCode
          primaryPhoneCallingCode
          additionalPhones
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_COMPANIES = `
query FindCompaniesForCallMatching($lastCursor: String, $limit: Int!) {
  companies(first: $limit, after: $lastCursor) {
    edges {
      cursor
      node {
        id
        phone {
          primaryPhoneNumber
          primaryPhoneCountryCode
          primaryPhoneCallingCode
          additionalPhones
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const FIND_LINKED_CALLS = `
query FindLinkedCallsForNumber($filter: CallFilterInput!, $limit: Int!, $lastCursor: String) {
  calls(filter: $filter, first: $limit, after: $lastCursor, orderBy: [{ endedAt: DescNullsLast }]) {
    edges { node { id providerCallKey personId companyId } }
    pageInfo { hasNextPage endCursor }
  }
}`;
/** More linked history than this is not read; the match then fails closed to no link. */
const MAX_LINKED_HISTORY_PAGES = 5;

const CREATE_CALL = `
mutation CreateEasybellCall($input: CallCreateInput!) {
  createCall(data: $input) { id }
}`;

const UPDATE_CALL = `
mutation UpdateEasybellCall($id: UUID!, $input: CallUpdateInput!) {
  updateCall(id: $id, data: $input) { id }
}`;

export class TwentyRequestError extends Error {
  constructor(
    readonly category: string,
    readonly retryable: boolean,
  ) {
    super(category);
  }
}

export interface TwentyClientOptions {
  apiKey: string;
  baseUrl: string;
  defaultCountry: CountryCode;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}

export class TwentyClient {
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;

  constructor(private readonly options: TwentyClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  async synchronize(envelope: FinalizedCallEnvelope): Promise<"created" | "updated"> {
    const existingIds = await this.findCallIds(envelope.providerCallKey);
    if (existingIds.length > 1) throw new TwentyRequestError("duplicate_provider_key", false);
    const people = envelope.externalPhoneE164 === null ? [] : await this.loadPeople();
    const personMatch = matchPersonByExactPhone(
      envelope.externalPhoneE164,
      people,
      this.options.defaultCountry,
    );
    // A unique or ambiguous Person match is authoritative. Company matching is
    // only a fallback when no Person owns the exact normalized number.
    let match = personMatch.matchStatus === "NO_MATCH"
      ? matchCompanyByExactPhone(
        envelope.externalPhoneE164,
        await this.loadCompanies(),
        this.options.defaultCountry,
      )
      : personMatch;
    // When the phone fields decide nothing, an operator's earlier manual link of this exact
    // number on a previous Call is the next best evidence. It is only used when every linked
    // earlier Call agrees, so the connector still never guesses between contacts.
    if (match.personId === null && (match.matchStatus === "NO_MATCH" || match.matchStatus === "AMBIGUOUS")) {
      const learned = await this.matchByLinkedHistory(envelope.externalPhoneE164, envelope.providerCallKey, people);
      if (learned) match = { ...learned, companyId: learned.companyId ?? match.companyId };
    }
    const call: MatchedCall = { ...envelope, ...match };
    const existingId = existingIds[0];
    if (existingId) {
      const data = await this.graphql(UPDATE_CALL, { id: existingId, input: toCallInput(call) });
      requireMutationId(data, "updateCall");
      return "updated";
    }
    const data = await this.graphql(CREATE_CALL, {
      input: { ...toCallInput(call), name: initialCallName(call.status) },
    });
    requireMutationId(data, "createCall");
    return "created";
  }

  private async matchByLinkedHistory(
    externalPhoneE164: string | null,
    providerCallKey: string,
    people: PersonPhoneRecord[],
  ): Promise<PhoneMatch | null> {
    if (externalPhoneE164 === null) return null;
    const personIds = new Set<string>();
    const companyIds = new Set<string>();
    let lastCursor: string | null = null;
    const seenCursors = new Set<string>();
    for (let page = 0; ; page += 1) {
      if (page >= MAX_LINKED_HISTORY_PAGES) return null;
      const data = await this.graphql(FIND_LINKED_CALLS, {
        filter: {
          and: [
            { externalPhoneE164: { eq: externalPhoneE164 } },
            // Only Calls the connector itself left unlinked carry an operator's link; a link on a
            // MATCHED Call came from the phone fields and must not outlive a corrected number.
            { matchStatus: { in: ["NO_MATCH", "AMBIGUOUS"] } },
            { or: [{ personId: { is: "NOT_NULL" } }, { companyId: { is: "NOT_NULL" } }] },
          ],
        },
        lastCursor,
        limit: 60,
      });
      const connection = recordProperty(data, "calls");
      for (const edge of arrayProperty(connection, "edges")) {
        const node = recordProperty(edge, "node");
        // The Call being re-synchronized must not vouch for itself.
        if (nullableStringProperty(node, "providerCallKey") === providerCallKey) continue;
        const personId = nullableStringProperty(node, "personId");
        const companyId = nullableStringProperty(node, "companyId");
        if (personId) personIds.add(personId);
        else if (companyId) companyIds.add(companyId);
      }
      const pageInfo = recordProperty(connection, "pageInfo");
      if (!booleanProperty(pageInfo, "hasNextPage")) break;
      lastCursor = stringProperty(pageInfo, "endCursor");
      if (seenCursors.has(lastCursor)) throw new TwentyRequestError("invalid_pagination", false);
      seenCursors.add(lastCursor);
    }
    if (personIds.size === 1) {
      const personId = [...personIds][0]!;
      const person = people.find((candidate) => candidate.id === personId);
      const companyId = person?.companyId ?? null;
      // A company-only link to a different Company is disagreeing history, not corroboration.
      if ([...companyIds].some((candidate) => candidate !== companyId)) return null;
      return { companyId, matchStatus: "MATCHED", personId };
    }
    if (personIds.size === 0 && companyIds.size === 1) {
      return { companyId: [...companyIds][0]!, matchStatus: "MATCHED", personId: null };
    }
    return null;
  }

  private async findCallIds(providerCallKey: string): Promise<string[]> {
    const data = await this.graphql(FIND_CALLS, {
      filter: { providerCallKey: { eq: providerCallKey } },
      limit: 2,
    });
    const calls = recordProperty(data, "calls");
    const edges = arrayProperty(calls, "edges");
    return edges.map((edge) => stringProperty(recordProperty(edge, "node"), "id"));
  }

  private async loadPeople(): Promise<PersonPhoneRecord[]> {
    const people: PersonPhoneRecord[] = [];
    let lastCursor: string | null = null;
    const seenCursors = new Set<string>();
    do {
      const data = await this.graphql(FIND_PEOPLE, { lastCursor, limit: 60 });
      const connection = recordProperty(data, "people");
      const edges = arrayProperty(connection, "edges");
      for (const edge of edges) {
        const node = recordProperty(edge, "node");
        people.push({
          companyId: nullableStringProperty(node, "companyId"),
          id: stringProperty(node, "id"),
          phones: node.phones,
        });
      }
      const pageInfo = recordProperty(connection, "pageInfo");
      const hasNextPage = booleanProperty(pageInfo, "hasNextPage");
      if (!hasNextPage) return people;
      lastCursor = stringProperty(pageInfo, "endCursor");
      if (seenCursors.has(lastCursor)) throw new TwentyRequestError("invalid_pagination", false);
      seenCursors.add(lastCursor);
    } while (lastCursor);
    return people;
  }

  private async loadCompanies(): Promise<CompanyPhoneRecord[]> {
    const companies: CompanyPhoneRecord[] = [];
    let lastCursor: string | null = null;
    const seenCursors = new Set<string>();
    do {
      const data = await this.graphql(FIND_COMPANIES, { lastCursor, limit: 60 });
      const connection = recordProperty(data, "companies");
      const edges = arrayProperty(connection, "edges");
      for (const edge of edges) {
        const node = recordProperty(edge, "node");
        companies.push({
          id: stringProperty(node, "id"),
          phone: node.phone,
        });
      }
      const pageInfo = recordProperty(connection, "pageInfo");
      const hasNextPage = booleanProperty(pageInfo, "hasNextPage");
      if (!hasNextPage) return companies;
      lastCursor = stringProperty(pageInfo, "endCursor");
      if (seenCursors.has(lastCursor)) throw new TwentyRequestError("invalid_pagination", false);
      seenCursors.add(lastCursor);
    } while (lastCursor);
    return companies;
  }

  private async graphql(query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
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
      const permanentCodes = new Set([
        "BAD_USER_INPUT",
        "FORBIDDEN",
        "GRAPHQL_VALIDATION_FAILED",
        "UNAUTHENTICATED",
      ]);
      const permanent = payload.errors.some((error) => {
        if (!isRecord(error) || !isRecord(error.extensions)) return false;
        return typeof error.extensions.code === "string" && permanentCodes.has(error.extensions.code);
      });
      throw new TwentyRequestError("graphql_error", !permanent);
    }
    if (!isRecord(payload.data)) throw new TwentyRequestError("invalid_response", true);
    return payload.data;
  }
}

function initialCallName(status: MatchedCall["status"]): string {
  return status === "ANSWERED" ? "Gesprek" : "Niet opgenomen";
}

function toCallInput(call: MatchedCall): Record<string, unknown> {
  return {
    answeredAt: call.answeredAt,
    companyId: call.companyId,
    direction: call.direction,
    durationSeconds: call.durationSeconds,
    endedAt: call.endedAt,
    externalPhoneE164: call.externalPhoneE164,
    internalExtension: call.internalExtension,
    matchStatus: call.matchStatus,
    personId: call.personId,
    providerCallId: call.providerCallId,
    providerCallKey: call.providerCallKey,
    startedAt: call.startedAt,
    status: call.status,
  };
}

function requireMutationId(data: Record<string, unknown>, field: string): string {
  return stringProperty(recordProperty(data, field), "id");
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
