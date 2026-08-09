# Backups and restore

Point-in-time recovery (PITR) and an isolated recovery drill are pre-production requirements. Snapshots alone do not meet this baseline, and backups are only useful after a successful restore.

## Recovery policy

- PostgreSQL PITR: continuously archive WAL outside the source database volume, retain enough history for the approved recovery point objective, monitor archive failures, and test recovery before customer import.
- PostgreSQL snapshots: enable Railway volume backups on daily, weekly, and monthly schedules as a secondary recovery layer. Keep retention aligned with contractual and privacy requirements.
- S3: enable versioning, encryption, and lifecycle retention for non-current objects. Protect the bucket and IAM identity from public access.
- Redis: persist authenticated AOF on `/data`. Redis is not canonical CRM data, but an accepted email can exist only in its time-bounded bridge spool until Resend accepts it. Monitor AOF health and volume availability as a delivery dependency. Do not restore an old Redis snapshot after Resend's 24-hour idempotency window; replaying an ambiguous delivery can duplicate email. After Redis volume loss, identify the outage window, inspect Resend first, and manually re-trigger only confirmed-missing invitations or resets from Twenty.
- Configuration: keep non-secret deployment configuration in this repository. Keep secret recovery material in the approved password or secret manager, not Git.

Record and approve the recovery point objective and recovery time objective before production. Alert on failed WAL archival, loss of PITR coverage, failed snapshots, and storage-capacity thresholds.

Railway's supported pgBackRest PITR workflow requires the PostgreSQL image to remain on the `postgres-ssl:16` major tag; minor-version pins are unsupported. This permits Railway-compatible rebuilds and fixes within PostgreSQL 16, but it does not authorize a major upgrade.

## Railway snapshot semantics

A standard Railway volume snapshot restore is an in-place service recovery mechanism: Railway stages a replacement volume on the source service for a subsequent deployment. It does not restore the snapshot into an arbitrary sibling PostgreSQL service. Never plan an isolated drill around a standard Railway snapshot restore.

## Monthly isolated recovery drill

Use one of these previously tested isolation paths:

1. recover the PITR archive to a sibling PostgreSQL service at a selected timestamp; or
2. restore a separately produced, encrypted logical backup into a sibling PostgreSQL service.

Then:

1. Identify the exact Railway project, environment, source PostgreSQL service, recovery timestamp, image digest, and S3 bucket before changing anything.
2. Put the drill environment behind access control and ensure it cannot send real email, webhooks, or external automation.
3. Recover into the new sibling database. Never repoint production during a drill.
4. Deploy the same Twenty image digest used at the recovery point against the sibling database.
5. Use a restricted S3 test copy or block write access if production objects must be referenced. Do not expose restored PII publicly.
6. Verify workspace access, representative companies/people/opportunities, schema version, attachment access, and a queue-backed job.
7. Record achieved recovery point, elapsed recovery time, data gaps, errors, and cleanup evidence.
8. Delete the isolated drill environment only after retaining the result in the approved operational record.

## Production recovery

Declare an incident, stop writes, and preserve the failed database and logs. Prefer PITR recovery into a sibling PostgreSQL service, validate it in isolation, then switch the server and worker database reference together during a controlled maintenance window.

If PITR is unavailable and the incident commander accepts the snapshot's older recovery point, Railway's standard restore stages a replacement volume on the source PostgreSQL service. Validate the selected snapshot and understand the source-service deployment impact before confirming it. Do not expect it to create a sibling database.

A code rollback is not a database rollback. After a migration, recover the database and matching application version as one unit unless the Twenty release notes explicitly guarantee backward compatibility.
