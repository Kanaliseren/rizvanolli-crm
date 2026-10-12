# Gmail and Google Calendar connection

This runbook enables Twenty v2.46.0 connected accounts for Gmail and Google Calendar on `https://crm.rizvanolli.com`. It does not enable Google SSO. System email continues to use the private Resend bridge; connected Gmail accounts are user-owned mailboxes for sync and user-authorized sending.

The pinned server and worker images carry a narrow runtime patch for outbound Gmail messages. Twenty sends pre-composed MIME through `users.messages.send`, so Gmail does not apply the signature that its web composer normally inserts. The patch reads the authenticated account's matching `users.settings.sendAs` resource, uses its configured display name for the `From` header, and appends its HTML signature to both the HTML and plain-text alternatives before sending or creating a draft. The existing `gmail.readonly` scope authorizes this read; no additional OAuth grant is required. Image builds fail closed if the pinned upstream output no longer matches the reviewed patch target.

## Reviewed behavior and access

Twenty uses one server-wide Google OAuth web client. Each workspace member grants that client access to their own Google account. The tagged v2.46.0 strategy uses `AUTH_GOOGLE_APIS_CALLBACK_URL` for the connected-account flow and requests these scopes unconditionally:

- `email`
- `profile`
- `https://www.googleapis.com/auth/gmail.readonly`
- `https://www.googleapis.com/auth/calendar.events`
- `https://www.googleapis.com/auth/profile.emails.read`
- `https://www.googleapis.com/auth/gmail.send`
- `https://www.googleapis.com/auth/gmail.compose`

Evidence: Twenty's tagged [`get-google-apis-oauth-scopes.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.46.0/packages/twenty-server/src/engine/core-modules/auth/utils/get-google-apis-oauth-scopes.ts) and [`google-apis-oauth-common.auth.strategy.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.46.0/packages/twenty-server/src/engine/core-modules/auth/strategies/google-apis-oauth-common.auth.strategy.ts).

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

## Google push preparation

Twenty v2.46.0 supports provider push notifications on top of its polling recovery path. The single feature flag covers both Gmail and Google Calendar: Gmail uses Google Cloud Pub/Sub, while Calendar creates a direct watch on Twenty's public callback. Do not change the hard-coded five-minute list-fetch schedules or maintain a custom Twenty image for one-minute polling.

Prepare Gmail Pub/Sub in the same dedicated Google Cloud project as the OAuth client:

1. Enable the **Cloud Pub/Sub API**.
2. Create a topic named `twenty-gmail-notifications`. Its fully qualified name will be `projects/<project-id>/topics/twenty-gmail-notifications`.
3. On that topic, grant **Pub/Sub Publisher** (`roles/pubsub.publisher`) to Google's Gmail publishing identity `gmail-api-push@system.gserviceaccount.com`. If domain-restricted sharing blocks this Google-managed identity, add the narrow documented policy exception rather than weakening the organisation policy globally.
4. Create a dedicated user-managed service account named `twenty-gmail-push`. Do not grant it project-wide application roles; it exists only to identify authenticated push requests.
5. Allow the Google-managed Pub/Sub service agent `service-<project-number>@gcp-sa-pubsub.iam.gserviceaccount.com` to mint OIDC tokens for `twenty-gmail-push` by granting **Service Account Token Creator** (`roles/iam.serviceAccountTokenCreator`) on that user-managed service account. The operator creating the subscription also needs `iam.serviceAccounts.actAs` on it.
6. Create a subscription named `twenty-gmail-webhook` on the topic with **Push** delivery and these exact settings:

   | Setting | Value |
   | --- | --- |
   | Endpoint URL | `https://crm.rizvanolli.com/webhooks/google/messaging` |
   | Enable authentication | Yes |
   | Service account | The dedicated `twenty-gmail-push` service account |
   | Audience | `https://crm.rizvanolli.com/webhooks/google/messaging` |
   | Payload unwrapping | Disabled |

7. Record the fully qualified topic name and the dedicated service-account email in the approved out-of-band change record. They are configuration identifiers, not credentials, but do not substitute the Gmail publishing identity or the Pub/Sub service agent for the dedicated push-auth service account.

The authenticated push subscription is mandatory. Twenty verifies the Google-signed OIDC token's signature, exact audience, `email_verified=true`, and exact service-account email before accepting a Gmail notification. Google requires `gmail-api-push@system.gserviceaccount.com` to publish to the topic, and a successful Gmail watch sends an immediate notification. Keep the subscription's standard Pub/Sub message envelope because Twenty reads the base64-encoded Gmail notification from `message.data`.

References: Google's [Gmail push guide](https://developers.google.com/workspace/gmail/api/guides/push), [authenticated Pub/Sub push guide](https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions), and Twenty's tagged [Gmail notification verifier](https://github.com/twentyhq/twenty/blob/twenty/v2.46.0/packages/twenty-server/src/modules/connected-account-sync-webhooks/drivers/google/google-messaging-notification.handler.ts).

## Approved account and Workspace access

Production has two approved connected Google Workspace mailboxes: Nand's and Dren's. Each exact address is supplied and approved through the out-of-band change record; do not store personal addresses in this repository. Before rollout or reconnection, confirm both exact accounts are active in the same Google Workspace organisation as the Cloud project and have Gmail and Google Calendar services enabled.

An Internal OAuth audience limits who can start consent, but Google Workspace API Controls can still block high-risk Gmail scopes. After creating the OAuth client and before connecting Twenty:

1. In Google Admin, go to **Security → Access and data control → API controls → Manage Third-Party App Access**.
2. Locate the app by its OAuth client ID and configure **Specific Google data** access for the exact scopes in this runbook.
3. Apply the rule only to the smallest existing organisational unit or access group containing both approved mailbox owners. Do not grant the client trusted access across the whole organisation. If no suitably narrow unit or group exists, stop and create a dedicated access group through a reviewed admin change.
4. Confirm each approved mailbox owner can authorize the listed scopes with their exact approved account and that an unrelated Workspace account cannot use this client.

Twenty does not implement a mailbox-email allowlist for this provider. Its authenticated callback accepts the Google profile returned for the workspace member who started the flow. For each owner, apply the same rule: Canonicalize the approved target mailbox and returned handle with `trim().toLowerCase()` and require exact equality before enabling that owner's channels or starting initial sync. Apply this invariant to every approved current or future mailbox, and remove any mismatched account before it can sync.

## Railway rollout

Production configuration is environment-only (`IS_CONFIG_VARIABLES_IN_DB_ENABLED=false`), so the Admin Panel must remain read-only for these values.

1. Confirm this runbook and the `docs/environment.md` inventory have been reviewed and merged.
2. Confirm the server domain is active and the callback returns an application response rather than a Railway routing error.
3. Set the six reviewed Google variables from `docs/environment.md` on the worker first. Set the secret through stdin or the Railway dashboard so it never appears in command history or output.
4. Wait for the worker deployment to reach `SUCCESS`; confirm one healthy replica and no Google configuration errors in bounded logs.
5. Apply the identical six variables to the server.
6. Wait for the server deployment to reach `SUCCESS`; verify `GET /healthz`, the public domain, and the Admin Panel's read-only Google values.
7. Confirm the Google account option appears at **Settings → Accounts → Add account**. Do not enable `AUTH_GOOGLE_ENABLED` or change login behavior.

## Push-subscription rollout

Run this only after the Google push preparation is complete and this runbook change is reviewed and merged. With database-backed configuration disabled, apply the three push variables from `docs/environment.md` identically to worker and server.

1. Confirm `POST https://crm.rizvanolli.com/webhooks/google/messaging` reaches Twenty. An unauthenticated probe must be rejected by the application; a Railway routing error or success response is a stop condition.
2. Set the fully qualified topic, dedicated push-auth service-account email, and `IS_CONNECTED_ACCOUNT_WEBHOOK_SUBSCRIPTION_ENABLED=true` on the worker in one Railway variable change.
3. Wait for the worker deployment to reach `SUCCESS`; require one healthy replica and no webhook-subscription configuration errors in bounded logs.
4. Apply the identical three variables to the server in one Railway variable change.
5. Wait for the server deployment to reach `SUCCESS`; require one healthy replica and verify `GET /healthz` succeeds.
6. For channels created after the flag is enabled, connect the approved Google account normally. Twenty creates Gmail and primary-calendar subscriptions after the first ordinary sync.
7. For an existing connected account, inventory the workspace's connected-account providers and require every eligible account to be Google. Stop if any Microsoft account exists: the upstream command supports Google and Microsoft but has no provider filter. Resolve the single approved workspace ID from the operator inventory, then run the backfill against only that workspace in dry-run mode:

   ```sh
   yarn command:prod connected-account:create-webhook-subscription \
     --workspace-id <approved-workspace-id> \
     --dry-run
   ```

   Review the eligible messaging/calendar counts against the Google-only inventory. Then rerun the same workspace-scoped command without `--dry-run`. The command queues eligible channels with two-second staggering and skips channels already marked active; do not rerun it while the first batch is still being processed.
8. Verify bounded server and worker logs show successful Gmail and Calendar subscription creation with no signature, audience, IAM, or provider errors. Do not print OAuth tokens, message bodies, connected-account handles, or workspace IDs into the change record.
9. Send one non-sensitive Gmail test message and create one non-sensitive primary-calendar event. Record provider-change-to-Twenty latency, and verify each record appears without waiting for the normal five-minute discovery window.
10. Confirm the Gmail push subscription has acknowledged delivery and no growing unacknowledged-message backlog. Keep the five-minute schedules: Twenty skips healthy webhook-backed channels and uses polling after a one-hour stale threshold as recovery.

Gmail normally notifies within seconds, but notification delivery can be delayed or dropped and Twenty's import stage can add up to about one minute. This is near-real-time rather than a strict real-time guarantee. Gmail watches expire within seven days and Calendar watches use a seven-day TTL; Twenty renews them hourly within its renewal window while this feature remains enabled.

## Push rollback

Before the backfill or any new channel creates an active subscription, rollback is reversible: set `IS_CONNECTED_ACCOUNT_WEBHOOK_SUBSCRIPTION_ENABLED=false` on the server and worker, wait for both deployments to reach `SUCCESS`, and remove the two Pub/Sub identifier variables. Delete only `twenty-gmail-webhook` if the Google resources are no longer needed.

After a channel has an active subscription, Twenty v2.46.0 has no supported non-destructive switch back to polling-only operation. The feature flag gates initial subscription creation, but the server always registers the hourly renewal cron and the renewal jobs do not check the flag. Disabling the flag alone therefore does not stop existing Gmail or Calendar watches from renewing. Do not claim rollback success based only on the environment variable.

For an emergency cutoff that preserves imported CRM records:

1. Delete only the `twenty-gmail-webhook` Pub/Sub subscription to stop Gmail delivery. Preserve the topic until the incident is resolved.
2. Revoke the individual connected Google account's OAuth grant in Google Workspace. This prevents token refresh, so Twenty cannot renew provider watches or fetch new data after the already-issued access token expires. Do not use Twenty's **Remove account** action because it deletes linked emails and events.
3. Set `IS_CONNECTED_ACCOUNT_WEBHOOK_SUBSCRIPTION_ENABLED=false` on the server and wait for `SUCCESS`, then on the worker and wait for `SUCCESS`. This prevents new channels from creating subscriptions but is not the mechanism that stops active ones.
4. Account for the issued access token remaining usable until its expiry. Then verify the connected account becomes authentication-failed, subscription renewals fail closed, `syncedAt` no longer advances, and no new Gmail messages or Calendar events arrive. Existing Calendar callbacks can continue until their seven-day TTL expires, but provider fetches must fail after the access token can no longer be refreshed.

This emergency cutoff also stops polling. Restoring polling-only sync while retaining the connected account and imported records requires an upstream-supported subscription-stop/status-transition command or a separately reviewed database maintenance procedure; neither is part of this rollout. Treat that limitation as a production approval gate before executing the backfill.

## Initial account connection

Connect each approved mailbox owner separately, currently Nand and Dren. Before any future mailbox owner connects, disclose and obtain approval that Twenty stores the synchronized subject and body and that, after the required workspace announcement and `Everything` visibility setting, every workspace member can read that full content through Inbox. Supply each exact approved address out of band; never add it to this repository.

1. Before starting OAuth, acknowledge that metadata visibility is not data minimisation: Twenty v2.46.0 imports and stores full message subjects/bodies and calendar event details. For this workspace, each approved message channel is set to `Everything` only in email-inbox rollout Phase 3, after the owner announcement, and the synchronized subject and body then become readable workspace-wide through the read-only Inbox. Calendar visibility remains a separate setting.
2. In Twenty, go to **Settings → Accounts → Add account → Continue with Google**.
3. Select only that owner's approved Google account and review the consent screen against the scope list above.
4. Canonicalize the returned connected-account handle and that owner's approved target mailbox with `trim().toLowerCase()` and require exact equality before allowing initial sync.
5. Before the Phase 3 announcement, do not change message visibility to `Everything`. After the announcement, each mailbox owner must set message visibility to `Everything`. Keep calendar visibility metadata-only, internal-email sync off, contact auto-creation off, and only the required Inbox and Sent folders selected. Broader folders require separate approval.
6. Send a single non-sensitive test message to an external test contact, reply from Gmail, and create one non-sensitive calendar event with that contact.
7. Confirm the outbound message, Gmail reply, and calendar event appear on the expected Twenty record after the sync interval. Twenty's incremental Gmail history sync includes added messages from selected folders, so replies and sent messages are imported without routing through the Resend system-email bridge.
8. Confirm no internal-only mail or unrelated folders were imported and no unexpected People or Companies were auto-created.
9. Repeat the exact-account and acceptance procedure for every approved mailbox owner. Do not infer approval for one owner from another owner's successful connection.

## Rollback and rotation

The provider flags control connection availability; they do not disable channels already stored in Twenty. To stop sync while preserving imported CRM records:

1. Set `MESSAGING_PROVIDER_GMAIL_ENABLED=false` and `CALENDAR_PROVIDER_GOOGLE_ENABLED=false` on the server first, then wait for `SUCCESS` and confirm **Add account** no longer offers Google. This closes the connection race before channel shutdown.
2. Sign in to Twenty as the connected-account owner and open the browser developer console on `https://crm.rizvanolli.com`. The v2.46.0 settings UI has no synchronization toggle, so use the authenticated metadata API below. It inventories only the signed-in member's own channels; every current connected-account owner must perform this per-owner procedure.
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

Do not use Twenty's **Remove account** action when imported record preservation is required: v2.46.0 deletes the linked emails and events. For an emergency cutoff when Twenty is unavailable, revoke only the individual Google account grant in Google Workspace before disabling the provider flags. Google-side revocation preserves records already imported into Twenty, but an issued access token can remain usable until it expires, so verify channel inactivity rather than treating the flag or revocation alone as proof.

For client-secret rotation, create the replacement in Google Cloud, update the sealed secret on the worker and verify it, update the server and verify it, then revoke the old secret. Do not change the client ID or redirect URI during a secret-only rotation. Reconnect a test mailbox only if Google invalidates its existing grant.
