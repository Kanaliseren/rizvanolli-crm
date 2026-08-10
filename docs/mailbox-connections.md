# Connected iCloud mailboxes

This runbook connects Vlair's user mailboxes to Twenty for automatic communication history. It is separate from `docs/email-delivery.md`, which handles only Twenty invitations and password resets through the private Resend bridge.

## Approved ownership map

| Twenty workspace member | Connected mailbox | Account label in Twenty | Apple credential owner |
| --- | --- | --- | --- |
| Dren Rizvanolli | `dren@vlair.ai` | `Dren - iCloud` | Dren mailbox Apple Account |
| Dren Rizvanolli | `info@vlair.ai` | `Vlair Info - Dren` | Info mailbox Apple Account |
| Nand Rizvanolli | `nand@vlair.ai` | `Nand - iCloud` | Nand mailbox Apple Account |
| Nand Rizvanolli | `info@vlair.ai` | `Vlair Info - Nand` | Info mailbox Apple Account |

`info@vlair.ai` is approved as a real mailbox with its own inbox and credentials, not as a forwarding alias. Twenty v2.27.0 stores IMAP/SMTP accounts per workspace member, so the same real mailbox may be connected separately by Dren and Nand. Its message importer reuses an existing workspace message with the same `headerMessageId`, preventing the two connections from creating duplicate message records.

Create four independent Apple app-specific passwords, one for each row. Give them descriptive labels in the relevant Apple Account, but never record the generated values in this repository. Independent passwords allow one Twenty connection to be revoked without disabling the other shared-mailbox connection.

## Current transport boundary

The live Railway project is on the Hobby plan, which blocks outbound SMTP. Configure IMAP only:

- replies received by iCloud synchronize into Twenty automatically;
- messages sent through Apple Mail synchronize from the iCloud Sent folder;
- composing or sending through the iCloud account from Twenty is not available on the current plan;
- the private Resend bridge must not be used for mailbox sending, campaigns, or cold outreach.

Do not configure iCloud SMTP until a reviewed Railway egress change has passed a non-production connection test. If SMTP later becomes available, Apple's reviewed settings are `smtp.mail.me.com`, port `587`, authentication required, and STARTTLS.

## Apple preparation

For each of the four connection rows:

1. Confirm the mailbox can receive and send in iCloud Mail.
2. Confirm the owning Apple Account has two-factor authentication enabled.
3. Sign in to `account.apple.com` as the credential owner.
4. Open **Sign-In and Security -> App-Specific Passwords**.
5. Generate a password labelled for that one Twenty connection.
6. Keep the password only long enough to paste it into Twenty. Do not send it in chat, store it in a note, or paste it into a terminal.

Changing or resetting an Apple Account password revokes its app-specific passwords. Reconnect the affected Twenty accounts with newly generated per-connection passwords after such a reset.

## Connect each account

The mailbox owner performs these steps while signed in to their own Twenty account at `https://crm.rizvanolli.com`:

1. Go to **Settings -> Accounts**.
2. Select **Add account**, then the IMAP/SMTP/CalDAV option for another provider.
3. Set **Name** to the account label from the ownership table.
4. Set **Email address / Handle** to the connected mailbox address from the table.
5. Configure IMAP only:

   | Field | Value |
   | --- | --- |
   | Host | `imap.mail.me.com` |
   | Port | `993` |
   | Security | `SSL/TLS` |
   | Username | Full mailbox address |
   | Password | The app-specific password for this connection |

6. Leave SMTP and CalDAV unconfigured for this phase.
7. Save the account and wait for the initial folder discovery to finish.
8. Select only Inbox and Sent for synchronization. Exclude Spam, Trash, Drafts, Archive, and personal folders unless a later review approves them.
9. Keep internal-email synchronization disabled.
10. Set contact auto-creation to **messages sent only** during the initial rollout. This captures intentional outreach without creating People from newsletters, spam, or unsolicited inbound mail.
11. Use full email content visibility only for the selected external sales folders. If either personal mailbox contains sensitive non-sales correspondence, use subject and metadata visibility until dedicated sales folders are configured.

Apple documents that some clients may require the owning primary iCloud Mail address rather than the custom-domain address as the authentication username. If the full `@vlair.ai` username fails while the same credentials work in iCloud Mail, keep the Twenty Handle as the `@vlair.ai` address and retry the IMAP Username with the owning primary iCloud Mail address. Do not expose either username or password in logs or support tickets.

Connect and verify the accounts in this order to reduce initial sync load:

1. Dren personal mailbox.
2. Nand personal mailbox.
3. Shared info mailbox under Dren.
4. After that sync finishes, shared info mailbox under Nand.

## Verification

Use controlled test messages that contain no customer data:

1. Send one external test message to each mailbox and confirm it appears once in the corresponding Twenty email timeline.
2. Reply from Apple Mail and confirm the sent reply appears after the next Twenty synchronization.
3. Create or select a test Person with the external sender address and confirm the thread links to that Person.
4. Relate that Person to a disposable test Company and confirm the same thread appears on the Company.
5. For `info@vlair.ai`, confirm both Dren and Nand can select the connected account in their settings and that the shared test thread appears only once in the workspace.
6. Confirm messages in excluded folders do not appear.
7. Confirm internal `@vlair.ai` test messages remain excluded.
8. Confirm no SMTP send action is enabled or attempted on the current Railway plan.

Record only pass/fail results and timestamps in the operational record. Never record message content, addresses beyond the approved mailbox inventory above, or credentials.

## Rollback and recovery

If a connection imports unexpected content, disable its sync immediately in **Settings -> Accounts**, then review folder selection and visibility before re-enabling it. Do not delete imported records in bulk without an explicit target check and approved restore plan.

If authentication fails, revoke only that connection's Apple app-specific password, generate a replacement, and update the connection in Twenty. Removing or rotating one shared-info password must not affect the other member's independently labelled password.

## Reviewed upstream references

- [Twenty v2.27.0 mailbox setup](https://github.com/twentyhq/twenty/blob/twenty/v2.27.0/packages/twenty-docs/user-guide/calendar-emails/overview.mdx)
- [Twenty v2.27.0 member-scoped IMAP account upsert](https://github.com/twentyhq/twenty/blob/twenty/v2.27.0/packages/twenty-server/src/modules/connected-account/services/imap-smtp-caldav-apis.service.ts)
- [Twenty v2.27.0 message de-duplication by header message ID](https://github.com/twentyhq/twenty/blob/twenty/v2.27.0/packages/twenty-server/src/modules/messaging/message-import-manager/services/messaging-message.service.ts)
- [Apple iCloud Mail server settings](https://support.apple.com/102525)
- [Apple app-specific password procedure](https://support.apple.com/102654)
