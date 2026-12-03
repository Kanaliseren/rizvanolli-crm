# rizvanolli-crm

The CRM we run [Vlair](https://vlair.ai) on. Vlair is my own company, run with my brother Dren Rizvanolli ([@DrenRizvanolli](https://github.com/DrenRizvanolli)). It makes AI products for real estate agencies.

It is built on [Twenty](https://twenty.com/), the open-source CRM. Twenty's own code is not in this repo: it runs as the official Twenty Docker image. What is here is what I built on top: the services, a Twenty app, and the runbooks to run it all in production. I built it myself, together with coding agents.

We use it for our sales: calls, emails, tracking deals and deal flow, and call summaries.

## What I built

- **Every phone call becomes a CRM record.** A connector listens to our phone system (Easybell) and writes one Call per real call, linked to the right person and company. Transfers and parallel ringing still count as one call.
- **Calls are transcribed and summarised.** The Easybell phone app uploads the recording. The service transcribes it (Deepgram, EU), writes a Dutch summary with next actions and objections, and creates follow-up tasks in the CRM. It deletes the audio afterwards.
- **One shared email inbox.** A connector copies the Gmail mail Twenty syncs into an Email object, shown as an Inbox in the sidebar, so the whole team sees all synced mail in one place.
- **Gmail sends with your real signature.** A small patch to the Twenty image adds the sender's Gmail signature to emails sent from the CRM.
- **System email without SMTP.** Railway blocks outbound SMTP, so an email bridge accepts Twenty's SMTP privately and delivers through Resend's API, with retries.
- **AI through a subscription.** Twenty's AI features and the call summaries go through a private CLIProxyAPI service that uses a Codex (ChatGPT) login instead of a paid API key.
- **Upgrades propose themselves.** A weekly GitHub Action finds the newest published Twenty image, pins it by digest, updates the docs, and opens a pull request.

## How the pieces fit

```text
Easybell phone system --> call connector --------------+
Easybell iOS app ------> recording ingest --> Deepgram |
                               |                       v
                               +--> CLIProxyAPI --> Twenty CRM (server + worker)
                                                     |   |   |
Gmail <------------------------- Gmail sync ---------+   |   +--> PostgreSQL, Redis, S3
                         email-inbox connector <---------+
                         email bridge --> Resend (system email)
```

Everything runs on [Railway](https://railway.com) in Amsterdam. Only the CRM and the recording upload endpoint are public; the rest talks over Railway's private network.

| Path | What it is |
| --- | --- |
| [`services/easybell-call-connector`](services/easybell-call-connector) | Phone events to one CRM Call per real call |
| [`services/easybell-recording-ingest`](services/easybell-recording-ingest) | Recording upload, transcription, summary, follow-up tasks |
| [`services/email-inbox-connector`](services/email-inbox-connector) | Synced Gmail mail into the shared Inbox |
| [`apps/twenty-email-inbox`](apps/twenty-email-inbox) | Twenty app: Email object, Inbox view, sidebar entry |
| [`services/email-bridge`](services/email-bridge) | Private SMTP in, Resend API out |
| [`services/cliproxy`](services/cliproxy) | Private OpenAI-compatible gateway for the AI features |
| [`services/server`](services/server), [`services/worker`](services/worker) | Pinned Twenty image plus the Gmail signature patch |
| [`docs/`](docs) | Architecture and runbooks |

Stack: TypeScript, Node, Zod, Redis, PostgreSQL, AWS S3, Docker, Railway, GitHub Actions.

## Licence

My code is [MIT](LICENSE). Twenty is licensed separately under AGPL-3.0 and is not included here.

---

## Operations

### Baseline

- Twenty `v2.55.0`, pinned by immutable multi-architecture image digest, with a fail-closed runtime overlay that applies the connected Gmail account's Workspace signature
- Railway project `rizvanolli-crm`, Amsterdam region (`europe-west4-drams3a`). The Railway CLI and MCP link is pinned in `.claude/settings.json`, so agent sessions in any worktree resolve `production` without `railway link`. Set `RAILWAY_SERVICE_ID` per command when a service is required.
- Public Twenty server and Easybell recording ingress; private worker, connectors, email bridge, CLIProxyAPI, PostgreSQL, Redis, and S3
- One workspace; `IS_MULTIWORKSPACE_ENABLED=false`. Each lead, contact, opportunity, and customer relates to a Twenty `Company`.
- Private AWS S3 bucket in an EU region for durable file storage (`STORAGE_TYPE=S_3`)

Railway Buckets are **not compatible** with Twenty v2.55.0. The tagged [`file-storage-driver.factory.ts`](https://github.com/twentyhq/twenty/blob/twenty/v2.55.0/packages/twenty-server/src/engine/core-modules/file-storage/file-storage-driver.factory.ts) explicitly sets `forcePathStyle: true`, while Railway Buckets require virtual-hosted-style requests. Railway Buckets also do not provide the versioning, lifecycle, and audit controls required by this baseline. An external private AWS S3 bucket is therefore a hard go-live dependency. Do not fall back to container-local storage: Railway service filesystems are ephemeral.

### Runbooks

- [`docs/architecture.md`](docs/architecture.md): topology, boundaries, and workspace model
- [`docs/bootstrap.md`](docs/bootstrap.md): Railway and S3 setup checklist
- [`docs/environment.md`](docs/environment.md): secret-safe variable inventory
- [`docs/backups-and-restore.md`](docs/backups-and-restore.md): recovery policy and drill
- [`docs/upgrades.md`](docs/upgrades.md): coordinated image upgrade procedure
- [`docs/email-delivery.md`](docs/email-delivery.md): system-email retry, recovery, rotation, and rollback
- [`docs/google-connection.md`](docs/google-connection.md): Gmail and Google Calendar OAuth rollout, verification, and rollback
- [`docs/ai-provider.md`](docs/ai-provider.md): private AI provider rollout, rotation, and rollback
- [`docs/easybell-call-connector.md`](docs/easybell-call-connector.md): Easybell AMI rollout, probe, and rollback
- [`docs/easybell-recording-ingest.md`](docs/easybell-recording-ingest.md): recording rollout, retention, correlation, and live test
- [`docs/easybell-recording-research.md`](docs/easybell-recording-research.md): first-party Easybell capability research
- [`docs/email-inbox.md`](docs/email-inbox.md): email inbox rollout, access, reconciliation, and rollback

### Checks and upgrades

```bash
./scripts/verify.sh
```

Twenty upgrades are proposed automatically each Monday. To check immediately or target a specific stable release, run the **Propose Twenty upgrade** workflow in GitHub Actions. It resolves the newest published multi-architecture image, updates the server, worker, checks, and version-specific runbooks together, then opens one reviewable pull request. See [`docs/upgrades.md`](docs/upgrades.md).

No credentials belong in Git, pull request text, issue text, or command output. Store secrets only in Railway variables or the relevant provider's secret manager.
