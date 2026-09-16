# Bootstrap and deployment

This runbook targets Railway project `rizvanolli-crm` (`51e37e1d-073f-4c09-af95-ff24b682d4d6`) in Amsterdam (`europe-west4-drams3a`). Complete it without copying secret values into terminals that are being recorded, GitHub issues, or pull requests.

## 1. Provision durable file storage

Before deploying Twenty, create an AWS S3 bucket in an EU region with:

- Block Public Access enabled;
- server-side encryption enabled;
- object versioning enabled;
- a lifecycle policy appropriate for non-current versions;
- a dedicated least-privilege IAM identity scoped to this bucket only;
- access logging or CloudTrail data events appropriate to the data classification.

Railway Buckets are not supported for Twenty v2.41.0. The tagged [`file-storage-driver.factory.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.41.0/packages/twenty-server/src/engine/core-modules/file-storage/file-storage-driver.factory.ts) explicitly configures the S3 client with `forcePathStyle: true`; Railway Buckets require virtual-hosted-style requests. They also lack the object versioning, lifecycle, and access-audit controls required by this production baseline. Local storage is prohibited because Railway service filesystems are ephemeral.

Use the canonical Twenty value `STORAGE_TYPE=S_3`. For native AWS S3, do not set `STORAGE_S3_ENDPOINT`; the AWS SDK resolves the regional endpoint. That variable is only for a separately reviewed, compatible non-AWS S3 provider.

## 2. Create private data services

Provision the reviewed data-service baselines explicitly; a generic `railway add` with provider defaults is not sufficient.

| Service | Immutable image | Required storage/runtime setting |
| --- | --- | --- |
| PostgreSQL | `ghcr.io/railwayapp-templates/postgres-ssl:16` | Persistent database volume; private SSL connection; Railway pgBackRest PITR |
| Redis | `redis:7.2.16@sha256:74566c6910d13ae61e7ce73ebd3127438a1fe805b309b097c323142719ec8a5b` | Persistent volume mounted at `/data`; authenticated AOF; `noeviction` policy |

The PostgreSQL major tag is a deliberate exception to immutable image pinning. Railway's supported pgBackRest PITR workflow does not support minor-version pins and needs compatible rebuilds/fixes within the selected major. Twenty remains constrained to PostgreSQL major 16; never allow an automatic upgrade to a later major.

Create both services in Amsterdam and do not add public networking. For Redis, generate a strong `REDIS_PASSWORD` in Railway, mount the persistent volume at `/data`, and set this exact Railway start-command override. The explicit shell expands the secret before replacing itself with Redis:

```bash
/bin/sh -c 'exec redis-server --appendonly yes --appendfsync everysec --maxmemory-policy noeviction --requirepass "$REDIS_PASSWORD"'
```

Construct `REDIS_URL` from the private Redis hostname and port with the URL-encoded password, and expose it only as a secret Railway reference to the server and worker. Never create or use a public Redis endpoint.

Attach a persistent volume to PostgreSQL, enable the snapshot schedule, implement and test PITR as required by `docs/backups-and-restore.md`, and record the first successful recovery before go-live.

## 3. Create application services

Connect this GitHub repository to these Railway services:

| Railway service | Root directory | Config file |
| --- | --- | --- |
| `server` | `/services/server` | `/services/server/railway.json` |
| `worker` | `/services/worker` | `/services/worker/railway.json` |
| `email-bridge` | `/services/email-bridge` | `/services/email-bridge/railway.json` |
| `easybell-recording-ingest` | `/services/easybell-recording-ingest` | `/services/easybell-recording-ingest/railway.json` |

Railway does not infer the config-file path from the service root. Set the root directory and Railway config-file path independently for each service exactly as shown, then inspect the resolved deployment settings before deploying.

The current private GitHub repository/plan cannot enforce branch protection. Until the plan or organization is upgraded, production changes use a manual gate: branch from `main`, open a pull request, obtain an independent review, confirm checks pass, manually merge, then deploy from `main`. Do not treat the absence of enforcement as approval to push changes directly.

Do not enable a public domain or TCP proxy for the worker, email bridge, AMI connector, email-inbox connector, CLIProxyAPI, databases, or Redis. Give the server a generated Railway domain initially; the only additional public domain is the reviewed Easybell recording-ingest HTTPS service described in `docs/easybell-recording-ingest.md`.

Set every variable described in `docs/environment.md`. Railway references must point at the private PostgreSQL and Redis services, not public URLs. Generate independent `ENCRYPTION_KEY` and `APP_SECRET` values from at least 32 cryptographically random bytes each; each secret must then have the same value on server and worker. Store both only as secret variables.

## 4. First deployment

1. Confirm both Dockerfiles contain the reviewed release tag and immutable digest.
2. Confirm the server has exactly one replica for the initial migration.
3. Deploy PostgreSQL and Redis and verify private connectivity.
4. Deploy the server. It owns schema migrations; do not add a Railway pre-deploy migration command.
5. Wait for `/healthz` to pass and inspect the server logs for migration or storage errors.
6. Deploy the worker and verify it connects without running migrations or registering cron jobs.
7. Keep `IS_WORKSPACE_CREATION_LIMITED_TO_SERVER_ADMINS=true` continuously. Twenty ignores this restriction only for initial empty-instance setup by design, allowing creation of the first server-admin workspace. Invite all subsequent members from inside that workspace; do not use workspace creation for member onboarding.
8. Upload, download, and delete a disposable file to verify S3 behavior. Confirm the object is private.
9. Run a queue-backed operation and verify it is processed once by the worker.
10. From a private diagnostic context, confirm an unauthenticated Redis `PING` is rejected. Authenticate without printing the password, then verify `appendonly=yes`, `appendfsync=everysec`, `maxmemory-policy=noeviction`, AOF persistence health, and `/data` volume attachment.
11. Confirm PostgreSQL and Redis still have no public endpoints.
12. In Railway, inspect each service and confirm its root directory, explicit config-file path, resolved Amsterdam region, one replica, and network visibility match this runbook.
13. Configure and deploy the private email bridge using `docs/email-delivery.md`. Confirm its private `/healthz`, authenticated SMTP rejection/acceptance, Redis AOF durability, and absence of public networking before switching Twenty's email variables.
14. Deploy the worker and server sequentially with the bridge SMTP variables, then trigger a real Twenty invitation or password reset to a controlled inbox. Confirm bridge acceptance, Resend delivery status, and receipt.

Do not import customer data until S3 verification, a successful database backup, and the first restore drill are complete.

## 5. Go-live checks

- `/healthz` returns successfully over HTTPS.
- Server and worker use the same image digest.
- Both application services resolve to Amsterdam with exactly one replica and `ALWAYS` restart policy.
- Each service shows the expected root directory and explicitly selected Railway config-file path.
- Only the server has public networking.
- The private email bridge is healthy, requires SMTP authentication, and has no public domain or TCP proxy.
- A real Twenty-generated system email has been delivered through the bridge and Resend HTTPS API.
- Workspace creation is restricted to server admins; new members are invite-only.
- S3 public access is blocked and file round trips succeed.
- PITR and an isolated recovery drill have passed.
- Alerts cover failed deployments, unhealthy server instances, worker failures, database capacity, and backup failures.
