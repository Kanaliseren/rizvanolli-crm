import { OUTREACH_STATUS } from "./planner.js";

const DEFAULT_FIELDS = Object.freeze({
  eligible: "outreachEligible",
  priority: "outreachPriority",
  status: "outreachStatus",
  batchDate: "outreachBatchDate",
  round: "outreachRound",
  legalBasis: "outreachLegalBasis",
  permissionEvidence: "outreachPermissionEvidence",
  optedOut: "outreachOptedOut",
});

export class TwentyApiError extends Error {
  constructor(code, retryable = false) {
    super(code);
    this.name = "TwentyApiError";
    this.code = code;
    this.retryable = retryable;
  }
}

export class TwentyOutreachClient {
  constructor(options) {
    this.baseUrl = requireHttpsUrl(options?.baseUrl);
    this.apiKey = requireString(options?.apiKey, "missing_api_key");
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.timeoutMs = options?.timeoutMs ?? 15_000;
    this.fields = validateFields({ ...DEFAULT_FIELDS, ...(options?.fields ?? {}) });
  }

  async loadPeople() {
    await this.assertRequiredPersonFieldsExist();
    const query = buildPeopleQuery(this.fields);
    const people = [];
    let after = null;
    const seenCursors = new Set();

    do {
      const data = await this.graphql(query, { after, first: 60 });
      const connection = requireRecord(data.people, "invalid_people_response");
      const edges = requireArray(connection.edges, "invalid_people_response");
      for (const edge of edges) {
        const node = requireRecord(
          requireRecord(edge, "invalid_people_response").node,
          "invalid_people_response",
        );
        people.push(mapPerson(node, this.fields));
      }

      const pageInfo = requireRecord(connection.pageInfo, "invalid_people_response");
      if (pageInfo.hasNextPage !== true) return people;
      after = requireString(pageInfo.endCursor, "invalid_pagination");
      if (seenCursors.has(after)) throw new TwentyApiError("invalid_pagination");
      seenCursors.add(after);
    } while (after);

    return people;
  }

  async assertRequiredPersonFieldsExist() {
    const data = await this.graphql(buildPersonSchemaQuery(), {});
    const personType = requireRecord(data.__type, "person_schema_unavailable");
    const schemaFields = requireArray(personType.fields, "person_schema_unavailable");
    const fieldNames = new Set(
      schemaFields.map((field) =>
        requireString(
          requireRecord(field, "person_schema_unavailable").name,
          "person_schema_unavailable",
        ),
      ),
    );
    const missingFields = Object.values(this.fields).filter(
      (fieldName) => !fieldNames.has(fieldName),
    );
    if (missingFields.length > 0) {
      throw new TwentyApiError("missing_outreach_fields");
    }
  }

  async markReady(person, date) {
    const mutation = buildUpdateMutation(this.fields);
    const data = await this.graphql(mutation, {
      id: person.id,
      input: {
        [this.fields.status]: OUTREACH_STATUS.READY,
        [this.fields.batchDate]: date,
        [this.fields.round]: person.round,
      },
    });
    const updated = requireRecord(data.updatePerson, "invalid_update_response");
    if (
      updated.id !== person.id ||
      updated[this.fields.status] !== OUTREACH_STATUS.READY ||
      updated[this.fields.batchDate] !== date ||
      updated[this.fields.round] !== person.round
    ) {
      throw new TwentyApiError("update_verification_failed");
    }
    return updated.id;
  }

  async graphql(query, variables) {
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/graphql`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new TwentyApiError("network_error", true);
    }
    if (!response.ok) {
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      throw new TwentyApiError(`http_${response.status}`, retryable);
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new TwentyApiError("invalid_json_response", true);
    }
    if (!payload || typeof payload !== "object") {
      throw new TwentyApiError("invalid_graphql_response", true);
    }
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      throw new TwentyApiError("graphql_error");
    }
    return requireRecord(payload.data, "invalid_graphql_response");
  }
}

function buildPersonSchemaQuery() {
  return `
query OutreachPersonSchema {
  __type(name: "Person") {
    fields { name }
  }
}`;
}

function buildPeopleQuery(fields) {
  return `
query OutreachPlannerPeople($after: String, $first: Int!) {
  people(first: $first, after: $after) {
    edges {
      node {
        id
        name { firstName lastName }
        emails { primaryEmail }
        companyId
        company { id name }
        createdAt
        ${fields.eligible}
        ${fields.priority}
        ${fields.status}
        ${fields.batchDate}
        ${fields.round}
        ${fields.legalBasis}
        ${fields.permissionEvidence}
        ${fields.optedOut}
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
}

function buildUpdateMutation(fields) {
  return `
mutation QueueOutreachPerson($id: UUID!, $input: PersonUpdateInput!) {
  updatePerson(id: $id, data: $input) {
    id
    ${fields.status}
    ${fields.batchDate}
    ${fields.round}
  }
}`;
}

function mapPerson(node, fields) {
  const name = node.name && typeof node.name === "object" ? node.name : {};
  const emails = node.emails && typeof node.emails === "object" ? node.emails : {};
  const company = node.company && typeof node.company === "object" ? node.company : {};
  return {
    id: node.id,
    firstName: name.firstName,
    lastName: name.lastName,
    email: emails.primaryEmail,
    companyId: node.companyId ?? company.id,
    companyName: company.name,
    createdAt: node.createdAt,
    eligible: node[fields.eligible],
    priority: node[fields.priority],
    status: node[fields.status],
    batchDate: node[fields.batchDate],
    round: node[fields.round],
    legalBasis: node[fields.legalBasis],
    permissionEvidence: node[fields.permissionEvidence],
    optedOut: node[fields.optedOut],
  };
}

function validateFields(fields) {
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== "string" || !/^[_A-Za-z][_0-9A-Za-z]*$/.test(value)) {
      throw new TwentyApiError(`invalid_field_name_${key}`);
    }
  }
  if (new Set(Object.values(fields)).size !== Object.keys(fields).length) {
    throw new TwentyApiError("duplicate_field_name");
  }
  return fields;
}

function requireHttpsUrl(value) {
  const stringValue = requireString(value, "missing_base_url").replace(/\/+$/, "");
  let url;
  try {
    url = new URL(stringValue);
  } catch {
    throw new TwentyApiError("invalid_base_url");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/") {
    throw new TwentyApiError("invalid_base_url");
  }
  return url.origin;
}

function requireString(value, code) {
  if (typeof value !== "string" || value.length === 0) throw new TwentyApiError(code);
  return value;
}

function requireRecord(value, code) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TwentyApiError(code);
  }
  return value;
}

function requireArray(value, code) {
  if (!Array.isArray(value)) throw new TwentyApiError(code);
  return value;
}
