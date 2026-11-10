# Workspace email inbox

The private `email-inbox-connector` projects Twenty's internal messaging records into a custom `Email` object and an Inbox sidebar view. It is a one-way, read-only-for-members workspace replica: the connector never sends mail, changes source messages, reads message channels, or exposes a public endpoint.

The approved implementation is governed by [Kanaliseren/rizvanolli-crm#41](https://github.com/Kanaliseren/rizvanolli-crm/issues/41), the approved email-inbox integration issue. Owner sign-off for workspace-wide full-content visibility was granted on 2026-08-17. Do not add message content, mailbox addresses, handles, API keys, Redis credentials, or screenshots containing personal data to the issue or repository.

## Deployment shape and ownership

- One Railway replica in Amsterdam, with no public domain or TCP proxy.
- Twenty `message`, `messageThread`, `messageParticipant`, and `messageChannelMessageAssociation` records are the source. `messageChannel` is unavailable to API keys and is never required.
- The connector reads the source through a dedicated least-privilege API key and writes only the custom `Email` object. Twenty source messages remain canonical; `Email` is a rebuildable one-way replica.
- PostgreSQL stores the live `Email` replicas. Redis stores only the incremental cursor, retry counters, metadata-only quarantine entries, refresh markers, completeness state, and deletion-sweep nonces. Message subjects, bodies, participant handles, and display names never enter Redis.
- The Inbox is a native Twenty list view, newest first. Members can read records but cannot update, soft-delete, or destroy them. The system-managed Admin role retains full record powers because Twenty does not permit an override on that role.
- The Resend email bridge handles Twenty system email and is not a connected message channel. The connector never sends, drafts, replies to, or forwards email.

`/healthz` reports process liveness. With `EMAIL_SYNC_ENABLED=false` the process reads and writes nothing, so `/readyz` reports ready with the staged reason; that is exactly the state Phase 3 step 3 deploys and gates on. Once synchronization is enabled, `/readyz` requires valid configuration, Redis availability, a usable Twenty API/schema, no active sequential poison-message stall, and no quarantine or single-use reconciliation state requiring operator action. Source, API, permission, or messaging-schema faults fail closed: the connector stops its poll and schedule timers, `/readyz` degrades with the opaque fault category, no further record is written or destroyed, and deletion reconciliation cannot interpret a failed source crawl as an absent message. Clearing a halt requires an operator: fix the cause, then redeploy or restart the service.

## Projection and schema invariants

The primary provisioning path is `apps/twenty-email-inbox`, using `twenty-sdk`. Phase 1 selected the app path for the object, fields, unique index, Inbox view, descending sort, and sidebar entry; `scripts/email-inbox-metadata.ts` remains the documented equivalent fallback if a future self-hosted app install cannot establish the same metadata. Run the fallback through its own pinned toolchain (`cd scripts && npm ci && npm run email-inbox-metadata -- --dry-run` first), never through a bare `npx tsx`. Repository verification builds the app manifest and typechecks the fallback package on every run, so both paths stay shippable. Since Twenty 2.52 the CLI is the separate `twenty` package (pinned beside the SDKs); it loads the app's own `typescript`, which must keep the JavaScript compiler API (TypeScript 6.x, not the native TypeScript 7), and `twenty app build`/`apply` require a non-empty `yarn.lock`. Dependabot ignores `typescript` >=7 for this app (`.github/dependabot.yml`) until the `twenty` CLI supports TypeScript 7. Repository verification satisfies that offline with a placeholder lockfile in a scratch copy. Before any real `twenty app apply`, generate a genuine Yarn lockfile for the app in a reviewed change; never apply from the verification copy. The connector is identical under both paths. Do not mix paths or accept a partially provisioned schema.

The custom object is `inboxEmail` / `inboxEmails`, labelled Email/Emails. Its contract is:

| Field | Contract |
| --- | --- |
| `name` | Subject and record label; use `(no subject)` when empty |
| `body` | Plain-text `message.text`, truncated at `BODY_MAX_BYTES` with a marker |
| `direction` | `OUTGOING` when any complete current association is outgoing, otherwise `INCOMING`; always recomputed |
| `fromHandle`, `fromName`, `recipients` | Flattened current participant projection |
| `teamMembers` | Deduplicated participant handles whose `workspaceMemberId` is set; involvement hint, not proof of channel ownership |
| `receivedAt` | Source message timestamp and default descending sort key |
| `person`, `company` | Counterparty links, with paired inverse `inboxEmails` fields on Person and Company |
| `sourceMessageId` | Source UUID protected by a dedicated unique index; the idempotency key |
| `sourceThreadId` | Source thread UUID |
| `sourceCursor` | Diagnostic maximum association timestamp; Redis remains authoritative |

Attachments, HTML bodies, headers, drafts, and campaign messages are excluded. Person links may appear later because Twenty back-fills participant matches; the nightly and weekly re-projection passes repair all derived fields. Direction uses the complete current association set and may change from `OUTGOING` to `INCOMING` after an association is removed.

Phase 1 full-content result: with the dedicated connector-role API key and a channel set to `Everything`, the core API returned the full message subject and plain-text body required by the projection. Channel metadata remained unavailable to the API key, as expected. This is a pinned hard gate: after any upgrade or provider change, stop if subject or body is redacted, missing unexpectedly, or schema-incompatible; do not enable synchronization or attempt a partial-content replica.

## Cursor, idempotency, retry, quarantine, and reconciliation

Redis holds a cursor shaped as `{ ts, doneIdsAtTs }`. Association queries use `createdAt >= ts`; IDs already completed at the exact timestamp are skipped. When the timestamp advances, the ID set resets. This preserves same-millisecond bulk imports without skipping or permanently replaying records. An absent cursor starts at epoch, and a full rescan is safe.

Each sequential page contains at most `PAGE_SIZE=60` associations. The connector bulk-fetches the messages, participants, and complete association sets for those message IDs, paginating every query to exhaustion, and then writes new replicas with batched creates. It never performs a per-message request loop: a page of new mail costs the bulk joins plus a couple of mutations. If a batched write fails — including on a server without the plural create mutation — the batch falls back to single-record creates, which carry the unchanged retry, twin-repair, and quarantine contract; the cursor never advances past a record whose write did not land. A repeated or missing association page cursor is treated as a server-side pagination fault and fails closed rather than looping. `THROTTLE_RPM=30` reserves headroom within Twenty v2.35.0's workspace-wide 100-request-per-minute limit.

Before every write, the connector looks up at most two live `Email` records by exact `sourceMessageId`: zero creates, one updates only changed projected fields, and two writes nothing and raises an opaque reconciliation error. The unique index is authoritative. A unique violation with no live match means a soft-deleted twin exists; the connector includes deleted records in the repair lookup, destroys the twin, and recreates the live replica. The connector is not granted soft-delete permission and must never produce that state itself.

A failed source message retries up to 12 times with bounded exponential backoff. The cursor does not advance past it until it succeeds or reaches 12 attempts or `QUARANTINE_AFTER_MS=21600000` wall-clock time, whichever comes first. Quarantine stores only the opaque source ID, category, attempt count, and timestamps. A quarantined ID no longer blocks later pages, but `/readyz` remains degraded until an operator retries or discards it.

Operate quarantine only from a private connector shell. The admin CLI needs `REDIS_URL` but not `EMAIL_SYNC_ENABLED=true`, so every command below is available while synchronization is paused, which is how post-restore recovery is meant to be run:

```bash
npm run admin -- list
npm run admin -- retry <opaque-message-id>
npm run admin -- discard <opaque-message-id>
npm run admin -- reset-cursor
npm run admin -- reproject-all
```

`list` must never print subject, body, handles, names, or recipient data. `retry` removes the selected metadata entry and makes the source message eligible for projection again. `discard` acknowledges that the replica will remain absent while the source survives; the completeness calculation must treat the acknowledged quarantine as an explained deficit rather than trigger a rescan loop. `reset-cursor` starts the incremental crawl from epoch without deleting replicas. `reproject-all` refreshes every derived field and association-derived direction.

The refresh and deletion contracts are independent:

- Nightly, re-project all records within `REFRESH_WINDOW_DAYS=90`; weekly, re-project all records regardless of age.
- Daily, perform two complete source-message ID crawls at least 10 minutes apart. The two crawls run as separate scheduled jobs, so the gap between them never suspends ingest. Both must finish pagination cleanly. An `Email` record is an orphan only when its source is absent from both crawls. A restart during the gap simply abandons the sweep until the next day; it never deletes on a single crawl.
- With `RETAIN_ORPHANS=false`, destroy confirmed orphans so the live database does not retain readable shadow copies. Backups may retain previously captured content until their documented retention expires.
- Abort when the proposed destroy set exceeds `DELETE_GUARD_PCT=20`. Source-read, pagination, API, or schema errors always abort the sweep.
- The same daily process compares expected non-draft, non-campaign source count, minus quarantined IDs, with live replicas. An unexplained deficit schedules an epoch rescan at most once per day; this is the completeness check that repairs missing replicas after cursor drift or a PostgreSQL restore.

Logs contain opaque IDs, counts, timings, and error categories only. No message content or participant identity enters logs or Redis.

## Roles, API key, and access

Role labels are not stable selectors. Use exact role UUIDs and stop if the live inventory differs. This production inventory was read on 2026-08-18; add the generated connector-role UUID and, on the app path, the installed app-default-role UUID to the approved change record before Phase 3.

| Role | UUID pin | Required Email outcome |
| --- | --- | --- |
| Admin | `3def78ce-c5c6-4835-933e-ab7a915b4d88` | System-managed; full record powers remain and are accepted |
| Member | `f2e51488-5ee6-4abb-b043-92933134ad9b` | Read only: read yes; update, soft-delete, and destroy no |
| Last contact default function role | `de2ed7c0-e59b-4979-a538-a2ee3cf00f99` | Intended full deny (no human was assigned at provisioning), but v2.35.0 still rejects override mutations on application-owned roles with `ROLE_BELONGS_TO_ANOTHER_APPLICATION`, so no override exists. Verified assigned to no member, API key, or agent on 2026-08-18. This role must never be assigned to any principal while it lacks the Email override; recheck at every Twenty upgrade |
| Easybell Call Connector | `167f26b3-c4e5-494f-8197-6cf12a6a9a7e` | Its global record flags are false; verify no Email access |
| Easybell call Connector | `15e21932-fb4b-41a1-b946-259af06ff7e4` | Full deny on Email, including read; preserve every existing restrictive override |
| Email Inbox Connector | Generated in Phase 2 and pinned in the approved change record before key creation | Read message, messageThread, messageParticipant, messageChannelMessageAssociation, and Person; read/create/update/destroy Email; no soft-delete, other writes, settings, metadata, workflows, tools, user assignment, or agent assignment |
| Email Inbox app default role | Generated by app install and pinned in the approved change record; absent on fallback path | Every global record flag false, no Email override, assigned to nobody |

Twenty allows one role per member; assigning a role replaces the previous role. Inventory current assignments before deciding the Last contact role outcome. Every role created in the future must receive an explicit Email override before it can be assigned or used. This is a standing access-control rule, not a one-time rollout task.

Application-owned roles are an exception the platform imposes: Twenty v2.35.0 still rejects `upsert_object_permissions` on a role owned by another application (`ROLE_BELONGS_TO_ANOTHER_APPLICATION`), so such roles cannot receive the Email override from outside their owning app. The rule for them is stricter: an application-owned role without the Email override must never be assigned to any member, API key, or agent, and each Twenty upgrade must recheck both the assignment inventory and whether the platform has gained a way to apply the override.

The Email Inbox Connector API key belongs only to its dedicated role. Seal it as `TWENTY_API_KEY` in Railway through the dashboard or stdin, never command-line output. Do not reuse an administrator, Easybell, automation, or human key.

### Full-replacement override procedure

Twenty's `upsert_object_permissions` replaces the role's complete per-object override array. Sending only the Email entry can delete existing restrictions and widen access. For each editable role, addressed by UUID:

1. Read the role and save its complete current `objectPermissions` array in the private change session. Do not paste it into an issue when object names or operational context are sensitive.
2. Resolve the production Email object metadata UUID. Stop on zero or multiple matches.
3. Append or replace exactly one Email override while preserving every other entry byte-for-byte in meaning.
4. Submit the complete array, not a patch and not only the Email entry. Never grant write without read.
5. Read the role again. Verify the Email outcome and compare every pre-existing override and global flag with the pre-change inventory.
6. Stop and restore the reviewed complete array if any prior override disappeared or changed. Do not enable the connector until every editable role passes.

Apply overrides immediately after the object exists and before any `Email` records or connector key exist. Remove overrides only after the object is gone during a full rollback.

## Channel inventory

Production has exactly two approved connected message channels: Nand's Google Workspace mailbox and Dren's Google Workspace mailbox. Each exact address is supplied and approved out of band; no personal address belongs in this repository. Owner approval for both channels was recorded on 2026-08-18.

The Resend system-email bridge is not a message channel and does not enter the Inbox. Each current channel owner must set their own message visibility to `Everything` after the workspace announcement because the channel mutation is owner-scoped. Any future mailbox owner must receive the disclosure in `docs/google-connection.md` and explicit approval before connection: full synced subject and body content becomes readable by every workspace member through Inbox.

## Rollout

### Phase 0 — governance and preparation

1. Approve issue #41 with source ownership, one-way direction, `sourceMessageId` idempotency, retry/quarantine/reconciliation, PII, access, retention, monitoring, and recovery. Record the 2026-08-17 owner sign-off.
2. Record the two-channel inventory and 2026-08-18 approval out of band. Confirm the Resend bridge is excluded.
3. Merge this runbook and the Google visibility/onboarding amendment before changing production.
4. Prepare the dedicated role, key, Railway private service, Redis reference, access overrides, member announcement, controlled mail, and rollback authorization. Do not apply them yet.

### Phase 1 — staging hard gates

1. On a disposable instance running the production-pinned Twenty image with fake mail, install the app and verify its default role, object, fields, inverse relations, unique index, view, descending sort, and sidebar item. The recorded decision for this implementation is the app path; retain the metadata script only as an equivalent fallback.
2. With the real connector-role shape, prove full subject/body reads when channel visibility is `Everything`. The recorded result is pass. Stop for redesign if this ever fails.
3. Exercise every editable role, write-without-read rejection, connector scoping, app-default global denies, and the read-modify-write full-replacement procedure without losing any prior override.
4. Exercise empty-cursor backfill, same-timestamp cursor groups, paginated bulk joins, late associations, direction downgrade, soft-deleted-twin repair, bounded retry, quarantine and CLI recovery, two-crawl deletion, guard trip, single-use force nonce, deficit rescan, Redis-loss rescan, and the 30-RPM budget.
5. Require unit tests, typecheck, build, audit, and repository verification to pass before production provisioning.

### Phase 1 execution record — 2026-08-18

Executed on a disposable Railway project (`email-inbox-staging-disposable`, deleted after the run) running the production-pinned Twenty v2.31.1 image against PostgreSQL 16.15, because the operator host had no container runtime for the originally planned local docker-compose. Seeded fake mail via SQL: 30 syncable messages plus one draft and one campaign message, two channels at different visibility levels, a five-association same-timestamp batch.

1. **App install: pass; primary path = app.** `twenty apply` created the full manifest idempotently; `defineView` carried the `receivedAt DESC` sort; the app default role installed with every global flag false and no assignment. The metadata fallback script, dry-run against the app-provisioned end state, reported equivalence with one cosmetic diff (advisory `isUnique` field flag; the enforced unique index is identical).
2. **Full-content read: pass.** With the real connector role: `METADATA` redacts subject and body, `SUBJECT` returns subject only, `SHARE_EVERYTHING` returns both byte-identical to source. `messageChannel` is unreachable by API key, as designed around.
3. **Role model: pass, with one accepted server limitation.** Full-replacement override semantics, read-modify-write preservation, member read-only outcomes, and write-without-read rejection all verified. **Accepted limitation:** Twenty v2.31.1 did not enforce object-level role permissions on writes to internal messaging objects, so the connector key could technically write and destroy source `message` records despite read-only grants; regular objects denied correctly. The owner accepted this on 2026-08-18 (recorded in issue #41) on the basis that the connector issues no source writes by design, the key exists only sealed in Railway, and source mail remains recoverable from Gmail and database backups. The upstream report [twentyhq/twenty#24309](https://github.com/twentyhq/twenty/issues/24309) remains open, and v2.35.0 still returns before operation-permission checks for non-workspace-member system objects. The acceptance therefore remains in force and must be revisited at every Twenty upgrade until the enforcement gap is closed.
4. **Connector end-to-end: pass (12 of 12 scenarios).** Backfill, incremental tick, same-timestamp cursor group, late-association merge, direction downgrade via `reproject-all`, soft-deleted-twin repair, transient-fault retry into wall-clock-bounded quarantine with CLI recovery, two-crawl deletion, delete-guard trip, single-use force nonce with `/readyz` degradation on reuse, deficit rescan with once-per-day rate limit and quarantine-explained suppression, Redis-loss epoch rescan with zero duplicates, and a measured 11.4 req/min backfill peak against the 30-RPM budget. Two defects found and fixed during the run, both covered by regression tests: the live server's duplicate-entry error shape was misclassified as a fatal fault (blocking twin repair and halting sync), and field redaction sentinels could have been replicated as content (now a fail-closed `content_redacted` halt).

### Phase 2 — production provisioning

1. Merge the reviewed implementation before any production mutation.
2. Create the Railway service with root `/services/email-inbox-connector`, config path `/services/email-inbox-connector/railway.json`, one Amsterdam replica, private networking only, no domain or TCP proxy, and `EMAIL_SYNC_ENABLED=false`. Inspect the resolved root and config path before deploying.
3. Install the app. Read back the full schema, unique index, inverse relations, Inbox view/sort/sidebar item, and app-default role. If any app invariant fails, uninstall the incomplete app and use only the reviewed metadata fallback.
4. Apply every editable role override by exact UUID using the complete-array read-modify-write procedure. Verify a non-admin Member can read but cannot update, soft-delete, or destroy before any Email records exist.
5. Create the dedicated Email Inbox Connector role, pin its UUID in the private change record, create its API key, and seal the key and Redis reference into Railway. Confirm the role has no channel, settings, metadata, workflow, or unrelated object access.

### Phase 3 — production enablement

1. The owner announces workspace-wide full-content Inbox visibility to every member before any channel visibility change.
2. Nand and Dren each set their own approved message channel visibility to `Everything`; read back both owner-scoped channel settings.
3. Deploy with `EMAIL_SYNC_ENABLED=false`; require Railway `SUCCESS`, `/healthz`, and a ready `/readyz` reporting the staged, disabled reason.
4. Set `EMAIL_SYNC_ENABLED=true`. Watch privacy-safe counts, API headroom, Redis health, and backfill from the empty cursor.
5. Require the completeness count to equal non-draft, non-campaign source messages minus quarantined IDs. Sample ten messages across both owners, directions, and date extremes; verify projection and Person/Company links without copying content into the change record.
6. Send one non-sensitive external test message and reply. Require both records in Inbox within approximately two minutes and no content in Redis or logs.
7. Complete the normal observation window before closing rollout.

## Recovery, reconciliation authorization, and rollback

### Pause and ordinary recovery

Set `EMAIL_SYNC_ENABLED=false` to stop source reads and Email writes. Existing replicas remain readable. Revoke `TWENTY_API_KEY` for an immediate CRM-side cutoff. A pause is not deletion and does not change channel visibility or Gmail synchronization.

After any PostgreSQL PITR or snapshot restore, keep sync paused — the `REDIS_URL` reference variable stays in place while `EMAIL_SYNC_ENABLED=false`, which is what makes this runnable — and run this from the private connector context:

```bash
npm run admin -- reset-cursor
```

Then enable synchronization and require the completeness check and epoch rescan to finish. A stale Redis cursor can point beyond the restored PostgreSQL state; Redis is non-canonical and must not suppress rebuilding missing Email replicas.

Redis loss does not lose canonical source mail or live PostgreSQL replicas. It removes cursor, retry, quarantine, sweep, and used-nonce metadata, so the connector safely rescans from epoch. Before restarting after any Redis loss, verify `FORCE_RECONCILE` is unset. If it is present, remove it and deploy the removal before the connector can crawl; the lost used-nonce marker must never permit an old authorization to execute again.

### Guarded mass deletion

Use `FORCE_RECONCILE` only for an intentionally reviewed source deletion, such as removal of a connected account whose messages are confirmed gone from Twenty:

1. Keep sync paused. Confirm both full source crawls completed cleanly, identify the approved source-side deletion, compare counts, and obtain explicit mass-deletion authorization.
2. Set a new non-secret, single-use nonce such as `<YYYY-MM-DD>-<approved-change-id>`. Do not include mailbox addresses or message IDs.
3. Enable the connector for exactly one guarded sweep. Require the nonce to be recorded as used in Redis and the intended count-only destroy result to match the approval.
4. The connector must refuse nonce reuse and degrade `/readyz` until the variable is removed.
5. Remove `FORCE_RECONCILE`, redeploy, and verify normal readiness. It is normally unset and is never a standing bypass.

Never use force authorization to work around a source/API/schema error, an incomplete crawl, an unexplained deficit, or Redis loss.

### Poison-message quarantine

Use `npm run admin -- list` to inspect metadata-only entries. Diagnose the error category against a non-production reproduction without printing content. Use `retry <id>` only after the cause is fixed and source uniqueness is intact. Use `discard <id>` only with an explicit decision to accept a missing live replica; quarantine remains visible operationally and explains the completeness deficit. A growing quarantine, repeated six-hour stalls, or a source schema category is an incident and keeps `/readyz` degraded.

### Full rollback

Order is a security invariant:

1. Set `EMAIL_SYNC_ENABLED=false` and verify no sync or sweep is running.
2. Revoke the dedicated API key and preserve count-only incident evidence.
3. Obtain a separately reviewed decision authorizing permanent removal of the live Email replicas and metadata. Source messages remain untouched.
4. Destroy the Email records and verify zero live or soft-deleted replicas. On the app path, then uninstall the app as the single owner of the Email object, unique index, Inbox view/sidebar item, and Person/Company inverse fields; verify all are gone. On the metadata fallback path, remove the view/sidebar item and unique index, destroy the Email object, then remove any surviving inverse fields. Do not leave a half-owned schema or switch provisioning paths during rollback.
5. Only after the Email object is absent, remove its per-object overrides by the same complete-array read-modify-write procedure. Removing overrides earlier can restore broad global write/destroy powers over existing Email records.
6. Delete the Railway service only after key revocation, metadata removal, and override read-back. Redis namespaced metadata may then be discarded; it contains no message content.

Live destroy does not erase content already captured in PostgreSQL backups. It remains until those backups age out under `docs/backups-and-restore.md`; do not claim immediate historical erasure.

## Failure modes and post-upgrade checks

- Source, API, permission, or messaging-schema errors: stop synchronization, degrade `/readyz` with the opaque fault category, perform no writes, and disable the deletion sweep. These are connector-wide faults and are never absorbed as a poison message; only per-message faults (a rejected record, a unique violation) enter the retry and quarantine path.
- Twenty rate limiting: remain within `THROTTLE_RPM`, back off, retain the cursor, and do not create a per-message request loop.
- Redis unavailable: degrade readiness and stop; after confirmed loss, apply the unset-force check and safe full-rescan procedure above.
- PostgreSQL unavailable or Email schema/index mismatch: write nothing and stop. Never fall back to an unindexed create path.
- Poison message: bounded retry, then metadata-only quarantine; later pages continue while readiness remains degraded.
- Redacted content: Twenty substitutes a literal sentinel for fields the reader may not see, so a channel below `Everything` visibility returns sentinel strings instead of failing. Projection treats an exact sentinel match in subject or body as a `content_redacted` permission fault and fails closed connector-wide. Recovery is the visibility procedure in this runbook, never a retry.
- Replica deficit: completeness check schedules at most one epoch rescan per day unless the deficit is fully explained by quarantine.

After every Twenty server or SDK upgrade, and before declaring it healthy, fetch one association page, complete the paginated bulk message/participant/all-association join, and perform a no-op Email upsert. Require full subject/body availability, expected fields, unique lookup behavior, no content in logs or Redis, and healthy `/readyz`. A messaging schema/API break must fail closed and can never be interpreted as source deletion.
