/**
 * Inverse ONE_TO_MANY relation side on the standard Company object
 * (plan §4/§5). Declared exactly like the Person side: standalone `defineField`
 * with an explicit `objectUniversalIdentifier`, because Company is a standard
 * object this app does not own.
 *
 * Named `inboxEmails` for symmetry with the Person side (and to stay clear of
 * any standard `emails` naming).
 */
import { defineField, FieldType, RelationType } from 'twenty-sdk/define';
import { STANDARD_OBJECT } from 'twenty-sdk/define';

import {
  COMPANY_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
  INBOX_EMAIL_FIELD,
  INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
} from '../constants/universal-identifiers';

export default defineField({
  universalIdentifier: COMPANY_INBOX_EMAILS_FIELD_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'inboxEmails',
  label: 'Inbox Emails',
  description:
    'Emails in the workspace inbox linked to this company through their counterparty person.',
  icon: 'IconMail',
  objectUniversalIdentifier: STANDARD_OBJECT.company.universalIdentifier,
  relationTargetObjectMetadataUniversalIdentifier:
    INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.company,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
  isNullable: true,
});
