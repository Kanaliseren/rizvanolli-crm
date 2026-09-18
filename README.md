# rizvanolli-crm

Production infrastructure and operating procedures for a self-hosted [Twenty CRM](https://twenty.com/) deployment on Railway.

This deployment deliberately lives outside the Vlair application repository. It uses one Twenty workspace for a shared CRM, where each lead, contact, opportunity, and customer is related to a Twenty `Company`. If an operating company later needs hard access or data isolation, give it a separate workspace or deployment rather than relying on a filter.

## Baseline

- Twenty `v2.41.0`, pinned by immutable multi-architecture image digest, with a fail-closed runtime overlay that applies the connected Gmail account's Workspace signature
- Railway project `rizvanolli-crm` (`51e37e1d-073f-4c09-af95-ff24b682d4d6`)
- Railway CLI and MCP link is pinned via `.claude/settings.json` (`RAILWAY_PROJECT_ID`, `RAILWAY_ENVIRONMENT_ID`), so agent sessions in any worktree resolve `production` without `railway link`. Set `RAILWAY_SERVICE_ID` per command when a service is required.
- Amsterdam region (`europe-west4-drams3a`)
- Public Twenty server and Easybell recording ingress; private worker, connectors, email bridge, CLIProxyAPI, PostgreSQL, Redis, and S3
- One workspace; `IS_MULTIWORKSPACE_ENABLED=false`
- Private AWS S3 bucket in an EU region for durable file storage (`STORAGE_TYPE=S_3`)

Railway Buckets are **not compatible** with Twenty v2.41.0. The tagged [`file-storage-driver.factory.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.41.0/packages/twenty-server/src/engine/core-modules/file-storage/file-storage-driver.factory.ts) explicitly sets `forcePathStyle: true`, while Railway Buckets require virtual-hosted-style requests. Railway Buckets also do not provide the versioning, lifecycle, and audit controls required by this baseline. An external private AWS S3 bucket is therefore a hard go-live dependency. Do not fall back to container-local storage: Railway service filesystems are ephemeral.

## Repository map

- [`services/server`](services/server): Twenty web/API service and the sole migration/cron owner
- [`services/worker`](services/worker): background worker with migrations and cron registration disabled
- [`services/email-bridge`](services/email-bridge): private authenticated SMTP ingress and durable Resend HTTPS delivery
- [`services/easybell-call-connector`](services/easybell-call-connector): outbound-only AMI connector with guarded call correlation and durable Twenty delivery
- [`services/easybell-recording-ingest`](services/easybell-recording-ingest): authenticated Easybell WAV ingress, EU transcription, private summarization, and update-only Call enrichment
- [`services/email-inbox-connector`](services/email-inbox-connector): private one-way projection of Twenty messages into the workspace Email inbox
- [`services/cliproxy`](services/cliproxy): private Codex OAuth proxy for the reviewed Twenty AI model
- [`apps/twenty-email-inbox`](apps/twenty-email-inbox): Twenty app metadata for the Email object, Inbox view, and sidebar entry
- [`docs/architecture.md`](docs/architecture.md): topology, boundaries, and workspace model
- [`docs/bootstrap.md`](docs/bootstrap.md): Railway and S3 setup checklist
- [`docs/environment.md`](docs/environment.md): secret-safe variable inventory
- [`docs/backups-and-restore.md`](docs/backups-and-restore.md): recovery policy and drill
- [`docs/upgrades.md`](docs/upgrades.md): coordinated image upgrade procedure
- [`docs/email-delivery.md`](docs/email-delivery.md): system-email retry, recovery, rotation, and rollback runbook
- [`docs/google-connection.md`](docs/google-connection.md): Gmail and Google Calendar OAuth rollout, verification, and rollback runbook
- [`docs/ai-provider.md`](docs/ai-provider.md): private GPT-5.6 Sol provider rollout, rotation, and rollback runbook
- [`docs/easybell-call-connector.md`](docs/easybell-call-connector.md): Easybell AMI rollout, probe, and rollback runbook
- [`docs/easybell-recording-ingest.md`](docs/easybell-recording-ingest.md): Easybell iOS recording rollout, retention, correlation, and live-test runbook
- [`docs/easybell-recording-research.md`](docs/easybell-recording-research.md): first-party Easybell capability research
- [`docs/email-inbox.md`](docs/email-inbox.md): workspace Email inbox rollout, access, reconciliation, and rollback runbook

Run the repository checks with:

```bash
./scripts/verify.sh
```

Twenty upgrades are proposed automatically each Monday. To check immediately or target a specific stable release, run the **Propose Twenty upgrade** workflow in GitHub Actions. It resolves the newest actually published multi-architecture image, updates the server, worker, checks, and version-specific runbooks together, then opens one reviewable pull request. See [`docs/upgrades.md`](docs/upgrades.md).

No credentials belong in Git, pull request text, issue text, or command output. Store secrets only in Railway variables or the relevant provider's secret manager.
