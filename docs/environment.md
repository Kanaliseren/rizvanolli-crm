# Railway variable inventory

Store values in Railway; this repository intentionally contains names and ownership only. Variables marked **secret** must be sealed and must never appear in Git, issues, pull requests, screenshots, or logs.

## Required on both server and worker

| Variable | Source | Secret | Purpose |
| --- | --- | --- | --- |
| `PG_DATABASE_URL` | Railway reference to PostgreSQL's private `DATABASE_URL` | Yes | Canonical database connection |
| `REDIS_URL` | Railway reference to Redis's private `REDIS_URL` | Yes | Queue and coordination connection |
| `SERVER_URL` | Final HTTPS URL of the public server | No | Canonical external origin and callback base |
| `NODE_ENV` | Literal `production` | No | Enables production runtime behavior |
| `ENCRYPTION_KEY` | At least 32 cryptographically random bytes | Yes | Encrypts sensitive Twenty data; same value on both services |
| `APP_SECRET` | A separate value of at least 32 cryptographically random bytes | Yes | Application signing secret; same value on both services, never reuse `ENCRYPTION_KEY` |
| `STORAGE_TYPE` | Literal `S_3` | No | Selects durable object storage using Twenty's canonical enum |
| `STORAGE_S3_REGION` | AWS bucket region | No | S3 signing region |
| `STORAGE_S3_NAME` | AWS bucket name | No | S3 bucket target |
| `STORAGE_S3_ACCESS_KEY_ID` | Dedicated least-privilege IAM credential | Yes | S3 authentication |
| `STORAGE_S3_SECRET_ACCESS_KEY` | Dedicated least-privilege IAM credential | Yes | S3 authentication |
| `IS_MULTIWORKSPACE_ENABLED` | Literal `false` | No | Keeps the approved single-workspace model |
| `IS_WORKSPACE_CREATION_LIMITED_TO_SERVER_ADMINS` | Literal `true` | No | Restricts new workspace creation to server admins |
| `LOGIC_FUNCTION_TYPE` | Literal `LOCAL` | No | Enables workflow Logic Functions for the two trusted workspace administrators; code runs without sandboxing and must not be made available to untrusted users |
| `CODE_INTERPRETER_TYPE` | Literal `DISABLED` | No | Prevents unsandboxed code-interpreter execution |
| `IS_CONFIG_VARIABLES_IN_DB_ENABLED` | Literal `false` | No | Prevents database values from overriding reviewed environment configuration |

The server and worker must receive identical values for database, Redis, origin, both application secrets, storage, workspace, and execution settings. Generate `ENCRYPTION_KEY` and `APP_SECRET` independently from each other, then reuse each generated value across the two application services. Prefer Railway shared/project variables with service references rather than copying values. With database-backed config disabled, production setting changes are managed through Railway environment variables and the pull-request workflow; server admins cannot override the disabled execution backends in Twenty's database.

For native AWS S3, omit `STORAGE_S3_ENDPOINT`; the AWS SDK selects the regional endpoint. Add that variable only after approving a compatible non-AWS provider. Railway Buckets remain prohibited for this Twenty version.

## Server only

| Variable | Value | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Tells Railway routing and health checks which port is public |
| `NODE_PORT` | `3000` | Matches the image listener and Railway health check |

Do not set `DISABLE_DB_MIGRATIONS` or `DISABLE_CRON_JOBS_REGISTRATION` on the server. The server owns both responsibilities.

## Worker only

| Variable | Value | Purpose |
| --- | --- | --- |
| `DISABLE_DB_MIGRATIONS` | `true` | Prevents concurrent schema changes |
| `DISABLE_CRON_JOBS_REGISTRATION` | `true` | Prevents duplicate schedule registration |

The worker has no public domain and does not need `PORT` or `NODE_PORT`.

## Initial workspace and member onboarding

Keep `IS_WORKSPACE_CREATION_LIMITED_TO_SERVER_ADMINS=true` continuously. Twenty ignores the restriction only during initial empty-instance setup by design, so the first server-admin workspace can be created without changing the variable. Invite every later member from within the workspace; workspace creation is not a member-signup mechanism.

## Redis service secret

| Variable | Scope | Secret | Purpose |
| --- | --- | --- | --- |
| `REDIS_PASSWORD` | Redis service only | Yes | Strong generated password passed to Redis `requirepass` |
| `REDIS_URL` | Server and worker | Yes | Authenticated URL constructed from the private Redis host/port and URL-encoded password |

Do not copy the password into the runtime command or a public URL. Inject it as a Railway secret and pass the authenticated URL to Twenty through a secret service reference.

## System email configuration on server and worker

Treat system email and connected-mailbox features as separate concerns. Both Twenty services use identical private bridge settings:

| Variable | Value/source | Secret | Purpose |
| --- | --- | --- | --- |
| `EMAIL_DRIVER` | Literal `SMTP` | No | Enables Twenty system email |
| `EMAIL_FROM_ADDRESS` | Literal approved sender address | No | Must exactly match the bridge policy |
| `EMAIL_FROM_NAME` | Literal approved display name | No | Human-readable sender |
| `EMAIL_SMTP_HOST` | Railway reference to `email-bridge.RAILWAY_PRIVATE_DOMAIN` | No | Private bridge DNS name |
| `EMAIL_SMTP_PORT` | Literal `2525` | No | Private bridge SMTP listener |
| `EMAIL_SMTP_USER` | Railway reference to `email-bridge.SMTP_USERNAME` | No | Dedicated SMTP identity |
| `EMAIL_SMTP_PASSWORD` | Railway reference to `email-bridge.SMTP_PASSWORD` | Yes | Dedicated SMTP credential |
| `EMAIL_SMTP_NO_TLS` | Literal `true` | No | Uses Railway's encrypted private network; the bridge does not expose STARTTLS |

Do not place `RESEND_API_KEY` on the server or worker. Do not point Twenty directly at an external SMTP host while the Railway plan blocks SMTP egress.

## Email bridge only

| Variable | Value/source | Secret | Purpose |
| --- | --- | --- | --- |
| `PORT` | Literal `8080` | No | Private health listener |
| `SMTP_PORT` | Literal `2525` | No | Private SMTP listener |
| `SMTP_USERNAME` | Literal dedicated identity | No | Must match both Twenty services |
| `SMTP_PASSWORD` | At least 32 cryptographically random bytes | Yes | Must match both Twenty services |
| `EMAIL_FROM_ADDRESS` | Literal approved verified sender | No | Exact envelope and MIME sender allowlist |
| `RESEND_API_KEY` | Domain-scoped, send-only Resend key | Yes | HTTPS delivery credential |
| `REDIS_URL` | Railway reference to Redis's private `REDIS_URL` | Yes | Durable namespaced AOF spool |

The bridge defaults are `MAX_MESSAGE_BYTES=26214400`, `MAX_RECIPIENTS=50`, and `MAX_ATTACHMENTS=20`. Override them only through a reviewed change. Keep the bridge private with no public domain or TCP proxy.

## Google connected accounts on server and worker

Google SSO remains disabled. Gmail and Google Calendar connected accounts use the same OAuth client on both Twenty services:

| Variable | Value/source | Secret | Purpose |
| --- | --- | --- | --- |
| `AUTH_GOOGLE_ENABLED` | Literal `false` | No | Keeps Google sign-in outside this rollout |
| `AUTH_GOOGLE_CLIENT_ID` | Google Cloud web-client ID | No | Identifies the dedicated Twenty OAuth client |
| `AUTH_GOOGLE_CLIENT_SECRET` | Google Cloud web-client secret | Yes | Authenticates OAuth code exchange and token refresh |
| `AUTH_GOOGLE_APIS_CALLBACK_URL` | Literal `https://crm.rizvanolli.com/auth/google-apis/get-access-token` | No | Exact connected-account redirect URI |
| `MESSAGING_PROVIDER_GMAIL_ENABLED` | Literal `true` | No | Exposes Gmail connection and sync |
| `CALENDAR_PROVIDER_GOOGLE_ENABLED` | Literal `true` | No | Exposes Google Calendar connection and sync |
| `IS_CONNECTED_ACCOUNT_WEBHOOK_SUBSCRIPTION_ENABLED` | Literal `true` | No | Enables provider push subscriptions in addition to polling |
| `MESSAGING_GMAIL_PUBSUB_TOPIC` | Fully qualified Google Pub/Sub topic name | No | Topic passed to Gmail `users.watch`, in `projects/<project-id>/topics/<topic-id>` form |
| `MESSAGING_GMAIL_PUBSUB_VERIFICATION_EMAIL` | Dedicated Pub/Sub push-auth service-account email | No | Required OIDC `email` claim for Gmail webhook delivery |

Do not set `AUTH_GOOGLE_CALLBACK_URL` or authorize `/auth/google/redirect` in Google Cloud while SSO is disabled. Twenty v2.41.0 requests the Google scopes documented in `docs/google-connection.md`; they include restricted Gmail access. Keep the OAuth client dedicated to this production deployment, use the reviewed redirect URI exactly, and never print or copy the client secret outside Google Cloud and Railway.

Resend system email and Google connected accounts are separate paths. Resend does not sync a mailbox; Gmail replies and sent messages enter Twenty through the connected account's selected Gmail folders and incremental history sync.

The webhook-subscription flag applies to supported messaging and calendar providers. For this Google rollout, Gmail uses an authenticated Pub/Sub push subscription and Google Calendar sends channel-token-verified notifications directly to Twenty. The Pub/Sub OIDC audience must be exactly `https://crm.rizvanolli.com/webhooks/google/messaging`; keep payload unwrapping disabled because Twenty expects the standard Pub/Sub envelope. Configure the three push settings identically on server and worker even though the public server validates inbound webhook requests.

## Private AI provider

| Variable | Scope | Secret | Purpose |
| --- | --- | --- | --- |
| `PORT` | CLIProxyAPI only | No | Literal `8317`; tells Railway which private port to probe and route |
| `CLIPROXY_AUTH_JSON_B64` | CLIProxyAPI only | Yes | Seeds the persistent Codex OAuth document without committing it |
| `AI_PROVIDERS` | Server and worker | No | Declares the private keyless CLIProxy endpoint and GPT-5.6 Sol model metadata |
| `AI_MODELS_DEFAULT_EXTRA_FAST` | Server and worker | No | Backs the Extra Fast tier with the None reasoning variant |
| `AI_MODELS_DEFAULT_FAST` | Server and worker | No | Backs the Fast tier with the Low reasoning variant |
| `AI_MODELS_DEFAULT_BALANCED` | Server and worker | No | Backs the Balanced tier with the Medium reasoning variant |
| `AI_MODELS_DEFAULT_SMART` | Server and worker | No | Backs the Smart tier with the High reasoning variant |
| `AI_MODELS_DEFAULT_EXTRA_SMART` | Server and worker | No | Backs the Extra Smart tier with the XHigh reasoning variant |

Do not set `OPENAI_API_KEY` or a CLIProxy API key on the server or worker. The private proxy must have no public domain, and its OAuth state volume must be mounted at `/root/.cli-proxy-api`. See `docs/ai-provider.md`.

## Easybell call connector only

The connector never logs authenticated frames, identifiers, or phone numbers. AMI connectivity and CRM synchronization have independent rollout gates. Keep `CALL_SYNC_ENABLED=false` until the exact provider field mapping, internal-number map, Redis AOF, least-privilege Twenty key, and controlled-call plan have been reviewed. The writer updates only Twenty Call `status` as the classification source of truth and never writes the legacy `outcome` field. See `docs/easybell-call-connector.md`.

| Variable | Value/source | Secret | Purpose |
| --- | --- | --- | --- |
| `PORT` | Literal `8080` | No | Private liveness and readiness listener |
| `AMI_CONNECT_ENABLED` | Initially literal `false` | No | Explicit rollout gate for the outbound AMI connection |
| `AMI_HOST` | Literal `jarvis.easybell.de` | No | Easybell AMI endpoint |
| `AMI_PORT` | Literal `5039` | No | Easybell AMI endpoint port |
| `AMI_TLS` | Normally literal `true`; explicit provider test uses `false` | No | Selects certificate-validated TLS or an operator-approved plaintext test |
| `AMI_ALLOW_PLAINTEXT` | Omit normally; literal `I_UNDERSTAND` for approved plaintext | No | Independent acknowledgement required before plaintext AMI can start |
| `AMI_USERNAME` | Dedicated AMI user generated by Easybell | Yes | AMI authentication identity |
| `AMI_SECRET` | Dedicated AMI secret generated by Easybell | Yes | AMI authentication secret |
| `AMI_STALE_AFTER_MS` | Literal `90000` | No | Readiness and reconnect threshold for a silent AMI stream |
| `CALL_SYNC_ENABLED` | Initially literal `false` | No | Independent gate for correlation, Redis delivery, and Twenty writes |
| `EASYBELL_ACCOUNT_NAMESPACE` | Stable non-secret account slug | No | Namespaces the SHA-256 provider call key; never change after rollout |
| `AMI_SOURCE_NUMBER_FIELDS` | Reviewed comma-separated AMI field names | No | Ordered source-number fields proven by the privacy-safe event review |
| `AMI_DESTINATION_NUMBER_FIELDS` | Reviewed comma-separated AMI field names | No | Ordered destination-number fields proven by the privacy-safe event review |
| `AMI_INTERNAL_NUMBER_MAP_JSON` | Exact AMI-number-to-extension JSON map | Yes | Classifies direction and selects the canonical internal extension without length heuristics |
| `PHONE_DEFAULT_COUNTRY` | Literal `NL` | No | Default region for national-format phone normalization |
| `CALL_QUIET_PERIOD_MS` | Literal `5000` | No | Settling window after every known leg becomes terminal |
| `REDIS_URL` | Railway reference to Redis's private `REDIS_URL` | Yes | Durable namespaced AOF call outbox and bounded dead letters |
| `TWENTY_BASE_URL` | Literal `https://crm.rizvanolli.com` | No | Self-hosted Twenty GraphQL origin |
| `TWENTY_API_KEY` | Dedicated least-privilege connector key | Yes | Read People and Companies and read/create/update Calls only; no Person or Company writes |

The connector must remain one Amsterdam replica with no public domain or TCP proxy. Enable Railway Static Outbound IPs and add every assigned IPv4 address to the Easybell allowlist before setting `AMI_CONNECT_ENABLED=true`. There is no automatic TLS-to-plaintext fallback. Keep `AMI_INTERNAL_NUMBER_MAP_JSON`, Redis credentials, the Twenty key, and all provider credentials sealed. Never copy their values into logs, screenshots, issues, or pull requests.

## Easybell recording ingest only

This is the sole new public ingress. Keep its upload path fixed and put the per-user credential in the query value so Railway path logs cannot capture it. All secrets below belong only to `easybell-recording-ingest`; do not copy the AMI key, CLIProxy OAuth state, Twenty administrator key, or general S3 credential into it.

| Variable | Value/source | Secret | Purpose |
| --- | --- | --- | --- |
| `PORT` | Literal `8080` | No | Public liveness, readiness, and recording upload listener |
| `PUBLIC_BASE_URL` | The service's final Railway HTTPS origin | No | Builds the fixed authenticated Deepgram callback URL |
| `NAND_UPLOAD_TOKEN` | At least 32 cryptographically random bytes, URL-safe | Yes | Nand's independently rotatable upload credential |
| `DREN_UPLOAD_TOKEN` | At least 32 cryptographically random bytes, URL-safe | Yes | Dren's different independently rotatable upload credential |
| `DEEPGRAM_CALLBACK_TOKEN` | A third, distinct value of at least 32 cryptographically random bytes, URL-safe | Yes | Authenticates asynchronous Deepgram callback delivery |
| `DEDUPE_PEPPER` | At least 32 cryptographically random bytes | Yes | HMACs upload fingerprints so Redis contains no reusable audio hash |
| `NAND_INTERNAL_EXTENSION` | Comma-separated list of every reviewed AMI/Twenty extension the connector stores for Nand's calls (outbound and inbound) | Yes | Binds Nand's token to the correlation identity; may overlap Dren's for a shared Easybell phone user |
| `DREN_INTERNAL_EXTENSION` | Comma-separated list of every reviewed AMI/Twenty extension the connector stores for Dren's calls (outbound and inbound) | Yes | Binds Dren's token to the correlation identity; may overlap Nand's for a shared Easybell phone user |
| `EMPLOYEE_CHANNEL_INDEX` | Initially unset; then literal `0` or `1` after the first controlled call | No | Enables employee/customer labels only after observed proof |
| `REDIS_URL` | Railway reference to Redis's private `REDIS_URL` | Yes | Namespaced AOF job, checkpoint, retry, and dedupe state |
| `RECORDING_S3_REGION` | Existing EU S3 region | No | Temporary-audio signing region |
| `RECORDING_S3_BUCKET` | Existing private S3 bucket | No | Temporary-audio bucket |
| `RECORDING_S3_PREFIX` | Literal `temporary/easybell-recordings/v1/` | No | Narrow seven-day temporary recording namespace |
| `RECORDING_S3_ACCESS_KEY_ID` | Dedicated prefix-scoped IAM access key | Yes | Temporary-audio authentication |
| `RECORDING_S3_SECRET_ACCESS_KEY` | Dedicated prefix-scoped IAM secret | Yes | Temporary-audio authentication |
| `RECORDING_S3_ENDPOINT` | Omit for native AWS S3 | No | Optional separately reviewed S3-compatible endpoint |
| `DEEPGRAM_API_KEY` | Dedicated Deepgram project key | Yes | EU Nova-3 prerecorded transcription only |
| `CLIPROXY_BASE_URL` | Literal `http://cliproxy.railway.internal:8317/v1` | No | Private keyless GPT-5.6 Sol Medium route |
| `TWENTY_BASE_URL` | Literal `https://crm.rizvanolli.com` | No | Self-hosted Twenty GraphQL origin |
| `TWENTY_API_KEY` | Dedicated least-privilege recording key | Yes | Read Calls/Person/Company and update Calls; with `CREATE_FOLLOW_UP_TASKS=true` also read Task Targets and create Tasks and Task Targets; no delete, metadata, Person, or Company writes |
| `CREATE_FOLLOW_UP_TASKS` | Initially unset (`false`); literal `true` after the recording role gains Task create rights | No | Creates one linked Twenty Task per employee-owned action item after each completed Call |
| `NAND_WORKSPACE_MEMBER_ID` | Nand's Twenty workspace member UUID | No | Assigns Tasks created from Nand's uploads; unassigned when omitted |
| `DREN_WORKSPACE_MEMBER_ID` | Dren's Twenty workspace member UUID | No | Assigns Tasks created from Dren's uploads; unassigned when omitted |

The two upload tokens, callback signing key, dedupe pepper, extensions, Deepgram key, S3 keypair, Twenty key, and Redis URL are sealed. All three token/key values must be distinct. Deepgram receives only a per-job HMAC callback signature, never the reusable signing key. The S3 principal is limited to the dedicated prefix and exact-version get/put/delete/list operations; the lifecycle expires current versions after six days and noncurrent versions after one more day, while the service exact-version sweep starts at 6.5 days and fails readiness on error. The service never receives CLIProxy OAuth material or a CLIProxy API key. See `docs/easybell-recording-ingest.md`.

## Email inbox connector only

The connector projects full Twenty message subjects and plain-text bodies into the workspace Email object, so synchronization starts disabled and access overrides must be verified before records exist. Keep `EMAIL_SYNC_ENABLED=false` until the app or metadata fallback, unique index, role inventory, full-content API read, Redis AOF, dedicated least-privilege key, request budget, quarantine operations, and controlled-message plan have passed the gates in `docs/email-inbox.md`. Redis and logs store no message content, handles, names, or addresses.

| Variable | Value/source | Secret | Purpose |
| --- | --- | --- | --- |
| `TWENTY_BASE_URL` | Literal `https://crm.rizvanolli.com` | No | Self-hosted Twenty GraphQL origin |
| `TWENTY_API_KEY` | Dedicated least-privilege connector key | Yes | Read required internal messaging objects and People; read/create/update/destroy Email only, with no soft-delete or unrelated writes |
| `REDIS_URL` | Railway reference to Redis's private `REDIS_URL` | Yes | Namespaced cursor, retry, quarantine, refresh, completeness, and sweep metadata only; never message content |
| `EMAIL_SYNC_ENABLED` | Initially literal `false` | No | Master gate for source reads, projection, refresh, and reconciliation; a staged `false` deploy is healthy and still allows the admin CLI, which needs only `REDIS_URL` |
| `POLL_INTERVAL_MS` | Literal `60000` | No | Incremental synchronization cadence in milliseconds |
| `PAGE_SIZE` | Literal `60` | No | Association page size before paginated bulk joins |
| `THROTTLE_RPM` | Literal `30` | No | Connector request budget within Twenty's shared 100-request-per-minute workspace limit |
| `BODY_MAX_BYTES` | Literal `100000` | No | Maximum stored plain-text body size before truncation marker |
| `REFRESH_WINDOW_DAYS` | Literal `90` | No | Nightly derived-field refresh horizon; the weekly pass still covers all records |
| `QUARANTINE_AFTER_MS` | Literal `21600000` (six hours) | No | Wall-clock bound before one failing message enters metadata-only quarantine |
| `RETAIN_ORPHANS` | Literal `false` | No | Permanently destroys replicas absent from two clean source crawls |
| `DELETE_GUARD_PCT` | Literal `20` | No | Aborts a deletion sweep when the proposed destroy set exceeds this percentage |
| `FORCE_RECONCILE` | Normally unset | No | Single-use reviewed nonce authorizing exactly one intended mass-deletion sweep |

The service must remain one Amsterdam replica on Railway private networking with no public domain or TCP proxy. Seal the dedicated `TWENTY_API_KEY` and the private `REDIS_URL` reference; never reuse a human, administrator, Easybell, or automation key. `FORCE_RECONCILE` is a single-use operational authorization, is normally unset, must be removed after the one approved sweep, and must be confirmed unset after any Redis loss before restart.

## Rotation

Rotate database, Redis, S3, OAuth, bridge SMTP, and Resend credentials using provider-specific procedures. Follow `docs/email-delivery.md` for the coordinated email rotation and `docs/google-connection.md` for Google OAuth rotation and rollback. Test each rotation in a non-production environment first. For `ENCRYPTION_KEY`, use Twenty's documented `FALLBACK_ENCRYPTION_KEY` rotation procedure; define `FALLBACK_ENCRYPTION_KEY` only during that controlled rotation and remove it afterward. An unplanned replacement can make encrypted data unreadable. Rotate `APP_SECRET` separately according to Twenty's documented session/signing impact.
