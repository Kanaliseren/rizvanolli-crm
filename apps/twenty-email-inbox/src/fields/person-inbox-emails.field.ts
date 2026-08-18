/**
 * Inverse ONE_TO_MANY relation side on the standard Person object (plan §4/§5).
 *
 * Twenty relations are bidirectional and both sides must be declared. Person is
 * a standard object not owned by this app, so its side cannot be nested inside
 * `defineObject` and is declared standalone with `defineField` plus an explicit
 * `objectUniversalIdentifier`.
 *
 * The field is named `inboxEmails`, NOT `emails`: Person already ships a
 * standard `emails` field and that name would collide.
 *
 * `relationTargetFieldMetadataUniversalIdentifier` must be the exact identifier
 * used by the Email-side `person` field, and vice versa — the pair is what
 * makes Twenty stitch the two halves into one relation.
 */
import { defineField, FieldType, RelationType } from 'twenty-sdk/define';
import { STANDARD_OBJECT } from 'twenty-sdk/define';

import {
  INBOX_EMAIL_FIELD,
  INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  PERSON_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
} from '../constants/universal-identifiers';

export default defineField({
  universalIdentifier: PERSON_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'inboxEmails',
  label: 'Inbox Emails',
  description:
    'Emails in the workspace inbox whose external counterparty is this person.',
  icon: 'IconMail',
  objectUniversalIdentifier: STANDARD_OBJECT.person.universalIdentifier,
  relationTargetObjectMetadataUniversalIdentifier:
    INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.person,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
  isNullable: true,
});
