/**
 * Fixed universal identifiers for the Workspace Email Inbox (plan §4 / §5).
 *
 * Every identifier below is a UUID generated once and committed to the repo so
 * that:
 *   - re-installing / upgrading the app is idempotent (Twenty matches manifest
 *     entities by universal identifier, not by name);
 *   - the relation pairs on Person and Company cross-reference each other
 *     stably in both directions;
 *   - the manual-metadata fallback (`scripts/email-inbox-metadata.ts`) can
 *     provision a byte-for-byte equivalent end state. That script hardcodes the
 *     SAME values — if you ever change one here, change it there too.
 *
 * Never regenerate these.
 */

/* Application + role -------------------------------------------------------- */

export const APPLICATION_UNIVERSAL_IDENTIFIER =
  '51b96ba7-287c-48b1-86e0-bb979d6fa13a';

export const DEFAULT_ROLE_UNIVERSAL_IDENTIFIER =
  'a3ccf144-875d-4b64-ab44-2e435deed72b';

/* Object -------------------------------------------------------------------- */

export const INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER =
  '832dda08-5e3b-4b2b-bd11-699d3bb89eeb';

/* Fields owned by the Email object ------------------------------------------ */

export const INBOX_EMAIL_FIELD = {
  /** Record label: holds the subject (label renamed to "Subject", §4). */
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
  /** MANY_TO_ONE Email → Person. */
  person: 'a925d29c-93cd-4c15-bd3d-d089b0c45881',
  /** MANY_TO_ONE Email → Company. */
  company: '23b13432-bcb5-4c6f-871c-8d4ffb297c33',
} as const;

/**
 * Stable ids for the `direction` SELECT options. Twenty stores select options
 * with their own ids; pinning them keeps the app path and the fallback script
 * producing identical option rows.
 */
export const DIRECTION_OPTION_ID = {
  INCOMING: '3b5e9588-c723-438a-8b61-1b3b0b68aa4c',
  OUTGOING: '777c6b04-7538-4ddb-a0ec-372c64ada45e',
} as const;

/* Inverse relation fields living on the standard objects -------------------- */

/** ONE_TO_MANY `inboxEmails` on Person (NOT `emails`, which already exists). */
export const PERSON_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER =
  '8cdb6947-ea44-4f5f-a90a-ecbf5bc29232';

/** ONE_TO_MANY `inboxEmails` on Company. */
export const COMPANY_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER =
  'd1a7f448-6293-45be-beb8-ec4ea7e6db83';

/* Unique index on sourceMessageId ------------------------------------------- */

export const SOURCE_MESSAGE_ID_INDEX_UNIVERSAL_IDENTIFIER =
  'ac574647-6b12-4466-8f08-5c74228c9d97';

export const SOURCE_MESSAGE_ID_INDEX_FIELD_UNIVERSAL_IDENTIFIER =
  'ba8959a9-58a0-44e0-95e5-ce0702d25d44';

/* Inbox view ---------------------------------------------------------------- */

export const INBOX_VIEW_UNIVERSAL_IDENTIFIER =
  'd2536c0b-48e2-4522-8a90-4cf74ab3bf8e';

export const INBOX_VIEW_FIELD = {
  name: '83035310-6bc0-4f5c-a572-36ce8b53b4fd',
  direction: '98ece972-73d7-43ef-adc3-d360a4e71ea4',
  fromHandle: '8036ed08-d4d0-4db9-a4d8-94b5965ebb63',
  person: '9e2a8b01-6bf2-41c3-85c4-7f944c0444c3',
  company: '03d95f3e-c813-41f1-8efd-802e9bf6e6a4',
  recipients: 'c5bbee89-21f8-4936-b226-7badbdacceb4',
  teamMembers: '09a23232-ece6-4172-958a-d8b8b9e4da66',
  receivedAt: '311b613d-58cd-4a1c-9638-61b4284c5487',
} as const;

/** Sort: receivedAt DESC (§4 default sort key, §5). */
export const INBOX_VIEW_RECEIVED_AT_SORT_UNIVERSAL_IDENTIFIER =
  'fd021b5b-6607-44b9-81d4-8b3ebaa37f18';

/* Sidebar ------------------------------------------------------------------- */

export const INBOX_NAVIGATION_MENU_ITEM_UNIVERSAL_IDENTIFIER =
  '96fb3d49-2237-438c-bf7c-27e7f6c250cc';
