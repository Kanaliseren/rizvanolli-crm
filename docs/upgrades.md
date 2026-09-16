# Twenty upgrades

The release tag is human-readable; the digest is the deployed identity. The repository proposes coordinated upgrades automatically, and Railway deploys only reviewed commits whose GitHub checks pass.

## Normal path

1. The **Propose Twenty upgrade** workflow runs each Monday. It examines stable `twenty/v*` tags, skips tags without a published Docker image, verifies the immutable registry digest and `linux/amd64` plus `linux/arm64` manifests, and opens one pull request that updates both Twenty services and all version-specific runbooks. The repository keeps the default Actions token read-only; only this workflow requests scoped `contents: write` and `pull-requests: write` access. The repository-level **Allow GitHub Actions to create and approve pull requests** setting is enabled so that creation works, but no workflow is permitted or instructed to submit a review.
2. To check immediately, dispatch that workflow without an input. To request a known release, provide a stable version such as `v2.31.0`; the workflow fails closed if its image is not published. The same operation is available locally with `python3 scripts/update-twenty.py [version]`.
3. Read every upstream release note between the current and target versions. Classify database migrations, storage changes, removed variables, breaking changes, internal messaging-object schema or API changes, and Twenty app or SDK changes before approving the pull request.
4. Advance the `twenty-sdk` and `twenty-client-sdk` pins in `apps/twenty-email-inbox/package.json` independently of the Twenty server tag. The server and SDK release trains are separate: resolve the newest published SDK tag at or below the target server release family, update the lockfile, and verify the app manifest and typecheck. Do not perform literal same-version substitution; fail closed if no compatible published SDK can be established from upstream evidence.
5. Run the focused acceptance checks for the behavior that motivated the upgrade. For connected-account changes, verify the authenticated caller's account is selected; do not accept only a generic successful send.
6. GitHub holds checks on a pull request created by `GITHUB_TOKEN` for a write user to approve. Approve that workflow run, obtain independent review, and merge only after the repository and registry-image checks pass. This intentional human gate avoids storing a long-lived GitHub PAT or private App key for routine upgrades.
7. Railway **Wait for CI** holds production deployment until the push checks succeed. Service watch paths ensure only the server and worker rebuild for a Twenty image change. Both use the same merged commit and image pin; the server remains the sole migration and cron owner, while the worker has migrations and cron registration disabled.
8. After the first server deployment reports `SUCCESS`, redeploy the server and then the worker once more before any acceptance check. Railway starts the new server while the previous one is still serving, so the previous process recomputes Redis metadata-cache entries against the freshly migrated schema and the new process can inherit stale entries; on the v2.38.1 → v2.41.0 upgrade this left every record API call failing with an opaque internal error until the redeploy rebuilt the cache. The worker also boots in parallel with the server's migrations and logs missing-column errors until its own redeploy. Then require both Railway deployments to reach `SUCCESS` and verify `/healthz`. Before the observation window, run the email-inbox connector smoke check: fetch one association page, complete its paginated bulk message/participant/all-association join, and perform a no-op Email upsert. Require full-content reads and success before declaring the upgrade healthy, then monitor server and worker errors, connector readiness, queue behavior, database capacity, API-rate-limit headroom, and file access through the observation window.

## Risk-based rehearsal

Routine patch and minor updates do not need a bespoke production-data restore when release notes contain no database, storage, configuration, or rollback boundary change and the monthly recovery drill is current. The automated pull request, immutable digest check, focused acceptance test, current PITR coverage, and normal observation window are the approval evidence.

Test against an isolated restore with outbound email, webhooks, and automation disabled when any of these apply:

- a major-version update;
- release notes mention a migration, required command, storage change, removed configuration, or backward-incompatible behavior;
- the current recovery drill or PITR coverage is not healthy;
- the change affects authentication, data ownership, encryption, or another high-impact boundary;
- the reviewer cannot establish the rollback boundary from upstream evidence.

In that path, verify login, `/healthz`, representative records, S3 file round trips, worker jobs, and the migration result before merge. Keep the server at one replica while startup migrations run; do not add a separate pre-deploy migration command.

If application rollback is safe according to upstream migration notes, redeploy the previous digest. Otherwise stop writes and execute the full database-and-application recovery in `docs/backups-and-restore.md`. Never guess that a migrated schema is backward compatible.

Messaging schema or API breakage must fail closed in the email-inbox connector: degrade `/readyz`, stop synchronization, and prevent the deletion sweep from treating source-read or pagination errors as absent messages. Do not roll back by bypassing this guard.

## Data-service patch cadence

Review PostgreSQL 16 and Redis 7.2 patch/security notes at least monthly and on relevant security advisories. Before applying a data-service patch, confirm current PITR and snapshots, exercise recovery in an isolated environment, and test the patch against a restored CRM dataset. Apply it in a maintenance window and verify connectivity, persistence, queues, and recovery coverage afterward.

PostgreSQL stays on Railway's supported `postgres-ssl:16` major tag so pgBackRest rebuilds and fixes remain supported. Inspect each Railway image change before rollout. Redis remains pinned to an explicit 7.2 patch tag and digest; update both through a reviewed change. Never automatically cross a PostgreSQL, Redis major, or Redis minor boundary.
