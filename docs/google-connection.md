# Gmail and Google Calendar connection

This runbook enables Twenty v2.27.0 connected accounts for Gmail and Google Calendar on `https://crm.rizvanolli.com`. It does not enable Google SSO. System email continues to use the private Resend bridge; connected Gmail accounts are user-owned mailboxes for sync and user-authorized sending.

## Reviewed behavior and access

Twenty uses one server-wide Google OAuth web client. Each workspace member grants that client access to their own Google account. The tagged v2.27.0 strategy uses `AUTH_GOOGLE_APIS_CALLBACK_URL` for the connected-account flow and requests these scopes unconditionally:

- `email`
- `profile`
- `https://www.googleapis.com/auth/gmail.readonly`
- `https://www.googleapis.com/auth/calendar.events`
- `https://www.googleapis.com/auth/profile.emails.read`
- `https://www.googleapis.com/auth/gmail.send`
- `https://www.googleapis.com/auth/gmail.compose`

Evidence: Twenty's tagged [`get-google-apis-oauth-scopes.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.27.0/packages/twenty-server/src/engine/core-modules/auth/utils/get-google-apis-oauth-scopes.ts) and [`google-apis-oauth-common.auth.strategy.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.27.0/packages/twenty-server/src/engine/core-modules/auth/strategies/google-apis-oauth-common.auth.strategy.ts).

The Gmail read scope is restricted. Keep the Google Cloud project inside the approved Vlair Google Workspace organisation and set the OAuth audience to Internal. Google's internal-use exception avoids the External/Testing seven-day authorization expiry and limits consent to members of that Workspace organisation. Do not change the audience to External or move the project outside the organisation without a separate review: a public production app that stores restricted Gmail data can require Google's restricted-scope verification and an independent security assessment.

References: Google's [Gmail scope classifications](https://developers.google.com/workspace/gmail/api/auth/scopes), [restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), and [app audience limits](https://support.google.com/cloud/answer/15549945).

## Google Cloud preparation

1. Sign in with the approved Vlair Google Workspace administrator account and create a dedicated Google Cloud project named `Rizvanolli CRM` under the Vlair organisation. Do not reuse a Maps, personal, or unrelated project.
2. Keep current project owners and contact addresses documented in Google Cloud. Do not put personal addresses in this repository.
3. Enable the Gmail API, Google Calendar API, and People API.
4. Configure an Internal OAuth audience. Use `Rizvanolli CRM` as the app name and an approved Vlair support contact.
5. Confirm the audience summary says Internal and is restricted to the Vlair Google Workspace organisation. Internal apps do not use the External test-user list.
6. Add the exact scopes listed above to the OAuth data-access configuration. Do not add broader Gmail or Calendar scopes.
7. Create a Web application OAuth client named `Twenty production` with no JavaScript origins and exactly one authorized redirect URI:

   ```text
   https://crm.rizvanolli.com/auth/google-apis/get-access-token
   ```

8. Do not add the Google SSO redirect. SSO is a separate authentication change and remains disabled.
9. Store the generated client secret directly in sealed Railway variables. Never download, commit, paste into a pull request, or print the credential JSON.

## Approved account and Workspace access

The initial connected mailbox must be supplied to the operator through the approved out-of-band change record; do not store a personal address in this repository. Before rollout, confirm that exact account is active in the same Google Workspace organisation as the Cloud project and has both Gmail and Google Calendar services enabled.

An Internal OAuth audience limits who can start consent, but Google Workspace API Controls can still block high-risk Gmail scopes. After creating the OAuth client and before connecting Twenty:

1. In Google Admin, go to **Security → Access and data control → API controls → Manage Third-Party App Access**.
2. Locate the app by its OAuth client ID and configure **Specific Google data** access for the exact scopes in this runbook.
3. Apply the rule only to the smallest existing organisational unit or access group containing the approved mailbox. Do not grant the client trusted access across the whole organisation. If no suitably narrow unit or group exists, stop and create a dedicated access group through a reviewed admin change.
4. Confirm the approved target mailbox can authorize the listed scopes and that an unrelated Workspace account cannot use this client.

Twenty does not implement a mailbox-email allowlist for this provider. Its authenticated callback accepts the Google profile returned for the workspace member who started the flow. Canonicalize the approved target mailbox and returned handle with `trim().toLowerCase()` and require exact equality before enabling either channel or starting initial sync. Remove any mismatched account before it can sync.

## Railway rollout

Production configuration is environment-only (`IS_CONFIG_VARIABLES_IN_DB_ENABLED=false`), so the Admin Panel must remain read-only for these values.

1. Confirm this runbook and the `docs/environment.md` inventory have been reviewed and merged.
2. Confirm the server domain is active and the callback returns an application response rather than a Railway routing error.
3. Set the six reviewed Google variables from `docs/environment.md` on the worker first. Set the secret through stdin or the Railway dashboard so it never appears in command history or output.
4. Wait for the worker deployment to reach `SUCCESS`; confirm one healthy replica and no Google configuration errors in bounded logs.
5. Apply the identical six variables to the server.
6. Wait for the server deployment to reach `SUCCESS`; verify `GET /healthz`, the public domain, and the Admin Panel's read-only Google values.
7. Confirm the Google account option appears at **Settings → Accounts → Add account**. Do not enable `AUTH_GOOGLE_ENABLED` or change login behavior.

## Initial account connection

Connect one designated administrator mailbox before inviting other members:

1. Before starting OAuth, acknowledge that metadata visibility is not data minimisation: Twenty v2.27.0 imports and stores full message subjects/bodies and calendar event details, and the connected-account owner can see the full content. The visibility setting only limits what other workspace members can read.
2. In Twenty, go to **Settings → Accounts → Add account → Continue with Google**.
3. Select only the approved Google account and review the consent screen against the scope list above.
4. Canonicalize the returned connected-account handle and approved target mailbox with `trim().toLowerCase()` and require exact equality before allowing initial sync.
5. Start with least-visible collaboration settings: metadata-only message visibility, metadata-only calendar visibility, internal-email sync off, contact auto-creation off, and only the required Inbox and Sent folders selected. Keep broader folders and full-content sharing disabled until the workspace owner approves their exposure.
6. Send a single non-sensitive test message to an external test contact, reply from Gmail, and create one non-sensitive calendar event with that contact.
7. Confirm the outbound message, Gmail reply, and calendar event appear on the expected Twenty record after the sync interval. Twenty's incremental Gmail history sync includes added messages from selected folders, so replies and sent messages are imported without routing through the Resend system-email bridge.
8. Confirm no internal-only mail or unrelated folders were imported and no unexpected People or Companies were auto-created.

## Rollback and rotation

The provider flags control connection availability; they do not disable channels already stored in Twenty. To stop sync while preserving imported CRM records:

1. Set `MESSAGING_PROVIDER_GMAIL_ENABLED=false` and `CALENDAR_PROVIDER_GOOGLE_ENABLED=false` on the server first, then wait for `SUCCESS` and confirm **Add account** no longer offers Google. This closes the connection race before channel shutdown.
2. Sign in to Twenty as the connected-account owner and open the browser developer console on `https://crm.rizvanolli.com`. The v2.27.0 settings UI has no synchronization toggle, so use the authenticated metadata API below. It inventories only the signed-in member's own channels; every connected-account owner must repeat this procedure if the rollout is expanded.
3. Run this inventory helper. It uses the current Twenty session and prints channel IDs, handles, enablement, and last-sync timestamps, but never prints the access token:

   ```js
   const storedPair = JSON.parse(localStorage.getItem('tokenPairState') ?? 'null');
   const accessToken = storedPair?.accessOrWorkspaceAgnosticToken?.token;
   const metadata = async (query, variables = {}) => {
     const response = await fetch('/metadata', {
       method: 'POST',
       credentials: 'include',
       headers: {
         'content-type': 'application/json',
         ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
       },
       body: JSON.stringify({ query, variables }),
     });
     const result = await response.json();
     if (!response.ok || result.errors) throw new Error(JSON.stringify(result.errors ?? result));
     return result.data;
   };
   const approvedTargetMailbox = prompt('Approved target mailbox')?.trim().toLowerCase();
   if (!approvedTargetMailbox) throw new Error('Approved target mailbox is required');
   const accountData = await metadata(`query RollbackAccounts {
     myConnectedAccounts { id handle provider archivedAt }
   }`);
   const matchingAccounts = accountData.myConnectedAccounts.filter(
     (account) =>
       account.provider === 'google' &&
       account.handle.toLowerCase() === approvedTargetMailbox &&
       account.archivedAt === null,
   );
   if (matchingAccounts.length !== 1) {
     throw new Error(`Expected exactly one active Google account; found ${matchingAccounts.length}`);
   }
   const targetAccount = matchingAccounts[0];
   const loadInventory = () => metadata(
     `query RollbackInventory($connectedAccountId: UUID) {
       myMessageChannels(connectedAccountId: $connectedAccountId) {
         id handle type connectedAccountId isSyncEnabled syncedAt
       }
       myCalendarChannels(connectedAccountId: $connectedAccountId) {
         id handle connectedAccountId isSyncEnabled syncedAt
       }
     }`,
     { connectedAccountId: targetAccount.id },
   );
   let inventory = await loadInventory();
   if (
     [...inventory.myMessageChannels, ...inventory.myCalendarChannels].some(
       (channel) => channel.connectedAccountId !== targetAccount.id,
     )
   ) throw new Error('Inventory returned a channel from another account');
   console.table([
     ...inventory.myMessageChannels.map((channel) => ({ kind: 'message', ...channel })),
     ...inventory.myCalendarChannels.map((channel) => ({ kind: 'calendar', ...channel })),
   ]);
   ```

4. Stop only the channels in the filtered inventory. Re-check that the printed handle and `connectedAccountId` match the one active Google account resolved above before running this mutation; do not paste IDs from another workspace or member:

   ```js
   for (const channel of inventory.myMessageChannels) {
     await metadata(
       `mutation StopMessageSync($input: UpdateMessageChannelInput!) {
         updateMessageChannel(input: $input) { id handle isSyncEnabled syncedAt }
       }`,
       { input: { id: channel.id, update: { isSyncEnabled: false } } },
     );
   }
   for (const channel of inventory.myCalendarChannels) {
     await metadata(
       `mutation StopCalendarSync($input: UpdateCalendarChannelInput!) {
         updateCalendarChannel(input: $input) { id handle isSyncEnabled syncedAt }
       }`,
       { input: { id: channel.id, update: { isSyncEnabled: false } } },
     );
   }
   ```

5. Refresh the read-back with `inventory = await loadInventory()` and require every returned channel to report `isSyncEnabled=false`. Record the `syncedAt` values, wait at least one full sync interval, refresh again with `inventory = await loadInventory()`, and require those timestamps not to advance and no new Gmail messages or calendar events to arrive.
6. Set both provider flags to `false` on the worker and wait for `SUCCESS`.
7. Confirm existing channel sync remains stopped.

Do not use Twenty's **Remove account** action when imported record preservation is required: v2.27.0 deletes the linked emails and events. For an emergency cutoff when Twenty is unavailable, revoke only the individual Google account grant in Google Workspace before disabling the provider flags. Google-side revocation preserves records already imported into Twenty, but an issued access token can remain usable until it expires, so verify channel inactivity rather than treating the flag or revocation alone as proof.

For client-secret rotation, create the replacement in Google Cloud, update the sealed secret on the worker and verify it, update the server and verify it, then revoke the old secret. Do not change the client ID or redirect URI during a secret-only rotation. Reconnect a test mailbox only if Google invalidates its existing grant.
