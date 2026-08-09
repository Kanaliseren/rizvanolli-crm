# Twenty upgrades

The release tag is human-readable; the digest is the deployed identity. Upgrade both service Dockerfiles in one pull request and never use a floating tag.

## Procedure

1. Read every upstream release note between the current and target versions, including database, Redis, storage, and environment-variable changes.
2. Resolve the target's multi-architecture image digest from the registry. Confirm the tag and digest correspond.
3. Test the target image against an isolated restore of production data with outbound email, webhooks, and automation disabled.
4. Verify login, `/healthz`, representative records, S3 file round trips, worker jobs, and the migration result.
5. Run `./scripts/verify.sh`, open a pull request, and obtain independent review.
6. Confirm current PITR coverage, a recent successful snapshot, and the documented rollback boundary before merging.
7. Use a maintenance window. Keep the server at one replica while its startup migrations run; do not introduce a separate pre-deploy migration command.
8. Deploy the server, wait for migrations and `/healthz`, then deploy the worker immediately from the same commit. Do not leave server and worker versions mismatched.
9. Monitor server and worker logs, queue behavior, database capacity, and file access through the observation window.

If application rollback is safe according to upstream migration notes, redeploy the previous digest. Otherwise stop writes and execute the full database-and-application recovery in `docs/backups-and-restore.md`. Never guess that a migrated schema is backward compatible.

## Data-service patch cadence

Review PostgreSQL 16 and Redis 7.2 patch/security notes at least monthly and on relevant security advisories. Before applying a data-service patch, confirm current PITR and snapshots, exercise recovery in an isolated environment, and test the patch against a restored CRM dataset. Apply it in a maintenance window and verify connectivity, persistence, queues, and recovery coverage afterward.

PostgreSQL stays on Railway's supported `postgres-ssl:16` major tag so pgBackRest rebuilds and fixes remain supported. Inspect each Railway image change before rollout. Redis remains pinned to an explicit 7.2 patch tag and digest; update both through a reviewed change. Never automatically cross a PostgreSQL, Redis major, or Redis minor boundary.
