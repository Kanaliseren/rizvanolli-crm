/**
 * Workspace Email Inbox — Twenty application manifest (plan §5).
 *
 * No server variables and no connections: this app ships metadata only (object,
 * fields, unique index, view, sidebar entry). All data is written by the
 * separate `services/email-inbox-connector` service through the core API with
 * its own dedicated API key, never by the app.
 *
 * No front components either — the native record-list UI *is* the inbox, which
 * keeps the experimental Remote-DOM sandbox entirely out of the picture.
 *
 * Location note: plan §5 lists this file at the app root
 * (`apps/twenty-email-inbox/application.config.ts`), but twenty-sdk@2.37.0 only
 * discovers the application config at one of
 *   src/application.config.ts | src/application-config.ts | src/applicationConfig.ts
 * (see `resolveApplicationConfigPath` in the SDK CLI). It therefore lives under
 * `src/` with the plan's filename.
 *
 * The default role is declared separately in `src/roles/default.role.ts` via
 * `defineApplicationRole`; the application-level `defaultRoleUniversalIdentifier`
 * input is deprecated in this SDK version and is deliberately not used.
 */
import { defineApplication } from 'twenty-sdk/define';

import { APPLICATION_UNIVERSAL_IDENTIFIER } from './constants/universal-identifiers';

export default defineApplication({
  universalIdentifier: APPLICATION_UNIVERSAL_IDENTIFIER,
  displayName: 'Email Inbox',
  description:
    'Workspace-wide, read-only inbox of all synced mail across every connected mailbox.',
});
