# Architecture and ownership

## Deployment topology

All Railway services run in the Amsterdam region and communicate over Railway private networking.

```text
Internet -> Twenty server -> PostgreSQL (system of record)
                       |--> Redis (queue/cache)
                       |--> private AWS S3 (durable files)

             Twenty server/worker -> email bridge -> Resend HTTPS API
                                          |
                                          +--> Redis (durable email spool)

             Twenty worker -> PostgreSQL, Redis, and S3

             Twenty server/worker -> private CLIProxyAPI -> Codex OAuth upstream

             Easybell AMI <- guarded call connector (fixed outbound IPs)
```

Only the server receives a public Railway domain. PostgreSQL, Redis, the worker, the email bridge, the Easybell call connector, and CLIProxyAPI must not receive public TCP or HTTP endpoints.

| Component | Responsibility | Persistence | Public |
| --- | --- | --- | --- |
| server | Web UI, API, `/healthz`, database migrations, cron registration | Stateless | Yes |
| worker | Asynchronous jobs | Stateless | No |
| email bridge | Authenticated private SMTP ingress, durable spool ownership, Resend HTTPS delivery and retry | Redis AOF until sent or expired | No |
| Easybell call connector | Guarded outbound AMI stream, logical-call correlation, and idempotent Twenty Call synchronization | In-memory active-call correlation; Redis AOF finalized-call outbox until synchronized or expired | No |
| CLIProxyAPI | Private OpenAI-compatible gateway using the approved Codex OAuth account | OAuth refresh state on a dedicated Railway volume | No |
| PostgreSQL | Canonical Twenty records and configuration | Railway volume | No |
| Redis | Queue, coordination, and time-bounded email delivery spool | Authenticated AOF volume; operationally durable but not canonical CRM data | No |
| AWS S3 | Attachments and other durable object storage | Versioned private bucket | No |

The server starts with Twenty's default production command on port 3000. The worker starts with `yarn worker:prod`. Both run the exact same pinned image. The server is intentionally the only migration and cron owner; the worker disables both behaviors through Railway variables.

Both Twenty services apply the same narrow build-time overlay to the pinned image for connected Gmail sends. The overlay uses the authenticated mailbox's `sendAs` display name and signature while Twenty composes the MIME message; it does not alter database schema, system-email delivery, or mailbox synchronization. The build aborts if the compiled upstream patch target changes, forcing a review during upgrades rather than silently shipping an incompatible overlay.

The server image also adds the RFC 9207 `iss` parameter to Twenty's OAuth authorization callback. Keep that server-only compatibility patch and the shared Gmail overlay in the same Docker build so an operational redeploy cannot replace one with the other. Both patches fail closed when their pinned upstream targets change.

## CRM data model

The initial deployment is one Twenty workspace with `IS_MULTIWORKSPACE_ENABLED=false` and workspace creation restricted to server admins.

- A Twenty `Company` represents a prospect, customer, partner, or other external organization.
- `People` are contacts related to those companies.
- `Opportunities` represent pipeline records and must relate back to the appropriate company.
- Views, owners, tags, and an approved business-unit field may organize records across Rizvanolli operating companies.

A field or filtered view is organization, not a security boundary. If an operating company requires separate membership, permissions, retention, or legal isolation, use a separate Twenty workspace after an architecture review. If infrastructure or encryption-key isolation is required, use a separate deployment.

After the initial server-admin workspace exists, onboard members by invitation only. Never reopen unrestricted workspace creation as a substitute for member invitations.

## System boundaries

This repository owns CRM hosting, configuration runbooks, and future integration deployment definitions. It does not make Twenty the source of truth for Vlair application workflows. Any future Vlair, Notion, Resend, mailbox, or feedback integration needs an approved issue that states:

- source of truth and direction of synchronization;
- stable external identifiers and idempotency behavior;
- retry, dead-letter, and reconciliation behavior;
- PII handling, access, retention, and deletion;
- monitoring and operator recovery.

The private email bridge approved in issue #16 delivers Twenty system email through Resend's HTTPS API because Railway Hobby blocks outbound SMTP. Twenty remains the source of truth for send intent, the bridge owns temporary delivery state, and Resend owns provider delivery status after API acceptance. See `docs/email-delivery.md`. This path does not provide Twenty's native mailbox reply sync or sequence analytics; those capabilities require separate validation and a supported connected mailbox provider.

The Easybell connector approved in issue #28 uses one privacy-preserving outbound AMI stream. Railway supplies three static Amsterdam outbound IPv4 addresses for Easybell's allowlist. TLS is the default; plaintext requires the explicit `AMI_ALLOW_PLAINTEXT=I_UNDERSTAND` acknowledgement and is never selected automatically. The connector has no inbound public endpoint. CRM synchronization has an independent default-off gate and requires exact provider-field and internal-number configuration. Active raw frames are correlated only in memory; only normalized finalized calls enter the private Redis AOF outbox. Twenty remains canonical after synchronization. The Call `status` field is the sole classification field; the connector never writes the legacy `outcome` field. Without a supported Easybell CDR/history API, calls during connector downtime cannot be guaranteed to reconcile later. See `docs/easybell-call-connector.md`.

The Vlair outreach automation uses a default-branch GitHub Actions schedule as the planning clock and Twenty as the audience, state, send, and activity system of record. A dedicated least-privilege API key may read the required People/Company fields and update People; it cannot send or manage workflows. The planner itself writes only the three outreach queue fields. It is deterministic and fail-closed, owns the 30-per-Amsterdam-day and company-round rules, and never copies recipient data to CI logs. A field-scoped Twenty record-update workflow sends through the explicitly selected `dren@vlair.ai` connected Gmail account when a Person becomes `READY`, then marks only a successful send `SENT`. Stale `READY` state is the reconciliation stop: it blocks the next plan until an operator checks Twenty and Gmail. See `docs/twenty-outreach.md`.
