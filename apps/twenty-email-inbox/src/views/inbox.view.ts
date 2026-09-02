/**
 * The "Inbox" list view (plan §5).
 *
 * Columns: name (subject), direction, fromHandle, person, company, recipients,
 * teamMembers, receivedAt. `body` is deliberately NOT a column — sensitive
 * content must not appear in list previews; it is visible only after opening a
 * record (§11). The Person/Company relation columns give one-tap navigation
 * from a message row to the CRM contact. The source* diagnostic fields are
 * left off the default column set; they remain available through the view's
 * field picker and filters.
 *
 * Sort: receivedAt DESC — newest first.
 *
 * SDK support note (§5 asked for this to be verified): twenty-sdk@2.37.0 DOES
 * carry view sorts in the manifest. The property is `sorts` (not `sort`, not
 * `orderBy`), each entry needs its own `universalIdentifier` plus
 * `fieldMetadataUniversalIdentifier` and `direction`, and the validator accepts
 * only ASC/DESC — which is exactly what this view needs. So the sort ships with
 * the app and does NOT have to be delegated to the metadata fallback. The
 * fallback script creates the identical sort anyway, so both provisioning paths
 * still end up equivalent.
 */
import {
  defineView,
  ViewOpenRecordIn,
  ViewSortDirection,
  ViewType,
} from 'twenty-sdk/define';

import {
  INBOX_EMAIL_FIELD,
  INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  INBOX_VIEW_FIELD,
  INBOX_VIEW_RECEIVED_AT_SORT_UNIVERSAL_IDENTIFIER,
  INBOX_VIEW_UNIVERSAL_IDENTIFIER,
} from '../constants/universal-identifiers';

export default defineView({
  universalIdentifier: INBOX_VIEW_UNIVERSAL_IDENTIFIER,
  name: 'Inbox',
  objectUniversalIdentifier: INBOX_EMAIL_OBJECT_UNIVERSAL_IDENTIFIER,
  type: ViewType.TABLE,
  icon: 'IconMail',
  position: 0,
  // Full-page record open: the reliable way to read a body from the list,
  // especially on mobile where the side panel is cramped.
  openRecordIn: ViewOpenRecordIn.RECORD_PAGE,
  fields: [
    {
      universalIdentifier: INBOX_VIEW_FIELD.name,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.name,
      position: 0,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.direction,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.direction,
      position: 1,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.fromHandle,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.fromHandle,
      position: 2,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.person,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.person,
      position: 3,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.company,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.company,
      position: 4,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.recipients,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.recipients,
      position: 5,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.teamMembers,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.teamMembers,
      position: 6,
      isVisible: true,
    },
    {
      universalIdentifier: INBOX_VIEW_FIELD.receivedAt,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.receivedAt,
      position: 7,
      isVisible: true,
    },
  ],
  sorts: [
    {
      universalIdentifier: INBOX_VIEW_RECEIVED_AT_SORT_UNIVERSAL_IDENTIFIER,
      fieldMetadataUniversalIdentifier: INBOX_EMAIL_FIELD.receivedAt,
      direction: ViewSortDirection.DESC,
    },
  ],
});
