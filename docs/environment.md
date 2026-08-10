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
| `LOGIC_FUNCTION_TYPE` | Literal `DISABLED` | No | Prevents unsandboxed logic-function execution |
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

Do not enable Google or Microsoft messaging/calendar variables until their callback URLs, OAuth credentials, permission scopes, and reply-sync behavior have been reviewed. Resend alone does not establish a synced Gmail or Microsoft mailbox.

## Connected user mailboxes

iCloud mailbox connections are configured by each workspace member under Twenty **Settings -> Accounts**; they are not Railway variables. Twenty stores the connection parameters encrypted with the instance `ENCRYPTION_KEY`. Apple app-specific passwords must be entered only in the authenticated Twenty UI and must never be copied into Railway, Git, issues, pull requests, screenshots, logs, or terminal commands.

The live project currently uses Railway Hobby, which blocks outbound SMTP. Configure iCloud IMAP sync only and keep SMTP disabled. Users send through Apple Mail; Twenty imports the iCloud Inbox and Sent folders. A future direct-send change requires a separately reviewed egress decision and a successful non-production SMTP test. See `docs/mailbox-connections.md`.

## Rotation

Rotate database, Redis, S3, OAuth, bridge SMTP, and Resend credentials using provider-specific procedures. Follow `docs/email-delivery.md` for the coordinated email rotation. Test each rotation in a non-production environment first. For `ENCRYPTION_KEY`, use Twenty's documented `FALLBACK_ENCRYPTION_KEY` rotation procedure; define `FALLBACK_ENCRYPTION_KEY` only during that controlled rotation and remove it afterward. An unplanned replacement can make encrypted data unreadable. Rotate `APP_SECRET` separately according to Twenty's documented session/signing impact.
