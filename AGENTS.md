# AGENTS.md

This repository owns the deployment configuration and runbooks for the Rizvanolli Twenty CRM. It does not own Vlair application code or speculative CRM integrations.

## Before changing anything

Read `README.md`, `docs/architecture.md`, and the runbook relevant to the change. Confirm current Twenty and Railway documentation before changing provider-specific settings; do not rely on memory.

Work on an `agent/<topic>` branch and submit a pull request to `main`. Keep each change small and independently reversible. Do not merge until static verification passes and an agent other than the implementer has reviewed the change.

## Hard guardrails

- Never commit credentials, tokens, database URLs, customer data, copied Railway variables, or secret-like examples.
- Never use a floating Twenty image tag. Pin the release tag and immutable multi-architecture digest in both service Dockerfiles.
- Keep the server and worker on exactly the same image reference.
- Keep Railway PostgreSQL on the reviewed `postgres-ssl:16` major tag. This is the deliberate exception to immutable image pinning because Railway PITR does not support minor pins; never cross a PostgreSQL major automatically.
- Keep Redis on the reviewed patch tag and immutable digest. Patch it through a pull request and recovery test; never auto-upgrade its minor or major version.
- The server is the sole owner of database migrations and cron registration. The worker must have `DISABLE_DB_MIGRATIONS=true` and `DISABLE_CRON_JOBS_REGISTRATION=true` in Railway.
- Expose only the server publicly. PostgreSQL, Redis, and the worker stay on Railway private networking.
- Configure only `STORAGE_TYPE=S_3`. Do not use a Railway Bucket with Twenty v2.27.0. Files require the approved external private AWS S3 bucket.
- Keep `IS_MULTIWORKSPACE_ENABLED=false` unless an approved architecture decision introduces multiple workspaces and their domain/routing requirements.
- Keep logic functions and the code interpreter disabled in production. Enabling either requires a separate sandboxing and threat-model decision.
- Keep database-backed config overrides disabled. Production configuration changes belong in Railway environment variables and the reviewed repository workflow.
- Do not add custom integration code without an approved issue that defines source of truth, idempotency, retries, observability, and data ownership.
- Do not run destructive database, volume, bucket, or Railway project commands without an approved restore plan and an explicit target check.

## Verification

Run `./scripts/verify.sh` before committing. For deployment changes, also verify the Railway diff, each service's independently configured root and config paths, region, replica count, service visibility, health endpoint, worker logs, PITR status, and a restore drill where applicable. Never weaken checks to make a change pass.
