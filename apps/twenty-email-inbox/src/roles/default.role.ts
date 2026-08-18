/**
 * Mandatory default application role (plan §5, §8).
 *
 * v2.31.1 manifest builds reject an application without a default role, and
 * installing the app turns this manifest role into a REAL workspace role. The
 * official `create-twenty-app` template ships
 *   canReadAllObjectRecords / canUpdateAllObjectRecords /
 *   canSoftDeleteAllObjectRecords = true
 * which would hand a broad, workspace-wide record grant to a role nobody
 * intends to use. That template default must NOT be copied.
 *
 * This role therefore declares EVERY global flag explicitly false — including
 * the ones that default to false — so the intent is auditable in the manifest
 * itself rather than inferred from omissions, and it is assigned to nothing. It
 * carries no per-object permissions either. §9 Phase 2.3 reads it back after
 * install and verifies exactly this.
 *
 * The app needs no privileges at runtime: it ships metadata only. All record
 * writes are done by `services/email-inbox-connector` under its own dedicated
 * "Email Inbox Connector" role (§8), which is provisioned separately and is not
 * part of this manifest.
 */
import { defineApplicationRole } from 'twenty-sdk/define';

import { DEFAULT_ROLE_UNIVERSAL_IDENTIFIER } from '../constants/universal-identifiers';

export default defineApplicationRole({
  universalIdentifier: DEFAULT_ROLE_UNIVERSAL_IDENTIFIER,
  label: 'Email Inbox default role',
  description:
    'Default role for the Email Inbox app. Intentionally powerless: no global record permissions, no settings access, not assignable. Do not widen.',
  icon: 'IconMail',

  // Global record permissions — all explicitly denied.
  canReadAllObjectRecords: false,
  canUpdateAllObjectRecords: false,
  canSoftDeleteAllObjectRecords: false,
  canDestroyAllObjectRecords: false,

  // Non-record global permissions — all explicitly denied.
  canUpdateAllSettings: false,
  canAccessAllTools: false,

  // Not assignable to anyone or anything.
  canBeAssignedToUsers: false,
  canBeAssignedToAgents: false,
  canBeAssignedToApiKeys: false,

  // No per-object or per-field grants, no row-level predicates.
  objectPermissions: [],
  fieldPermissions: [],
  permissionFlagUniversalIdentifiers: [],
});
