/**
 * Unique index on Email.sourceMessageId (plan §4).
 *
 * This is what makes the connector's upsert protocol safe: at most one live
 * Email record can ever exist per source message, so the 0/1/2-match protocol
 * in §6 can never silently duplicate history.
 *
 * Declared with `defineIndex({ isUnique: true })` — the current SDK primitive.
 * `defineField({ isUnique: true })` is deprecated for this purpose (the 2.35.0
 * typings still expose it on regular fields, but it is not the index primitive
 * §4 requires) and is deliberately not used on the field.
 *
 * Operational caveat carried over from §4/§6: soft-deleted records still count
 * toward uniqueness in Twenty, so a unique violation with zero live matches
 * means a soft-deleted twin exists. The connector destroys the twin and
 * recreates; that is a connector behaviour, not an index setting.
 *
 * `scripts/email-inbox-metadata.ts` creates this same index, with this same
 * universal identifier, through the metadata API.
 */
import { defineIndex } from 'twenty-sdk/define';

import {
  INBOX_EMAIL_FIELD,
  INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  SOURCE_MESSAGE_ID_INDEX_FIELD_UNIVERSAL_IDENTIFIER,
  SOURCE_MESSAGE_ID_INDEX_UNIVERSAL_IDENTIFIER,
} from '../constants/universal-identifiers';

export default defineIndex({
  universalIdentifier: SOURCE_MESSAGE_ID_INDEX_UNIVERSAL_IDENTIFIER,
  objectUniversalIdentifier: INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  indexType: 'BTREE',
  isUnique: true,
  fields: [
    {
      universalIdentifier: SOURCE_MESSAGE_ID_INDEX_FIELD_UNIVERSAL_IDENTIFIER,
      fieldUniversalIdentifier: INBOX_EMAIL_FIELD.sourceMessageId,
    },
  ],
});
