/**
 * Sidebar entry pointing at the "Inbox" view (plan §5).
 *
 * `NavigationMenuItemType.VIEW` targets the view by
 * `viewUniversalIdentifier` — not the object — so members land directly on the
 * newest-first list rather than on the engine-provisioned default view.
 *
 * The display property in this SDK is `name` (there is no `label`), and
 * `position` is required.
 */
import {
  defineNavigationMenuItem,
  NavigationMenuItemType,
} from 'twenty-sdk/define';

import {
  INBOX_NAVIGATION_MENU_ITEM_UNIVERSAL_IDENTIFIER,
  INBOX_VIEW_UNIVERSAL_IDENTIFIER,
} from '../constants/universal-identifiers';

export default defineNavigationMenuItem({
  universalIdentifier: INBOX_NAVIGATION_MENU_ITEM_UNIVERSAL_IDENTIFIER,
  type: NavigationMenuItemType.VIEW,
  name: 'Inbox',
  icon: 'IconMail',
  position: 0,
  viewUniversalIdentifier: INBOX_VIEW_UNIVERSAL_IDENTIFIER,
});
