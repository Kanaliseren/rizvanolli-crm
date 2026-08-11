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

1. In Twenty, go to **Settings → Accounts → Add account → Continue with Google**.
2. Select only the approved Google account and review the consent screen against the scope list above.
3. Start with privacy-preserving settings: metadata-only message visibility, metadata-only calendar visibility, internal-email sync off, contact auto-creation off, and only the required Inbox and Sent folders selected.
4. Keep broader folders and full-content visibility disabled until the workspace owner approves their data exposure.
5. Send a single non-sensitive test message to an external test contact, reply from Gmail, and create one non-sensitive calendar event with that contact.
6. Confirm the outbound message, Gmail reply, and calendar event appear on the expected Twenty record after the sync interval. Twenty's incremental Gmail history sync includes added messages from selected folders, so replies and sent messages are imported without routing through the Resend system-email bridge.
7. Confirm no internal-only mail or unrelated folders were imported and no unexpected People or Companies were auto-created.

## Rollback and rotation

The provider flags control connection availability; they do not disable channels already stored in Twenty. To stop sync while preserving imported CRM records:

1. Inventory every Google connected account in **Settings → Accounts**.
2. Open each account and disable its Email and Calendar synchronization. Confirm the underlying message and calendar channels report `isSyncEnabled=false` before continuing.
3. Wait at least one full sync interval and confirm the channels' last-synced timestamps do not advance and no new Gmail messages or calendar events arrive.
4. Set `MESSAGING_PROVIDER_GMAIL_ENABLED=false` and `CALENDAR_PROVIDER_GOOGLE_ENABLED=false` on the worker, wait for `SUCCESS`, then repeat on the server and wait for `SUCCESS`.
5. Confirm the Google option no longer appears under **Add account** and existing channel sync remains stopped.

For an emergency cutoff when Twenty is unavailable, revoke the individual account grant in Google Workspace before disabling the provider flags. Revocation prevents token refresh but an issued access token can remain usable until it expires, so verify channel inactivity rather than treating the flag or revocation alone as proof. Disconnecting or revoking an account does not delete records already imported into Twenty.

For client-secret rotation, create the replacement in Google Cloud, update the sealed secret on the worker and verify it, update the server and verify it, then revoke the old secret. Do not change the client ID or redirect URI during a secret-only rotation. Reconnect a test mailbox only if Google invalidates its existing grant.
