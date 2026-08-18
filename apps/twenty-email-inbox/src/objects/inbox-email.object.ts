/**
 * The `Email` custom object and the fields it owns (plan §4).
 *
 * One record per synced source `message`. Written exclusively by
 * `services/email-inbox-connector`; read-only for members via the §8 role
 * overrides. Everything here is derived from Twenty's internal messaging
 * objects, so the object is a replica and is always rebuildable from scratch.
 *
 * Two notes on how this is declared:
 *
 * 1. `name` is declared explicitly rather than relying on the manifest
 *    builder's injected base field. The builder only injects `name` when the
 *    object does not define one, and the injected version is labelled "Name"
 *    with a derived (non-fixed) universal identifier. Declaring it here gives
 *    it the committed UUID the fallback script reuses, and the §4 label
 *    "Subject". There is deliberately no separate subject field: the subject IS
 *    the record label, so no label-identifier surgery is needed.
 *
 * 2. Fields nested inside `defineObject({ fields })` omit
 *    `objectUniversalIdentifier` (it is implied). The inverse ONE_TO_MANY sides
 *    of the Person/Company relations cannot live here — those objects are
 *    standard and not owned by this app — so they are standalone `defineField`
 *    declarations under `src/fields/`, cross-referencing the identifiers below.
 *
 * Uniqueness of `sourceMessageId` is enforced by a dedicated unique index in
 * `src/indexes/inbox-email-source-message-id.index.ts`, NOT by the deprecated
 * `defineField({ isUnique })` shorthand.
 */
import {
  defineObject,
  FieldType,
  ObjectOpenRecordIn,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT,
} from 'twenty-sdk/define';

import {
  COMPANY_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
  DIRECTION_OPTION_ID,
  INBOX_EMAIL_FIELD,
  INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  PERSON_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
} from '../constants/universal-identifiers';

export default defineObject({
  universalIdentifier: INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  nameSingular: 'inboxEmail',
  namePlural: 'inboxEmails',
  labelSingular: 'Email',
  labelPlural: 'Emails',
  description:
    'Workspace-wide replica of synced mail. Read-only; maintained by the email-inbox-connector service.',
  icon: 'IconMail',
  isSearchable: true,
  // Access control for members is enforced by the §8 per-role object
  // overrides. isUICreatable is off because replicas are connector-owned.
  // isUIEditable must stay TRUE even though nothing should be hand-edited:
  // in v2.31.1, RecordTableCellDisplayMode.handleClick stopPropagation()s and
  // then no-ops when the cell is read-only, so a UI-read-only object's table
  // rows cannot be opened by tap at all on touch devices (the hover expand
  // button never mounts there). With editing enabled, a first-column tap runs
  // openTableCell's label-identifier branch, which navigates — making the
  // whole Subject cell the mobile tap-to-read target. Member edits are still
  // blocked by the role overrides; admin cell-edits on derived fields are
  // reverted by the nightly re-projection.
  // KNOWN DIVERGENCE from the metadata fallback: UpdateObjectPayload exposes
  // no isUICreatable/isUIEditable/openRecordIn, so the fallback path cannot
  // replicate these flags; on a fallback-provisioned workspace they stay at
  // their defaults. Record-level protection is identical either way.
  isUICreatable: false,
  isUIEditable: true,
  openRecordIn: ObjectOpenRecordIn.RECORD_PAGE,
  labelIdentifierFieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.name,
  fields: [
    {
      universalIdentifier: INBOX_EMAIL_FIELD.name,
      type: FieldType.TEXT,
      name: 'name',
      label: 'Subject',
      description:
        'Subject of the message, and the record label. An empty subject is stored as "(no subject)".',
      icon: 'IconMail',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.body,
      type: FieldType.TEXT,
      name: 'body',
      label: 'Body',
      description:
        'Plain-text body from message.text. Truncated at 100 KB with a marker if longer. Excluded from the Inbox list view; visible only on the record page.',
      icon: 'IconFileText',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.direction,
      type: FieldType.SELECT,
      name: 'direction',
      label: 'Direction',
      description:
        "Recomputed at write time from the message's complete current association set: OUTGOING if any current association is OUTGOING, else INCOMING. There is no never-downgrade rule.",
      icon: 'IconDirections',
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
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.fromHandle,
      type: FieldType.TEXT,
      name: 'fromHandle',
      label: 'From handle',
      description: 'Address of the FROM participant.',
      icon: 'IconAt',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.fromName,
      type: FieldType.TEXT,
      name: 'fromName',
      label: 'From name',
      description: 'Display name of the FROM participant. May be empty.',
      icon: 'IconUser',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.recipients,
      type: FieldType.TEXT,
      name: 'recipients',
      label: 'Recipients',
      description:
        'Comma-joined TO handles; CC appended as "cc: …" when present.',
      icon: 'IconUsers',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.teamMembers,
      type: FieldType.TEXT,
      name: 'teamMembers',
      label: 'Team members',
      description:
        'Handles of participants whose workspaceMemberId is set (comma-joined, deduplicated). Twenty sets workspaceMemberId by exact match between the participant handle and a member login email, so this lists members involved in the mail (including a merely-CC\'d member) and can be empty when a connected mailbox is an alias. It approximates, but does not prove, channel ownership — which the API does not expose. A convenience filter only; Inbox completeness never depends on it.',
      icon: 'IconUsersGroup',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.receivedAt,
      type: FieldType.DATE_TIME,
      name: 'receivedAt',
      label: 'Received at',
      description: 'message.receivedAt. Default sort key, descending.',
      icon: 'IconCalendarTime',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.sourceMessageId,
      type: FieldType.TEXT,
      name: 'sourceMessageId',
      label: 'Source message ID',
      description:
        'UUID of the source message. Uniqueness is enforced by a dedicated unique index (see src/indexes/). Note: soft-deleted records count toward uniqueness in Twenty.',
      icon: 'IconFingerprint',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.sourceThreadId,
      type: FieldType.TEXT,
      name: 'sourceThreadId',
      label: 'Source thread ID',
      description:
        'UUID of the source messageThread; enables grouping and filtering by thread.',
      icon: 'IconMessages',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.sourceCursor,
      type: FieldType.DATE_TIME,
      name: 'sourceCursor',
      label: 'Source cursor',
      description:
        'Max association createdAt seen for this message. Diagnostic only; the authoritative sync cursor lives in Redis.',
      icon: 'IconClockBolt',
      isNullable: true,
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.person,
      type: FieldType.RELATION,
      name: 'person',
      label: 'Person',
      description:
        "External counterparty: the FROM participant's personId for incoming mail, the first TO participant's for outgoing. Null if unmatched.",
      icon: 'IconUser',
      isNullable: true,
      relationTargetObjectMetadataUniversalIdentifier:
        STANDARD_OBJECT.person.universalIdentifier,
      relationTargetFieldMetadataUniversalIdentifier:
        PERSON_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
      universalSettings: {
        relationType: RelationType.MANY_TO_ONE,
        // Required by the manifest builder for every MANY_TO_ONE side.
        joinColumnName: 'personId',
        // Deleting a Person must never delete the mail replica; the link just
        // clears, and the nightly re-projection re-links if a match reappears.
        onDelete: OnDeleteAction.SET_NULL,
      },
    },
    {
      universalIdentifier: INBOX_EMAIL_FIELD.company,
      type: FieldType.RELATION,
      name: 'company',
      label: 'Company',
      description:
        'person.companyId when the linked Person has a Company. Null otherwise.',
      icon: 'IconBuildingSkyscraper',
      isNullable: true,
      relationTargetObjectMetadataUniversalIdentifier:
        STANDARD_OBJECT.company.universalIdentifier,
      relationTargetFieldMetadataUniversalIdentifier:
        COMPANY_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
      universalSettings: {
        relationType: RelationType.MANY_TO_ONE,
        joinColumnName: 'companyId',
        onDelete: OnDeleteAction.SET_NULL,
      },
    },
  ],
});
