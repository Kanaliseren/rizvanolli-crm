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

             Easybell iOS -> public recording ingest -> private temporary EU S3
                                                    |-> Deepgram EU
                                                    |-> private CLIProxyAPI
                                                    +-> existing Twenty Call

             Twenty internal messaging objects -> private email-inbox connector -> Email replica / sidebar Inbox
                                                        |
                                                        +--> Redis (cursor/quarantine/sweep metadata only)
```

Only the Twenty server and the narrowly authenticated Easybell recording-ingest service receive public Railway domains. PostgreSQL, Redis, S3, the worker, the email bridge, the Easybell call connector, the email-inbox connector, and CLIProxyAPI must not receive public TCP or HTTP endpoints.

| Component | Responsibility | Persistence | Public |
| --- | --- | --- | --- |
| server | Web UI, API, `/healthz`, database migrations, cron registration | Stateless | Yes |
| worker | Asynchronous jobs | Stateless | No |
| email bridge | Authenticated private SMTP ingress, durable spool ownership, Resend HTTPS delivery and retry | Redis AOF until sent or expired | No |
| Easybell call connector | Guarded outbound AMI stream, logical-call correlation, and idempotent Twenty Call synchronization | In-memory active-call correlation; Redis AOF finalized-call outbox until synchronized or expired | No |
| Easybell recording ingest | Authenticated completed-WAV upload, conservative existing-Call correlation, Deepgram EU transcription, and private GPT summary | Private versioned S3 audio plus Redis AOF job for at most seven days; Call text in Twenty | Yes |
| Email inbox connector | One-way projection of Twenty messages into the custom Email object and read-only workspace Inbox | PostgreSQL Email replicas; Redis AOF cursor, quarantine, refresh, and sweep metadata only | No |
| CLIProxyAPI | Private OpenAI-compatible gateway using the approved Codex OAuth account | OAuth refresh state on a dedicated Railway volume | No |
| PostgreSQL | Canonical Twenty records and configuration | Railway volume | No |
| Redis | Queue, coordination, and time-bounded email delivery spool | Authenticated AOF volume; operationally durable but not canonical CRM data | No |
| AWS S3 | Attachments and other durable object storage | Versioned private bucket | No |

The server starts with Twenty's default production command on port 3000. The worker starts with `node dist/queue-worker/queue-worker`, the command behind upstream's `worker:prod` script. Starting Node directly avoids keeping two Yarn launcher processes resident (approximately 140 MiB combined RSS in the September 8, 2026 audit; shared pages mean RSS is not an exact billing measure). The Docker entrypoint still runs, and no heap limit is imposed. Both run the exact same pinned image. The server is intentionally the only migration and cron owner; the worker disables both behaviors through Railway variables.

For startup rollback, restore `yarn worker:prod` in the worker's Railway start command and redeploy the same image. This change does not modify the schema or job concurrency. Recheck the upstream `worker:prod` script during image upgrades so the direct command continues to match it.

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

The Easybell recording ingress accepts only token-authenticated completed WAV uploads on one fixed public path. It persists audio to a dedicated private EU S3 prefix before admitting an AOF-backed job, then correlates conservatively to one AMI-created Call, submits the exact S3 version to Deepgram's EU prerecorded endpoint, accepts the two-channel result with a job-scoped HMAC callback signature, and uses the private keyless CLIProxyAPI for a Zod-validated Dutch summary. Redis owner leases and revision compare-and-swap transitions serialize processing and make callback races safe. A durable in-flight checkpoint prevents automatic model replay after an ambiguous response. The AMI connector remains the only Call creator and master-data matcher. Successful processing deletes the exact S3 version; a 6.5-day exact-version sweep plus a six-day/one-day lifecycle backstop keeps failed audio within the seven-day ceiling and fails readiness if sweeping breaks. Transcript and summary text remain on the existing Twenty Call, while audio never enters Twenty. See `docs/easybell-recording-ingest.md`.

The email-inbox connector approved in issue #41, the approved email-inbox integration issue, reads Twenty's internal messaging objects as the source of truth and maintains the custom `Email` object as a one-way, rebuildable replica. Redis is non-canonical and stores cursor, retry, quarantine, refresh, and sweep metadata only; it never stores message content. A unique `sourceMessageId` index and exact-match 0/1/2 lookup protocol make writes idempotent. Bounded retries move poison messages into metadata-only quarantine, while nightly and weekly refresh, two clean full crawls, completeness-triggered full rescans, and guarded permanent destroy reconcile source changes without treating read errors as deletion. Full subjects and bodies are visible workspace-wide through the Inbox after owner announcement and per-channel `Everything` visibility; non-admin members receive read-only Email access, while the dedicated connector role and sealed key receive only the source reads and Email writes required for projection. Source, API, permission, or schema errors degrade `/readyz`, stop synchronization, and disable deletion reconciliation. See `docs/email-inbox.md`.
