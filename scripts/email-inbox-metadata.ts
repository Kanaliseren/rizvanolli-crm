/**
 * Workspace Email Inbox — manual-metadata fallback provisioner.
 *
 * PURPOSE
 * -------
 * This is the fallback provisioning path described in the implementation plan
 * §5 ("Fallback path: manual metadata"). The primary path is the twenty-sdk app
 * in `apps/twenty-email-inbox/`. If installing that app fails on the
 * production-pinned Twenty release, this script produces the SAME end state through
 * Twenty's metadata GraphQL API:
 *
 *   - the `inboxEmail` / `inboxEmails` custom object, labelled "Email"/"Emails";
 *   - every §4 field, with the auto-created `name` base field relabelled
 *     "Subject";
 *   - both sides of the Person and Company relations (`person`/`company` on
 *     Email, inverse `inboxEmails` on Person and Company — deliberately NOT
 *     `emails`, which collides with Person's standard field);
 *   - a UNIQUE index over `sourceMessageId`;
 *   - the "Inbox" TABLE view with the §5 columns and a `receivedAt` DESC sort;
 *   - the "Inbox" sidebar navigation entry pointing at that view.
 *
 * It deliberately creates NO role: per §8, the metadata-script fallback creates
 * no application default role, and the per-role Email object overrides are
 * applied separately in §9 Phase 2.4.
 *
 * Every fixed UUID below is copied verbatim from
 * `apps/twenty-email-inbox/src/constants/universal-identifiers.ts` so that the
 * two provisioning paths are equivalent and interchangeable. If you change one,
 * change the other.
 *
 * USAGE
 * -----
 *   cd scripts && npm ci        # installs the pinned tsx/TypeScript toolchain
 *   TWENTY_BASE_URL="https://crm.rizvanolli.com" \
 *   TWENTY_API_KEY="<dedicated key with metadata permissions>" \
 *     npm run email-inbox-metadata -- [--dry-run]
 *
 * Run it through `scripts/package.json`, never through a bare `npx tsx`: the
 * package pins the toolchain this script is verified against, and a bare `npx`
 * would silently fetch whatever version is current.
 *
 *   --dry-run   Read the workspace and print the plan; make no mutation.
 *
 * The script is IDEMPOTENT: every entity is looked up (by name, by pinned id,
 * or by target field) before it is created, and re-running it on an already
 * provisioned workspace performs no writes. Run it against staging first
 * (§9 Phase 1); it is safe to re-run after a partial failure.
 *
 * KNOWN v2.31 METADATA-API LIMITATIONS (all handled, none silent)
 * --------------------------------------------------------------
 *  1. `CreateObjectInput` / `UpdateObjectPayload` expose no `universalIdentifier`,
 *     so the OBJECT's universal identifier is server-generated on this path and
 *     cannot be pinned to the committed UUID. Fields, views, view fields, view
 *     sorts and the navigation item are all pinned (fields via
 *     `updateOneField.universalIdentifier`, the rest via their create input's
 *     `id`). The object is matched by `nameSingular` instead, which is unique
 *     per workspace, so idempotency is unaffected.
 *  2. `CreateIndexInput` accepts only `objectMetadataId`, `fields` and
 *     `indexType` — there is no `isUnique`. The unique index is therefore
 *     created the only way the API allows: by creating `sourceMessageId` with
 *     `isUnique: true`, which makes Twenty provision the unique index for it.
 *     The script then verifies a unique index over that column actually exists
 *     and fails loudly if it does not. (The app path uses the SDK's
 *     `defineIndex({ isUnique: true })` primitive, which has no such gap.)
 *  3. Relation fields are created with `relationCreationPayload`, which creates
 *     both sides at once and derives the inverse field's NAME from
 *     `targetFieldLabel`. The script explicitly verifies the derived inverse
 *     name and renames it to `inboxEmails` if the derivation differs, so the
 *     `emails` collision on Person can never happen silently.
 */

/* -------------------------------------------------------------------------- */
/* Fixed identifiers — keep in sync with the app's universal-identifiers.ts    */
/* -------------------------------------------------------------------------- */

const INBOX_EMAIL_FIELD_UID = {
  name: '5561b72a-c2e8-412f-8483-d3316e5402a7',
  body: '8713b82d-afde-49b8-9109-696107838048',
  direction: '4489644a-8989-43e2-91ff-cacf36ff6e1b',
  fromHandle: 'c64692ca-37df-4e64-9a63-3db540fcb477',
  fromName: '83b7eaf6-bd33-4b0d-b818-e26c954921bc',
  recipients: '87c392d3-5125-4fae-ab22-c0e46f7c834f',
  teamMembers: 'ebdb7438-7444-4d57-9660-6bba4669db71',
  receivedAt: '2390541e-ce2f-466c-a261-bbe9bc8c7ea7',
  sourceMessageId: '998f1a6a-d463-4d02-bb93-c1281afabc6f',
  sourceThreadId: '36c4c11d-043b-4413-82dd-13ea3da4dcb0',
  sourceCursor: 'fd8c4913-6f66-4fdf-a33e-f0b76b2f7fdc',
  person: 'a925d29c-93cd-4c15-bd3d-d089b0c45881',
  company: '23b13432-bcb5-4c6f-871c-8d4ffb297c33',
} as const;

const DIRECTION_OPTION_ID = {
  INCOMING: '3b5e9588-c723-438a-8b61-1b3b0b68aa4c',
  OUTGOING: '777c6b04-7538-4ddb-a0ec-372c64ada45e',
} as const;

const PERSON_INBOX_EMAILS_FIELD_UID = '8cdb6947-ea44-4f5f-a90a-ecbf5bc29232';
const COMPANY_INBOX_EMAILS_FIELD_UID = 'd1a7f448-6293-45be-beb8-ec4ea7e6db83';

const INBOX_VIEW_ID = 'd2536c0b-48e2-4522-8a90-4cf74ab3bf8e';
const INBOX_VIEW_FIELD_ID = {
  name: '83035310-6bc0-4f5c-a572-36ce8b53b4fd',
  direction: '98ece972-73d7-43ef-adc3-d360a4e71ea4',
  fromHandle: '8036ed08-d4d0-4db9-a4d8-94b5965ebb63',
  person: '9e2a8b01-6bf2-41c3-85c4-7f944c0444c3',
  company: '03d95f3e-c813-41f1-8efd-802e9bf6e6a4',
  recipients: 'c5bbee89-21f8-4936-b226-7badbdacceb4',
  teamMembers: '09a23232-ece6-4172-958a-d8b8b9e4da66',
  receivedAt: '311b613d-58cd-4a1c-9638-61b4284c5487',
} as const;
const INBOX_VIEW_RECEIVED_AT_SORT_ID = 'fd021b5b-6607-44b9-81d4-8b3ebaa37f18';
const INBOX_NAVIGATION_MENU_ITEM_ID = '96fb3d49-2237-438c-bf7c-27e7f6c250cc';

/* -------------------------------------------------------------------------- */
/* Desired schema (plan §4)                                                    */
/* -------------------------------------------------------------------------- */

const OBJECT_SPEC = {
  nameSingular: 'inboxEmail',
  namePlural: 'inboxEmails',
  labelSingular: 'Email',
  labelPlural: 'Emails',
  icon: 'IconMail',
  description:
    'Workspace-wide replica of synced mail. Read-only; maintained by the email-inbox-connector service.',
} as const;

type SelectOption = {
  id: string;
  label: string;
  value: string;
  color: string;
  position: number;
};

type ScalarFieldSpec = {
  /** Key into INBOX_EMAIL_FIELD_UID / INBOX_VIEW_FIELD_ID. */
  key: keyof typeof INBOX_EMAIL_FIELD_UID;
  name: string;
  label: string;
  type: 'TEXT' | 'DATE_TIME' | 'SELECT';
  icon: string;
  description: string;
  isUnique: boolean;
  options: SelectOption[] | null;
};

const SCALAR_FIELDS: ScalarFieldSpec[] = [
  {
    key: 'body',
    name: 'body',
    label: 'Body',
    type: 'TEXT',
    icon: 'IconFileText',
    description:
      'Plain-text body from message.text. Truncated at 100 KB with a marker if longer. Excluded from the Inbox list view; visible only on the record page.',
    isUnique: false,
    options: null,
  },
  {
    key: 'direction',
    name: 'direction',
    label: 'Direction',
    type: 'SELECT',
    icon: 'IconDirections',
    description:
      "Recomputed at write time from the message's complete current association set: OUTGOING if any current association is OUTGOING, else INCOMING. There is no never-downgrade rule.",
    isUnique: false,
    options: [
      {
        id: DIRECTION_OPTION_ID.INCOMING,
        label: 'Incoming',
        value: 'INCOMING',
        color: 'blue',
        position: 0,
      },
      {
        id: DIRECTION_OPTION_ID.OUTGOING,
        label: 'Outgoing',
        value: 'OUTGOING',
        color: 'green',
        position: 1,
      },
    ],
  },
  {
    key: 'fromHandle',
    name: 'fromHandle',
    label: 'From handle',
    type: 'TEXT',
    icon: 'IconAt',
    description: 'Address of the FROM participant.',
    isUnique: false,
    options: null,
  },
  {
    key: 'fromName',
    name: 'fromName',
    label: 'From name',
    type: 'TEXT',
    icon: 'IconUser',
    description: 'Display name of the FROM participant. May be empty.',
    isUnique: false,
    options: null,
  },
  {
    key: 'recipients',
    name: 'recipients',
    label: 'Recipients',
    type: 'TEXT',
    icon: 'IconUsers',
    description:
      'Comma-joined TO handles; CC appended as "cc: …" when present.',
    isUnique: false,
    options: null,
  },
  {
    key: 'teamMembers',
    name: 'teamMembers',
    label: 'Team members',
    type: 'TEXT',
    icon: 'IconUsersGroup',
    description:
      'Handles of participants whose workspaceMemberId is set (comma-joined, deduplicated). Approximates, but does not prove, channel ownership. A convenience filter only; Inbox completeness never depends on it.',
    isUnique: false,
    options: null,
  },
  {
    key: 'receivedAt',
    name: 'receivedAt',
    label: 'Received at',
    type: 'DATE_TIME',
    icon: 'IconCalendarTime',
    description: 'message.receivedAt. Default sort key, descending.',
    isUnique: false,
    options: null,
  },
  {
    key: 'sourceMessageId',
    name: 'sourceMessageId',
    label: 'Source message ID',
    type: 'TEXT',
    icon: 'IconFingerprint',
    // isUnique is how a unique index is obtained on this path — see limitation 2.
    description:
      'UUID of the source message. Uniqueness enforced by a dedicated unique index. Soft-deleted records count toward uniqueness in Twenty.',
    isUnique: true,
    options: null,
  },
  {
    key: 'sourceThreadId',
    name: 'sourceThreadId',
    label: 'Source thread ID',
    type: 'TEXT',
    icon: 'IconMessages',
    description:
      'UUID of the source messageThread; enables grouping and filtering by thread.',
    isUnique: false,
    options: null,
  },
  {
    key: 'sourceCursor',
    name: 'sourceCursor',
    label: 'Source cursor',
    type: 'DATE_TIME',
    icon: 'IconClockBolt',
    description:
      'Max association createdAt seen for this message. Diagnostic only; the authoritative sync cursor lives in Redis.',
    isUnique: false,
    options: null,
  },
];

type RelationFieldSpec = {
  key: 'person' | 'company';
  name: string;
  label: string;
  icon: string;
  description: string;
  targetObjectNameSingular: string;
  inverseName: string;
  inverseLabel: string;
  inverseIcon: string;
  inverseUniversalIdentifier: string;
};

const RELATION_FIELDS: RelationFieldSpec[] = [
  {
    key: 'person',
    name: 'person',
    label: 'Person',
    icon: 'IconUser',
    description:
      "External counterparty: the FROM participant's personId for incoming mail, the first TO participant's for outgoing. Null if unmatched.",
    targetObjectNameSingular: 'person',
    inverseName: 'inboxEmails',
    inverseLabel: 'Inbox Emails',
    inverseIcon: 'IconMail',
    inverseUniversalIdentifier: PERSON_INBOX_EMAILS_FIELD_UID,
  },
  {
    key: 'company',
    name: 'company',
    label: 'Company',
    icon: 'IconBuildingSkyscraper',
    description:
      'person.companyId when the linked Person has a Company. Null otherwise.',
    targetObjectNameSingular: 'company',
    inverseName: 'inboxEmails',
    inverseLabel: 'Inbox Emails',
    inverseIcon: 'IconMail',
    inverseUniversalIdentifier: COMPANY_INBOX_EMAILS_FIELD_UID,
  },
];

/** §5: the Inbox columns, in order. `body` is deliberately absent. */
const VIEW_COLUMNS: (keyof typeof INBOX_VIEW_FIELD_ID)[] = [
  'name',
  'direction',
  'fromHandle',
  'person',
  'company',
  'recipients',
  'teamMembers',
  'receivedAt',
];

/* -------------------------------------------------------------------------- */
/* Minimal shapes of the metadata API responses we consume                     */
/* -------------------------------------------------------------------------- */

type MetadataObject = {
  id: string;
  universalIdentifier: string;
  nameSingular: string;
  namePlural: string;
  labelSingular: string;
  labelPlural: string;
  icon: string | null;
  description: string | null;
  isSearchable: boolean;
  labelIdentifierFieldMetadataId: string | null;
};

type MetadataField = {
  id: string;
  universalIdentifier: string;
  name: string;
  label: string;
  type: string;
  isNullable: boolean | null;
  isUnique: boolean | null;
  isLabelSyncedWithName: boolean | null;
  objectMetadataId: string;
};

type MetadataIndexField = { id: string; fieldMetadataId: string };
type MetadataIndex = {
  id: string;
  name: string;
  isUnique: boolean;
  indexType: string;
  indexFieldMetadataList: MetadataIndexField[];
};

type MetadataView = {
  id: string;
  name: string;
  objectMetadataId: string;
  type: string;
  icon: string | null;
  position: number;
};

type MetadataViewField = {
  id: string;
  fieldMetadataId: string;
  isVisible: boolean;
  position: number;
  viewId: string;
};

type MetadataViewSort = {
  id: string;
  fieldMetadataId: string;
  direction: string;
  viewId: string;
};

type MetadataNavigationMenuItem = {
  id: string;
  type: string;
  name: string | null;
  icon: string | null;
  viewId: string | null;
  position: number;
};

/* -------------------------------------------------------------------------- */
/* GraphQL plumbing                                                            */
/* -------------------------------------------------------------------------- */

const requireEnv = (key: string): string => {
  const value = process.env[key];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable ${key}`);
  }
  return value.trim();
};

const BASE_URL = requireEnv('TWENTY_BASE_URL').replace(/\/+$/, '');
const API_KEY = requireEnv('TWENTY_API_KEY');
const METADATA_ENDPOINT = `${BASE_URL}/metadata`;
const DRY_RUN = process.argv.includes('--dry-run');
const REQUEST_TIMEOUT_MS = 30_000;

const actions: string[] = [];
const warnings: string[] = [];

const record = (message: string): void => {
  actions.push(message);
  console.log(`${DRY_RUN ? '[dry-run] would ' : '[applied] '}${message}`);
};

const warn = (message: string): void => {
  warnings.push(message);
  console.warn(`[warning] ${message}`);
};

const note = (message: string): void => {
  console.log(`[ok] ${message}`);
};

class MetadataApiError extends Error {}

async function metadataRequest<T>(
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(METADATA_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ operationName, query, variables }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new MetadataApiError(
        `${operationName}: HTTP ${response.status} ${response.statusText}`,
      );
    }

    const payload = (await response.json()) as {
      data?: T;
      errors?: { message: string }[];
    };

    if (payload.errors !== undefined && payload.errors.length > 0) {
      const detail = payload.errors.map((error) => error.message).join('; ');
      throw new MetadataApiError(`${operationName}: ${detail}`);
    }

    if (payload.data === undefined) {
      throw new MetadataApiError(`${operationName}: empty response`);
    }

    return payload.data;
  } finally {
    clearTimeout(timer);
  }
}

/** A mutation that is skipped (and reported) when --dry-run is set. */
async function mutate<T>(
  description: string,
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T | null> {
  record(description);
  if (DRY_RUN) {
    return null;
  }
  return await metadataRequest<T>(operationName, query, variables);
}

/* -------------------------------------------------------------------------- */
/* Queries                                                                     */
/* -------------------------------------------------------------------------- */

const OBJECT_FIELDS_FRAGMENT = `
  id
  universalIdentifier
  nameSingular
  namePlural
  labelSingular
  labelPlural
  icon
  description
  isSearchable
  labelIdentifierFieldMetadataId
`;

const FIELD_FIELDS_FRAGMENT = `
  id
  universalIdentifier
  name
  label
  type
  isNullable
  isUnique
  isLabelSyncedWithName
  objectMetadataId
`;

async function fetchAllObjects(): Promise<MetadataObject[]> {
  const query = `
    query EmailInboxFindObjects($paging: CursorPaging!, $filter: ObjectFilter!) {
      objects(paging: $paging, filter: $filter) {
        edges { node { ${OBJECT_FIELDS_FRAGMENT} } }
        pageInfo { hasNextPage endCursor }
      }
    }`;

  const collected: MetadataObject[] = [];
  let after: string | null = null;

  for (;;) {
    const paging: Record<string, unknown> =
      after === null ? { first: 100 } : { first: 100, after };

    const data = await metadataRequest<{
      objects: {
        edges: { node: MetadataObject }[];
        pageInfo: { hasNextPage: boolean | null; endCursor: string | null };
      };
    }>('EmailInboxFindObjects', query, { paging, filter: {} });

    for (const edge of data.objects.edges) {
      collected.push(edge.node);
    }

    const { hasNextPage, endCursor } = data.objects.pageInfo;
    if (hasNextPage !== true || endCursor === null) {
      return collected;
    }
    after = endCursor;
  }
}

async function fetchFields(objectMetadataId: string): Promise<MetadataField[]> {
  const query = `
    query EmailInboxFindFields($paging: CursorPaging!, $filter: FieldFilter!) {
      fields(paging: $paging, filter: $filter) {
        edges { node { ${FIELD_FIELDS_FRAGMENT} } }
        pageInfo { hasNextPage endCursor }
      }
    }`;

  const collected: MetadataField[] = [];
  let after: string | null = null;

  for (;;) {
    const paging: Record<string, unknown> =
      after === null ? { first: 200 } : { first: 200, after };

    const data = await metadataRequest<{
      fields: {
        edges: { node: MetadataField }[];
        pageInfo: { hasNextPage: boolean | null; endCursor: string | null };
      };
    }>('EmailInboxFindFields', query, {
      paging,
      filter: { objectMetadataId: { eq: objectMetadataId } },
    });

    for (const edge of data.fields.edges) {
      collected.push(edge.node);
    }

    const { hasNextPage, endCursor } = data.fields.pageInfo;
    if (hasNextPage !== true || endCursor === null) {
      return collected;
    }
    after = endCursor;
  }
}

async function fetchIndexes(objectMetadataId: string): Promise<MetadataIndex[]> {
  const query = `
    query EmailInboxFindIndexes($id: UUID!) {
      object(id: $id) {
        id
        indexMetadataList {
          id
          name
          isUnique
          indexType
          indexFieldMetadataList { id fieldMetadataId }
        }
      }
    }`;

  const data = await metadataRequest<{
    object: { id: string; indexMetadataList: MetadataIndex[] };
  }>('EmailInboxFindIndexes', query, { id: objectMetadataId });

  return data.object.indexMetadataList;
}

async function fetchViews(objectMetadataId: string): Promise<MetadataView[]> {
  const query = `
    query EmailInboxFindViews($objectMetadataId: String!) {
      getViews(objectMetadataId: $objectMetadataId) {
        id
        name
        objectMetadataId
        type
        icon
        position
      }
    }`;

  const data = await metadataRequest<{ getViews: MetadataView[] }>(
    'EmailInboxFindViews',
    query,
    { objectMetadataId },
  );

  return data.getViews;
}

async function fetchViewFields(viewId: string): Promise<MetadataViewField[]> {
  const query = `
    query EmailInboxFindViewFields($viewId: String!) {
      getViewFields(viewId: $viewId) {
        id
        fieldMetadataId
        isVisible
        position
        viewId
      }
    }`;

  const data = await metadataRequest<{ getViewFields: MetadataViewField[] }>(
    'EmailInboxFindViewFields',
    query,
    { viewId },
  );

  return data.getViewFields;
}

async function fetchViewSorts(viewId: string): Promise<MetadataViewSort[]> {
  const query = `
    query EmailInboxFindViewSorts($viewId: String!) {
      getViewSorts(viewId: $viewId) {
        id
        fieldMetadataId
        direction
        viewId
      }
    }`;

  const data = await metadataRequest<{ getViewSorts: MetadataViewSort[] }>(
    'EmailInboxFindViewSorts',
    query,
    { viewId },
  );

  return data.getViewSorts;
}

async function fetchNavigationMenuItems(): Promise<MetadataNavigationMenuItem[]> {
  const query = `
    query EmailInboxFindNavigationMenuItems {
      navigationMenuItems {
        id
        type
        name
        icon
        viewId
        position
      }
    }`;

  const data = await metadataRequest<{
    navigationMenuItems: MetadataNavigationMenuItem[];
  }>('EmailInboxFindNavigationMenuItems', query, {});

  return data.navigationMenuItems;
}

/* -------------------------------------------------------------------------- */
/* Provisioning steps                                                          */
/* -------------------------------------------------------------------------- */

const CREATE_OBJECT = `
  mutation EmailInboxCreateObject($input: CreateOneObjectInput!) {
    createOneObject(input: $input) { ${OBJECT_FIELDS_FRAGMENT} }
  }`;

const UPDATE_OBJECT = `
  mutation EmailInboxUpdateObject($input: UpdateOneObjectInput!) {
    updateOneObject(input: $input) { ${OBJECT_FIELDS_FRAGMENT} }
  }`;

const CREATE_FIELD = `
  mutation EmailInboxCreateField($input: CreateOneFieldMetadataInput!) {
    createOneField(input: $input) { ${FIELD_FIELDS_FRAGMENT} }
  }`;

const UPDATE_FIELD = `
  mutation EmailInboxUpdateField($input: UpdateOneFieldMetadataInput!) {
    updateOneField(input: $input) { ${FIELD_FIELDS_FRAGMENT} }
  }`;

const CREATE_VIEW = `
  mutation EmailInboxCreateView($input: CreateViewInput!) {
    createView(input: $input) { id name objectMetadataId type icon position }
  }`;

const CREATE_MANY_VIEW_FIELDS = `
  mutation EmailInboxCreateViewFields($inputs: [CreateViewFieldInput!]!) {
    createManyViewFields(inputs: $inputs) {
      id fieldMetadataId isVisible position viewId
    }
  }`;

const UPDATE_VIEW_FIELD = `
  mutation EmailInboxUpdateViewField($input: UpdateViewFieldInput!) {
    updateViewField(input: $input) {
      id fieldMetadataId isVisible position viewId
    }
  }`;

const CREATE_VIEW_SORT = `
  mutation EmailInboxCreateViewSort($input: CreateViewSortInput!) {
    createViewSort(input: $input) { id fieldMetadataId direction viewId }
  }`;

const UPDATE_VIEW_SORT = `
  mutation EmailInboxUpdateViewSort($input: UpdateViewSortInput!) {
    updateViewSort(input: $input) { id fieldMetadataId direction viewId }
  }`;

const CREATE_NAVIGATION_MENU_ITEM = `
  mutation EmailInboxCreateNavigationMenuItem(
    $input: CreateNavigationMenuItemInput!
  ) {
    createNavigationMenuItem(input: $input) {
      id type name icon viewId position
    }
  }`;

async function ensureObject(): Promise<MetadataObject> {
  const objects = await fetchAllObjects();
  const existing = objects.find(
    (candidate) => candidate.nameSingular === OBJECT_SPEC.nameSingular,
  );

  if (existing !== undefined) {
    note(`object ${OBJECT_SPEC.nameSingular} exists (${existing.id})`);
    await ensureObjectAttributes(existing);
    return existing;
  }

  const created = await mutate<{ createOneObject: MetadataObject }>(
    `create object ${OBJECT_SPEC.nameSingular} ("${OBJECT_SPEC.labelSingular}")`,
    'EmailInboxCreateObject',
    CREATE_OBJECT,
    {
      input: {
        object: {
          nameSingular: OBJECT_SPEC.nameSingular,
          namePlural: OBJECT_SPEC.namePlural,
          labelSingular: OBJECT_SPEC.labelSingular,
          labelPlural: OBJECT_SPEC.labelPlural,
          description: OBJECT_SPEC.description,
          icon: OBJECT_SPEC.icon,
          isLabelSyncedWithName: false,
        },
      },
    },
  );

  if (created === null) {
    throw new DryRunStop(
      'object does not exist yet; the remaining plan cannot be computed without it',
    );
  }

  await ensureObjectAttributes(created.createOneObject);
  return created.createOneObject;
}

async function ensureObjectAttributes(object: MetadataObject): Promise<void> {
  const update: Record<string, unknown> = {};

  if (object.labelSingular !== OBJECT_SPEC.labelSingular) {
    update['labelSingular'] = OBJECT_SPEC.labelSingular;
  }
  if (object.labelPlural !== OBJECT_SPEC.labelPlural) {
    update['labelPlural'] = OBJECT_SPEC.labelPlural;
  }
  if (object.icon !== OBJECT_SPEC.icon) {
    update['icon'] = OBJECT_SPEC.icon;
  }
  if (object.description !== OBJECT_SPEC.description) {
    update['description'] = OBJECT_SPEC.description;
  }
  if (object.isSearchable !== true) {
    update['isSearchable'] = true;
  }

  if (Object.keys(update).length === 0) {
    return;
  }

  await mutate(
    `update object ${OBJECT_SPEC.nameSingular} (${Object.keys(update).join(', ')})`,
    'EmailInboxUpdateObject',
    UPDATE_OBJECT,
    { input: { id: object.id, update } },
  );
}

/**
 * Pin a field's universalIdentifier to the committed UUID so the app path and
 * this path agree. Best effort: some servers treat universalIdentifier as
 * immutable after creation, in which case we warn rather than abort — nothing
 * else in this script depends on it.
 */
async function pinFieldUniversalIdentifier(
  field: MetadataField,
  desired: string,
  label: string,
): Promise<void> {
  if (field.universalIdentifier === desired) {
    return;
  }

  try {
    await mutate(
      `pin universalIdentifier of ${label} to ${desired}`,
      'EmailInboxUpdateField',
      UPDATE_FIELD,
      { input: { id: field.id, update: { universalIdentifier: desired } } },
    );
  } catch (error) {
    warn(
      `could not pin universalIdentifier of ${label} (currently ` +
        `${field.universalIdentifier}): ${describeError(error)}`,
    );
  }
}

async function ensureSubjectField(
  object: MetadataObject,
  fields: MetadataField[],
): Promise<void> {
  const nameField = fields.find((field) => field.name === 'name');

  if (nameField === undefined) {
    warn(
      'the auto-created `name` base field is missing on inboxEmail; the record ' +
        'label cannot be relabelled to "Subject"',
    );
    return;
  }

  const update: Record<string, unknown> = {};
  if (nameField.isLabelSyncedWithName !== false) {
    // Required before a label may diverge from the field name.
    update['isLabelSyncedWithName'] = false;
  }
  if (nameField.label !== 'Subject') {
    update['label'] = 'Subject';
  }

  if (Object.keys(update).length > 0) {
    await mutate(
      'relabel the `name` base field to "Subject"',
      'EmailInboxUpdateField',
      UPDATE_FIELD,
      { input: { id: nameField.id, update } },
    );
  } else {
    note('`name` base field is already labelled "Subject"');
  }

  await pinFieldUniversalIdentifier(
    nameField,
    INBOX_EMAIL_FIELD_UID.name,
    'field name',
  );

  if (object.labelIdentifierFieldMetadataId !== nameField.id) {
    await mutate(
      'point the object label identifier at the `name` field',
      'EmailInboxUpdateObject',
      UPDATE_OBJECT,
      {
        input: {
          id: object.id,
          update: { labelIdentifierFieldMetadataId: nameField.id },
        },
      },
    );
  }
}

async function ensureScalarField(
  object: MetadataObject,
  fields: MetadataField[],
  spec: ScalarFieldSpec,
): Promise<MetadataField | null> {
  const existing = fields.find((field) => field.name === spec.name);

  if (existing === undefined) {
    const input: Record<string, unknown> = {
      objectMetadataId: object.id,
      type: spec.type,
      name: spec.name,
      label: spec.label,
      description: spec.description,
      icon: spec.icon,
      isNullable: true,
      isLabelSyncedWithName: false,
    };
    if (spec.isUnique) {
      input['isUnique'] = true;
    }
    if (spec.options !== null) {
      input['options'] = spec.options;
    }

    const created = await mutate<{ createOneField: MetadataField }>(
      `create field ${spec.name} (${spec.type})`,
      'EmailInboxCreateField',
      CREATE_FIELD,
      { input: { field: input } },
    );

    if (created === null) {
      return null;
    }

    await pinFieldUniversalIdentifier(
      created.createOneField,
      INBOX_EMAIL_FIELD_UID[spec.key],
      `field ${spec.name}`,
    );
    return created.createOneField;
  }

  if (existing.type !== spec.type) {
    throw new Error(
      `field ${spec.name} exists with type ${existing.type}, expected ` +
        `${spec.type}; resolve this manually before re-running`,
    );
  }

  const update: Record<string, unknown> = {};
  if (existing.label !== spec.label) {
    update['isLabelSyncedWithName'] = false;
    update['label'] = spec.label;
  }
  if (spec.isUnique && existing.isUnique !== true) {
    update['isUnique'] = true;
  }

  if (Object.keys(update).length > 0) {
    await mutate(
      `update field ${spec.name} (${Object.keys(update).join(', ')})`,
      'EmailInboxUpdateField',
      UPDATE_FIELD,
      { input: { id: existing.id, update } },
    );
  } else {
    note(`field ${spec.name} is up to date`);
  }

  await pinFieldUniversalIdentifier(
    existing,
    INBOX_EMAIL_FIELD_UID[spec.key],
    `field ${spec.name}`,
  );
  return existing;
}

async function ensureRelationField(
  object: MetadataObject,
  fields: MetadataField[],
  objectsByName: Map<string, MetadataObject>,
  spec: RelationFieldSpec,
): Promise<void> {
  const target = objectsByName.get(spec.targetObjectNameSingular);
  if (target === undefined) {
    throw new Error(
      `standard object ${spec.targetObjectNameSingular} not found in this ` +
        'workspace; cannot create the relation',
    );
  }

  const existing = fields.find((field) => field.name === spec.name);

  if (existing === undefined) {
    const created = await mutate<{ createOneField: MetadataField }>(
      `create MANY_TO_ONE relation field ${spec.name} → ${spec.targetObjectNameSingular} ` +
        `(inverse "${spec.inverseLabel}")`,
      'EmailInboxCreateField',
      CREATE_FIELD,
      {
        input: {
          field: {
            objectMetadataId: object.id,
            type: 'RELATION',
            name: spec.name,
            label: spec.label,
            description: spec.description,
            icon: spec.icon,
            isNullable: true,
            isLabelSyncedWithName: false,
            relationCreationPayload: {
              type: 'MANY_TO_ONE',
              targetObjectMetadataId: target.id,
              targetFieldLabel: spec.inverseLabel,
              targetFieldIcon: spec.inverseIcon,
            },
          },
        },
      },
    );

    if (created === null) {
      return;
    }

    await pinFieldUniversalIdentifier(
      created.createOneField,
      INBOX_EMAIL_FIELD_UID[spec.key],
      `field ${spec.name}`,
    );
  } else {
    if (existing.type !== 'RELATION') {
      throw new Error(
        `field ${spec.name} exists with type ${existing.type}, expected RELATION`,
      );
    }
    note(`relation field ${spec.name} exists`);
    await pinFieldUniversalIdentifier(
      existing,
      INBOX_EMAIL_FIELD_UID[spec.key],
      `field ${spec.name}`,
    );
  }

  await ensureInverseField(target, spec);
}

/**
 * `relationCreationPayload` derives the inverse field's NAME from
 * `targetFieldLabel`. Verify it landed as `inboxEmails` — never as `emails`,
 * which would collide with Person's standard field (§4) — and rename it if the
 * server's derivation differs.
 */
async function ensureInverseField(
  target: MetadataObject,
  spec: RelationFieldSpec,
): Promise<void> {
  const targetFields = await fetchFields(target.id);

  const byName = targetFields.find((field) => field.name === spec.inverseName);
  const byLabel = targetFields.find(
    (field) => field.type === 'RELATION' && field.label === spec.inverseLabel,
  );
  const inverse = byName ?? byLabel;

  if (inverse === undefined) {
    if (DRY_RUN) {
      record(
        `verify inverse field ${spec.inverseName} on ${target.nameSingular} ` +
          '(created together with the relation)',
      );
      return;
    }
    warn(
      `inverse relation field "${spec.inverseLabel}" was not found on ` +
        `${target.nameSingular}; inspect the relation manually`,
    );
    return;
  }

  if (inverse.name !== spec.inverseName) {
    await mutate(
      `rename inverse field ${target.nameSingular}.${inverse.name} → ` +
        `${spec.inverseName}`,
      'EmailInboxUpdateField',
      UPDATE_FIELD,
      {
        input: {
          id: inverse.id,
          update: {
            name: spec.inverseName,
            label: spec.inverseLabel,
            isLabelSyncedWithName: false,
          },
        },
      },
    );
  } else {
    note(`inverse field ${target.nameSingular}.${spec.inverseName} is correct`);
  }

  await pinFieldUniversalIdentifier(
    inverse,
    spec.inverseUniversalIdentifier,
    `field ${target.nameSingular}.${spec.inverseName}`,
  );
}

/**
 * Verify that a UNIQUE index over sourceMessageId exists. It is produced by
 * `isUnique: true` on the field (see limitation 2 in the header) — the metadata
 * API's createOneIndex cannot request uniqueness — so this step only checks the
 * outcome and fails loudly if Twenty did not create it.
 */
async function ensureUniqueIndex(
  object: MetadataObject,
  sourceMessageIdFieldId: string | null,
): Promise<void> {
  if (sourceMessageIdFieldId === null) {
    record('verify the unique index over sourceMessageId');
    return;
  }

  const indexes = await fetchIndexes(object.id);
  const match = indexes.find(
    (index) =>
      index.isUnique &&
      index.indexFieldMetadataList.length === 1 &&
      index.indexFieldMetadataList[0]?.fieldMetadataId ===
        sourceMessageIdFieldId,
  );

  if (match !== undefined) {
    note(`unique index over sourceMessageId exists (${match.name})`);
    return;
  }

  throw new Error(
    'no UNIQUE index over sourceMessageId exists after provisioning. The ' +
      'connector\'s upsert protocol depends on it (§4/§6). Verify that the ' +
      'sourceMessageId field carries isUnique=true and re-run.',
  );
}

async function ensureView(object: MetadataObject): Promise<MetadataView | null> {
  const views = await fetchViews(object.id);
  const existing =
    views.find((view) => view.id === INBOX_VIEW_ID) ??
    views.find((view) => view.name === 'Inbox' && view.type === 'TABLE');

  if (existing !== undefined) {
    note(`view "Inbox" exists (${existing.id})`);
    return existing;
  }

  const created = await mutate<{ createView: MetadataView }>(
    'create view "Inbox" (TABLE)',
    'EmailInboxCreateView',
    CREATE_VIEW,
    {
      input: {
        id: INBOX_VIEW_ID,
        name: 'Inbox',
        objectMetadataId: object.id,
        type: 'TABLE',
        icon: 'IconMail',
        position: 0,
      },
    },
  );

  return created === null ? null : created.createView;
}

async function ensureViewFields(
  view: MetadataView,
  fieldIdByColumn: Map<string, string>,
): Promise<void> {
  const existing = await fetchViewFields(view.id);
  const existingByFieldId = new Map(
    existing.map((viewField) => [viewField.fieldMetadataId, viewField]),
  );

  const toCreate: Record<string, unknown>[] = [];

  for (const [position, column] of VIEW_COLUMNS.entries()) {
    const fieldMetadataId = fieldIdByColumn.get(column);
    if (fieldMetadataId === undefined) {
      if (!DRY_RUN) {
        warn(`column ${column} has no field id; skipping its view column`);
      }
      continue;
    }

    const current = existingByFieldId.get(fieldMetadataId);

    if (current === undefined) {
      toCreate.push({
        id: INBOX_VIEW_FIELD_ID[column as keyof typeof INBOX_VIEW_FIELD_ID],
        viewId: view.id,
        fieldMetadataId,
        position,
        isVisible: true,
      });
      continue;
    }

    if (current.position !== position || current.isVisible !== true) {
      await mutate(
        `update view column ${column} (position ${position}, visible)`,
        'EmailInboxUpdateViewField',
        UPDATE_VIEW_FIELD,
        {
          input: {
            id: current.id,
            update: { position, isVisible: true },
          },
        },
      );
    } else {
      note(`view column ${column} is in place`);
    }
  }

  // Every non-§5 column (notably `body`) stays hidden: it is simply never
  // added here, and existing extra columns are left untouched rather than
  // deleted, so a human's later customisation is not clobbered.
  if (toCreate.length > 0) {
    await mutate(
      `add view columns: ${toCreate.length}`,
      'EmailInboxCreateViewFields',
      CREATE_MANY_VIEW_FIELDS,
      { inputs: toCreate },
    );
  }
}

async function ensureViewSort(
  view: MetadataView,
  receivedAtFieldId: string | null,
): Promise<void> {
  if (receivedAtFieldId === null) {
    record('create view sort receivedAt DESC');
    return;
  }

  const sorts = await fetchViewSorts(view.id);
  const existing = sorts.find(
    (sort) => sort.fieldMetadataId === receivedAtFieldId,
  );

  if (existing === undefined) {
    await mutate(
      'create view sort receivedAt DESC',
      'EmailInboxCreateViewSort',
      CREATE_VIEW_SORT,
      {
        input: {
          id: INBOX_VIEW_RECEIVED_AT_SORT_ID,
          viewId: view.id,
          fieldMetadataId: receivedAtFieldId,
          direction: 'DESC',
        },
      },
    );
    return;
  }

  if (existing.direction !== 'DESC') {
    await mutate(
      'flip view sort receivedAt to DESC',
      'EmailInboxUpdateViewSort',
      UPDATE_VIEW_SORT,
      { input: { id: existing.id, update: { direction: 'DESC' } } },
    );
    return;
  }

  note('view sort receivedAt DESC is in place');
}

async function ensureNavigationMenuItem(view: MetadataView): Promise<void> {
  const items = await fetchNavigationMenuItems();
  const existing = items.find(
    (item) =>
      item.id === INBOX_NAVIGATION_MENU_ITEM_ID ||
      (item.type === 'VIEW' && item.viewId === view.id),
  );

  if (existing !== undefined) {
    note(`sidebar entry "Inbox" exists (${existing.id})`);
    return;
  }

  await mutate(
    'create sidebar entry "Inbox" (VIEW)',
    'EmailInboxCreateNavigationMenuItem',
    CREATE_NAVIGATION_MENU_ITEM,
    {
      input: {
        id: INBOX_NAVIGATION_MENU_ITEM_ID,
        type: 'VIEW',
        name: 'Inbox',
        icon: 'IconMail',
        position: 0,
        viewId: view.id,
      },
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

/** Thrown when --dry-run cannot look any further because nothing exists yet. */
class DryRunStop extends Error {}

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function main(): Promise<void> {
  console.log(
    `Email Inbox metadata fallback → ${METADATA_ENDPOINT}` +
      (DRY_RUN ? ' (dry run, no writes)' : ''),
  );

  const object = await ensureObject();

  const objectsByName = new Map(
    (await fetchAllObjects()).map((candidate) => [
      candidate.nameSingular,
      candidate,
    ]),
  );

  let fields = await fetchFields(object.id);
  await ensureSubjectField(object, fields);

  for (const spec of SCALAR_FIELDS) {
    await ensureScalarField(object, fields, spec);
  }

  for (const spec of RELATION_FIELDS) {
    await ensureRelationField(object, fields, objectsByName, spec);
  }

  // Re-read once: everything below needs the ids of fields created above.
  fields = await fetchFields(object.id);
  const fieldIdByName = new Map(fields.map((field) => [field.name, field.id]));

  await ensureUniqueIndex(object, fieldIdByName.get('sourceMessageId') ?? null);

  const view = await ensureView(object);

  if (view === null) {
    record('configure the Inbox view columns, the receivedAt DESC sort, and the sidebar entry');
  } else {
    await ensureViewFields(view, fieldIdByName);
    await ensureViewSort(view, fieldIdByName.get('receivedAt') ?? null);
    await ensureNavigationMenuItem(view);
  }

  console.log('');
  console.log(
    DRY_RUN
      ? `Planned ${actions.length} change(s); nothing was written.`
      : `Applied ${actions.length} change(s).`,
  );
  if (warnings.length > 0) {
    console.log(`${warnings.length} warning(s):`);
    for (const message of warnings) {
      console.log(`  - ${message}`);
    }
  }
  console.log(
    'Reminder (§8/§9 Phase 2.4): apply the per-role Email object overrides ' +
      'with the read-modify-write procedure before enabling the connector.',
  );
}

main().catch((error: unknown) => {
  if (error instanceof DryRunStop) {
    console.log('');
    console.log(`Dry run stopped early: ${error.message}`);
    console.log(`Planned ${actions.length} change(s) so far.`);
    process.exit(0);
  }
  console.error(`email-inbox-metadata failed: ${describeError(error)}`);
  process.exit(1);
});
