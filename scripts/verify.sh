#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
expected_image='twentycrm/twenty:v2.65.1@sha256:be75cb8e66e1ae66e9cd934e92ef3b439afd9d9f46b718b79d03a0bafc3242a5'
server_dockerfile="$repo_root/services/server/Dockerfile"
worker_dockerfile="$repo_root/services/worker/Dockerfile"
bridge_root="$repo_root/services/email-bridge"
bridge_dockerfile="$bridge_root/Dockerfile"
connector_root="$repo_root/services/easybell-call-connector"
connector_dockerfile="$connector_root/Dockerfile"
recording_ingest_root="$repo_root/services/easybell-recording-ingest"
recording_ingest_dockerfile="$recording_ingest_root/Dockerfile"
inbox_connector_root="$repo_root/services/email-inbox-connector"
inbox_connector_dockerfile="$inbox_connector_root/Dockerfile"
inbox_app_root="$repo_root/apps/twenty-email-inbox"
scripts_root="$repo_root/scripts"
cliproxy_root="$repo_root/services/cliproxy"
cliproxy_dockerfile="$cliproxy_root/Dockerfile"

fail() {
  printf 'verify: %s\n' "$1" >&2
  exit 1
}

for required_file in \
  "$server_dockerfile" \
  "$worker_dockerfile" \
  "$bridge_dockerfile" \
  "$connector_dockerfile" \
  "$recording_ingest_dockerfile" \
  "$inbox_connector_dockerfile" \
  "$cliproxy_dockerfile" \
  "$repo_root/services/server/railway.json" \
  "$repo_root/services/worker/railway.json" \
  "$bridge_root/railway.json" \
  "$connector_root/railway.json" \
  "$recording_ingest_root/railway.json" \
  "$inbox_connector_root/railway.json" \
  "$cliproxy_root/railway.json" \
  "$cliproxy_root/config.yaml" \
  "$cliproxy_root/entrypoint.sh" \
  "$repo_root/scripts/update-twenty.py" \
  "$repo_root/.github/workflows/propose-twenty-upgrade.yml" \
  "$repo_root/.github/workflows/verify-twenty-image.yml" \
  "$bridge_root/package-lock.json" \
  "$connector_root/package-lock.json" \
  "$recording_ingest_root/package-lock.json" \
  "$recording_ingest_root/s3-lifecycle.json" \
  "$recording_ingest_root/twenty-metadata-manifest.json" \
  "$inbox_connector_root/package-lock.json" \
  "$inbox_app_root/package.json" \
  "$inbox_app_root/package-lock.json" \
  "$inbox_app_root/application.config.ts" \
  "$inbox_app_root/src/application.config.ts" \
  "$scripts_root/package.json" \
  "$scripts_root/package-lock.json" \
  "$scripts_root/email-inbox-metadata.ts" \
  "$repo_root/docs/email-inbox.md" \
  "$repo_root/docs/easybell-recording-ingest.md" \
  "$repo_root/docs/easybell-recording-research.md"; do
  [[ -f "$required_file" ]] || fail "missing ${required_file#"$repo_root/"}"
done

for service_name in server worker email-bridge easybell-call-connector easybell-recording-ingest email-inbox-connector cliproxy; do
  grep -Fq "\"watchPatterns\": [\"/services/$service_name/**\"]" \
    "$repo_root/services/$service_name/railway.json" || \
    fail "$service_name must deploy only for changes in its service directory"
done

grep -Fq 'python3 scripts/update-twenty.py --check' \
  "$repo_root/.github/workflows/verify-twenty-image.yml" || \
  fail 'Twenty registry verification workflow is missing'
grep -Fq 'python3 scripts/update-twenty.py' \
  "$repo_root/.github/workflows/propose-twenty-upgrade.yml" || \
  fail 'Twenty upgrade proposal workflow is missing'

server_image="$(awk '$1 == "FROM" { print $2 }' "$server_dockerfile")"
worker_image="$(awk '$1 == "FROM" { print $2 }' "$worker_dockerfile")"
[[ "$server_image" == "$expected_image" ]] || fail 'server image is not the approved pinned release'
[[ "$worker_image" == "$expected_image" ]] || fail 'worker image is not the approved pinned release'
[[ "$server_image" == "$worker_image" ]] || fail 'server and worker image references differ'

grep -Fq 'CMD ["node", "dist/queue-worker/queue-worker"]' "$worker_dockerfile" || fail 'worker must start Node directly without persistent package-manager processes'

for service_name in server worker; do
  grep -Fq 'patches/gmail-signature.cjs' "$repo_root/services/$service_name/Dockerfile" || \
    fail "$service_name does not install the Gmail signature helper"
  grep -Fq 'patches/patch-gmail-outbound.mjs' "$repo_root/services/$service_name/Dockerfile" || \
    fail "$service_name does not apply the Gmail outbound patch"
done
cmp -s "$repo_root/services/server/patches/gmail-signature.cjs" \
  "$repo_root/services/worker/patches/gmail-signature.cjs" || \
  fail 'server and worker Gmail signature helpers differ'
cmp -s "$repo_root/services/server/patches/patch-gmail-outbound.mjs" \
  "$repo_root/services/worker/patches/patch-gmail-outbound.mjs" || \
  fail 'server and worker Gmail outbound patches differ'
node --test "$repo_root/services/server/patches/gmail-signature.test.cjs"
if grep -Fq 'patch-rfc9207' "$server_dockerfile"; then
  fail 'Twenty v2.40.0+ emits the RFC 9207 issuer natively; the legacy patch must not be reapplied'
fi

expected_node_image='node:26.13.0-slim@sha256:e4db4c914bf8ad241bd24804fc25d272d89bad97e68cdc8a1414862790a02c39'
bridge_image="$(awk '$1 == "FROM" { print $2 }' "$bridge_dockerfile")"
[[ "$bridge_image" == "$expected_node_image" ]] || fail 'email bridge image is not the approved pinned release'
grep -Fq 'CMD ["node", "src/index.js"]' "$bridge_dockerfile" || fail 'email bridge command is not explicit'

connector_images="$(awk '$1 == "FROM" { print $2 }' "$connector_dockerfile" | sort -u)"
[[ "$connector_images" == "$expected_node_image" ]] || fail 'Easybell connector image is not the approved pinned release'
grep -Fq 'CMD ["node", "dist/index.js"]' "$connector_dockerfile" || fail 'Easybell connector command is not explicit'

recording_ingest_images="$(awk '$1 == "FROM" { print $2 }' "$recording_ingest_dockerfile" | sort -u)"
[[ "$recording_ingest_images" == "$expected_node_image" ]] || fail 'Easybell recording ingest image is not the approved pinned release'
grep -Fq 'CMD ["node", "dist/index.js"]' "$recording_ingest_dockerfile" || fail 'Easybell recording ingest command is not explicit'

inbox_connector_images="$(awk '$1 == "FROM" { print $2 }' "$inbox_connector_dockerfile" | sort -u)"
[[ "$inbox_connector_images" == "$expected_node_image" ]] || fail 'email inbox connector image is not the approved pinned release'
grep -Fq 'CMD ["node", "dist/index.js"]' "$inbox_connector_dockerfile" || fail 'email inbox connector command is not explicit'

expected_cliproxy_image='eceasy/cli-proxy-api:v8.0.54@sha256:66e51ccba4786099f85f40439ba17f975dc5e9468def96ba914d3da39041d03a'
cliproxy_image="$(awk '$1 == "FROM" { print $2 }' "$cliproxy_dockerfile")"
[[ "$cliproxy_image" == "$expected_cliproxy_image" ]] || fail 'CLIProxyAPI image is not the approved pinned release'
grep -Fq 'api-keys: []' "$cliproxy_root/config.yaml" || fail 'CLIProxyAPI must not require an inbound API key'
for reasoning_effort in none low medium high xhigh; do
  grep -Fq "alias: \"gpt-6-sol-$reasoning_effort\"" "$cliproxy_root/config.yaml" || fail "CLIProxyAPI is missing the $reasoning_effort model alias"
  grep -Fq "alias: \"gpt-5.6-sol-$reasoning_effort\"" "$cliproxy_root/config.yaml" || fail "CLIProxyAPI is missing the rollback alias for $reasoning_effort"
  grep -Fq "\"reasoning.effort\": \"$reasoning_effort\"" "$cliproxy_root/config.yaml" || fail "CLIProxyAPI is missing the $reasoning_effort payload override"
done
grep -Fq 'disable-control-panel: true' "$cliproxy_root/config.yaml" || fail 'CLIProxyAPI management panel must be disabled'
grep -Fq 'CLIPROXY_AUTH_JSON_B64' "$cliproxy_root/entrypoint.sh" || fail 'CLIProxyAPI OAuth bootstrap is missing'
sh -n "$cliproxy_root/entrypoint.sh"

if grep -RInE 'twentycrm/twenty:(latest|main|master)(@|$)' \
  "$repo_root/services" "$repo_root/.github"; then
  fail 'floating Twenty image reference found'
fi

if grep -RIn 'preDeployCommand' "$repo_root/services"; then
  fail 'pre-deploy migrations are prohibited; the server runs migrations at startup'
fi

if grep -RInE 'STORAGE_TYPE[=:][[:space:]]*local' \
  "$repo_root/services" "$repo_root/.github"; then
  fail 'container-local storage configuration found'
fi

invalid_signup_var='IS_SIGN'"_UP_DISABLED"
if grep -RIn "$invalid_signup_var" "$repo_root" \
  --exclude-dir=.git; then
  fail 'nonexistent signup-disable variable found'
fi

environment_doc="$repo_root/docs/environment.md"
for required_setting in \
  '`NODE_ENV` | Literal `production`' \
  '`APP_SECRET` | A separate value' \
  '`STORAGE_TYPE` | Literal `S_3`' \
  '`IS_WORKSPACE_CREATION_LIMITED_TO_SERVER_ADMINS` | Literal `true`' \
  '`LOGIC_FUNCTION_TYPE` | Literal `LOCAL`' \
  '`CODE_INTERPRETER_TYPE` | Literal `DISABLED`' \
  '`IS_CONFIG_VARIABLES_IN_DB_ENABLED` | Literal `false`' \
  '`PORT` | `3000`' \
  '`NODE_PORT` | `3000`'; do
  grep -Fq "$required_setting" "$environment_doc" || fail "missing environment baseline: $required_setting"
done

grep -Fq 'ghcr.io/railwayapp-templates/postgres-ssl:16`' \
  "$repo_root/docs/bootstrap.md" || fail 'PostgreSQL must use the Railway PITR-compatible major 16 tag'
if grep -Eq 'postgres-ssl:16\.[0-9]|postgres-ssl:16@sha256' "$repo_root/docs/bootstrap.md"; then
  fail 'PostgreSQL minor/digest pins are incompatible with Railway PITR'
fi

redis_image='redis:7.2.16@sha256:74566c6910d13ae61e7ce73ebd3127438a1fe805b309b097c323142719ec8a5b'
grep -Fq "$redis_image" "$repo_root/docs/bootstrap.md" || fail 'Redis image is not the approved pinned release'
redis_start_command='/bin/sh -c '\''exec redis-server --appendonly yes --appendfsync everysec --maxmemory-policy noeviction --requirepass "$REDIS_PASSWORD"'\'''
grep -Fq -- "$redis_start_command" "$repo_root/docs/bootstrap.md" || fail 'Redis start command must use the explicit shell and exec wrapper'
for redis_setting in \
  '--appendonly yes' \
  '--appendfsync everysec' \
  '--maxmemory-policy noeviction' \
  '--requirepass "$REDIS_PASSWORD"'; do
  grep -Fq -- "$redis_setting" "$repo_root/docs/bootstrap.md" || fail "missing Redis runtime setting: $redis_setting"
done

expected_source_path='/blob/twenty/v2.65.1/packages/twenty-server/src/engine/core-modules/file-storage/file-storage-driver.factory.ts'
for evidence_doc in "$repo_root/README.md" "$repo_root/docs/bootstrap.md"; do
  grep -Fq "$expected_source_path" "$evidence_doc" || fail "invalid tagged Twenty source link in ${evidence_doc#"$repo_root/"}"
done

python3 - "$repo_root" <<'PY'
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
server = json.loads((root / "services/server/railway.json").read_text())
worker = json.loads((root / "services/worker/railway.json").read_text())
bridge = json.loads((root / "services/email-bridge/railway.json").read_text())
connector = json.loads((root / "services/easybell-call-connector/railway.json").read_text())
recording_ingest = json.loads((root / "services/easybell-recording-ingest/railway.json").read_text())
recording_lifecycle = json.loads((root / "services/easybell-recording-ingest/s3-lifecycle.json").read_text())
inbox_connector = json.loads((root / "services/email-inbox-connector/railway.json").read_text())
cliproxy = json.loads((root / "services/cliproxy/railway.json").read_text())

for name, config in (("server", server), ("worker", worker), ("email-bridge", bridge), ("easybell-call-connector", connector), ("easybell-recording-ingest", recording_ingest), ("email-inbox-connector", inbox_connector), ("cliproxy", cliproxy)):
    if config.get("build", {}).get("builder") != "DOCKERFILE":
        raise SystemExit(f"verify: {name} must use the Dockerfile builder")
    if config.get("build", {}).get("dockerfilePath") != "Dockerfile":
        raise SystemExit(f"verify: {name} Dockerfile path must be explicit")
    if "preDeployCommand" in config.get("deploy", {}):
        raise SystemExit(f"verify: {name} must not define a pre-deploy command")
    if config.get("deploy", {}).get("restartPolicyType") != "ALWAYS":
        raise SystemExit(f"verify: {name} restart policy must be ALWAYS")
    if "restartPolicyMaxRetries" in config.get("deploy", {}):
        raise SystemExit(f"verify: {name} must not cap restart retries")
    regions = config.get("deploy", {}).get("multiRegionConfig")
    if regions != {"europe-west4-drams3a": {"numReplicas": 1}}:
        raise SystemExit(f"verify: {name} must run one replica in Amsterdam")

if server.get("deploy", {}).get("healthcheckPath") != "/healthz":
    raise SystemExit("verify: server health check must be /healthz")
if "healthcheckPath" in worker.get("deploy", {}):
    raise SystemExit("verify: worker must not expose an HTTP health check")
if bridge.get("deploy", {}).get("healthcheckPath") != "/healthz":
    raise SystemExit("verify: email bridge health check must be /healthz")
if connector.get("deploy", {}).get("healthcheckPath") != "/healthz":
    raise SystemExit("verify: Easybell connector health check must be /healthz")
if recording_ingest.get("deploy", {}).get("healthcheckPath") != "/healthz":
    raise SystemExit("verify: Easybell recording ingest health check must be /healthz")
if inbox_connector.get("deploy", {}).get("healthcheckPath") != "/healthz":
    raise SystemExit("verify: email inbox connector health check must be /healthz")
if cliproxy.get("deploy", {}).get("healthcheckPath") != "/v1/models":
    raise SystemExit("verify: CLIProxyAPI health check must be /v1/models")

retention_rule = next((rule for rule in recording_lifecycle.get("Rules", []) if rule.get("ID") == "easybell-recording-absolute-expiry-backstop"), None)
if not retention_rule or retention_rule.get("Status") != "Enabled":
    raise SystemExit("verify: Easybell recording retention lifecycle is missing")
if retention_rule.get("Filter", {}).get("Prefix") != "temporary/easybell-recordings/v1/":
    raise SystemExit("verify: Easybell recording lifecycle prefix is not exact")
if retention_rule.get("Expiration", {}).get("Days") != 6:
    raise SystemExit("verify: Easybell current recording versions must expire after six days")
if retention_rule.get("NoncurrentVersionExpiration", {}).get("NoncurrentDays") != 1:
    raise SystemExit("verify: Easybell noncurrent recording versions must expire after one day")
PY

for required_bridge_setting in \
  '`SMTP_PASSWORD` | At least 32 cryptographically random bytes' \
  '`RESEND_API_KEY` | Domain-scoped, send-only Resend key' \
  '`EMAIL_SMTP_HOST` | Railway reference to `email-bridge.RAILWAY_PRIVATE_DOMAIN`' \
  '`EMAIL_SMTP_NO_TLS` | Literal `true`'; do
  grep -Fq "$required_bridge_setting" "$environment_doc" || fail "missing email bridge setting: $required_bridge_setting"
done

ai_runbook="$repo_root/docs/ai-provider.md"
[[ -f "$ai_runbook" ]] || fail 'missing private AI provider runbook'
for required_ai_setting in \
  '`PORT` | CLIProxyAPI only' \
  '`CLIPROXY_AUTH_JSON_B64` | CLIProxyAPI only' \
  '`AI_PROVIDERS` | Server and worker' \
  '`AI_MODELS_DEFAULT_EXTRA_FAST` | Server and worker' \
  '`AI_MODELS_DEFAULT_FAST` | Server and worker' \
  '`AI_MODELS_DEFAULT_BALANCED` | Server and worker' \
  '`AI_MODELS_DEFAULT_SMART` | Server and worker' \
  '`AI_MODELS_DEFAULT_EXTRA_SMART` | Server and worker'; do
if grep -RIn 'AI_MODELS_DEFAULT_RECOMMENDED' "$repo_root/docs" "$repo_root/README.md"; then
  fail 'AI_MODELS_DEFAULT_RECOMMENDED was removed in Twenty v2.40.0'
fi
  grep -Fq "$required_ai_setting" "$environment_doc" || fail "missing AI provider setting: $required_ai_setting"
done
grep -Fq 'Twenty does not store or send an API key' "$ai_runbook" || fail 'AI runbook must prohibit a Twenty-side API key'
if grep -Fq '"apiKey":' "$ai_runbook"; then
  fail 'Twenty AI provider JSON must not contain an API key field'
fi
grep -Fq 'http://cliproxy.railway.internal:8317/v1' "$ai_runbook" || fail 'AI runbook must use the Railway private endpoint'
grep -Fq '"authType": "credentials"' "$ai_runbook" || fail 'AI provider must include the credential-mode registration marker'
grep -Fq '"contextWindowTokens": 272000' "$ai_runbook" || fail 'AI provider must document the reviewed model context window'
for reasoning_effort in none low medium high xhigh; do
  grep -Fq "\"name\": \"gpt-6-sol-$reasoning_effort\"" "$ai_runbook" || fail "AI runbook is missing the $reasoning_effort model"
done
grep -Fq 'None, Low, Medium, High, and XHigh reasoning' "$ai_runbook" || fail 'AI provider must document all selectable reasoning levels'
grep -Fq 'Do not delete its volume' "$ai_runbook" || fail 'AI rollback must preserve OAuth state by default'

google_runbook="$repo_root/docs/google-connection.md"
[[ -f "$google_runbook" ]] || fail 'missing Google connection runbook'
for required_google_setting in \
  '`AUTH_GOOGLE_ENABLED` | Literal `false`' \
  '`AUTH_GOOGLE_CLIENT_ID` | Google Cloud web-client ID' \
  '`AUTH_GOOGLE_CLIENT_SECRET` | Google Cloud web-client secret' \
  '`AUTH_GOOGLE_APIS_CALLBACK_URL` | Literal `https://crm.rizvanolli.com/auth/google-apis/get-access-token`' \
  '`MESSAGING_PROVIDER_GMAIL_ENABLED` | Literal `true`' \
  '`CALENDAR_PROVIDER_GOOGLE_ENABLED` | Literal `true`' \
  '`IS_CONNECTED_ACCOUNT_WEBHOOK_SUBSCRIPTION_ENABLED` | Literal `true`' \
  '`MESSAGING_GMAIL_PUBSUB_TOPIC` | Fully qualified Google Pub/Sub topic name' \
  '`MESSAGING_GMAIL_PUBSUB_VERIFICATION_EMAIL` | Dedicated Pub/Sub push-auth service-account email'; do
  grep -Fq "$required_google_setting" "$environment_doc" || fail "missing Google setting: $required_google_setting"
done

google_api_callback='https://crm.rizvanolli.com/auth/google-apis/get-access-token'
grep -Fq "$google_api_callback" "$google_runbook" || fail 'Google API callback is not documented'
if grep -Fq 'https://crm.rizvanolli.com/auth/google/redirect' "$google_runbook"; then
  fail 'Google SSO redirect must not be authorized by the connected-account rollout'
fi
for required_google_scope in \
  '`email`' \
  '`profile`' \
  'https://www.googleapis.com/auth/gmail.readonly' \
  'https://www.googleapis.com/auth/calendar.events' \
  'https://www.googleapis.com/auth/profile.emails.read' \
  'https://www.googleapis.com/auth/gmail.send' \
  'https://www.googleapis.com/auth/gmail.compose'; do
  grep -Fq "$required_google_scope" "$google_runbook" || fail "missing Google scope review: $required_google_scope"
done
grep -Fq 'they do not disable channels already stored in Twenty' "$google_runbook" || \
  fail 'Google rollback must distinguish provider flags from existing channel state'
grep -Fq '`isSyncEnabled=false`' "$google_runbook" || \
  fail 'Google rollback must disable existing message and calendar channels'
grep -Fq 'Canonicalize the approved target mailbox and returned handle' "$google_runbook" || \
  fail 'Google rollout must compare the canonical returned handle to the out-of-band approval'
grep -Fq 'Specific Google data' "$google_runbook" || \
  fail 'Google rollout must configure Workspace API Controls for exact scopes'
grep -Fq 'gmail-api-push@system.gserviceaccount.com' "$google_runbook" || \
  fail 'Google push rollout must grant Gmail publisher access to the topic'
grep -Fq 'https://crm.rizvanolli.com/webhooks/google/messaging' "$google_runbook" || \
  fail 'Google push rollout must document the exact Gmail webhook endpoint and audience'
grep -Fq 'Payload unwrapping | Disabled' "$google_runbook" || \
  fail 'Google push rollout must retain the Pub/Sub message envelope'
grep -Fq -- '--workspace-id <approved-workspace-id>' "$google_runbook" || \
  fail 'Google push rollout must scope backfill to the approved workspace'
grep -Fq 'has no provider filter' "$google_runbook" || \
  fail 'Google push rollout must disclose Google and Microsoft backfill scope'
grep -Fq -- '--dry-run' "$google_runbook" || \
  fail 'Google push rollout must dry-run the existing-channel backfill'
grep -Fq 'one-hour stale threshold' "$google_runbook" || \
  fail 'Google push rollout must retain polling recovery semantics'
grep -Fq 'Service Account Token Creator' "$google_runbook" || \
  fail 'Google push rollout must document least-privilege OIDC token minting'
grep -Fq 'no supported non-destructive switch back to polling-only operation' "$google_runbook" || \
  fail 'Google push rollback must disclose the pinned-version renewal limitation'
grep -Fq 'renewal jobs do not check the flag' "$google_runbook" || \
  fail 'Google push rollback must not treat the feature flag as a subscription stop'
grep -Fq 'metadata visibility is not data minimisation' "$google_runbook" || \
  fail 'Google rollout must disclose full content ingestion and storage'
grep -Fq 'on the server first' "$google_runbook" || \
  fail 'Google rollback must close the server connection path first'
grep -Fq "fetch('/metadata'" "$google_runbook" || \
  fail 'Google rollback must include an authenticated metadata API procedure'
grep -Fq "account.provider === 'google'" "$google_runbook" || \
  fail 'Google rollback must resolve the target connected account by provider'
grep -Fq 'Expected exactly one active Google account' "$google_runbook" || \
  fail 'Google rollback must abort on zero or multiple account matches'
grep -Fq 'connectedAccountId: targetAccount.id' "$google_runbook" || \
  fail 'Google rollback must scope channel inventory to the target account ID'
grep -Fq 'let inventory = await loadInventory()' "$google_runbook" || \
  fail 'Google rollback must provide a refreshable channel inventory'
grep -Fq 'Refresh the read-back with `inventory = await loadInventory()`' "$google_runbook" || \
  fail 'Google rollback must refresh channel state immediately after mutation'
grep -Fq 'refresh again with `inventory = await loadInventory()`' "$google_runbook" || \
  fail 'Google rollback must refresh channel state after the sync interval'
grep -Fq 'Do not use Twenty' "$google_runbook" || \
  fail 'Google rollback must prohibit destructive account removal'

easybell_runbook="$repo_root/docs/easybell-call-connector.md"
for required_easybell_setting in \
  '`CALL_SYNC_ENABLED` | Initially literal `false`' \
  '`EASYBELL_ACCOUNT_NAMESPACE` | Stable non-secret account slug' \
  '`AMI_SOURCE_NUMBER_FIELDS` | Reviewed comma-separated AMI field names' \
  '`AMI_DESTINATION_NUMBER_FIELDS` | Reviewed comma-separated AMI field names' \
  '`AMI_INTERNAL_NUMBER_MAP_JSON` | Exact AMI-number-to-extension JSON map' \
  '`PHONE_DEFAULT_COUNTRY` | Literal `NL`' \
  '`CALL_QUIET_PERIOD_MS` | Literal `5000`' \
  '`TWENTY_API_KEY` | Dedicated least-privilege connector key'; do
  grep -Fq "$required_easybell_setting" "$environment_doc" || \
    fail "missing Easybell connector setting: $required_easybell_setting"
done
grep -Fq 'field is not protected by a Twenty uniqueness constraint' "$easybell_runbook" || \
  fail 'Easybell runbook must document application-level provider-key idempotency'
grep -Fq 'WAITAOF' "$easybell_runbook" || \
  fail 'Easybell runbook must document AOF-confirmed call admission'
grep -Fq 'npm run admin -- list' "$easybell_runbook" || \
  fail 'Easybell runbook must document privacy-safe dead-letter inspection'
grep -Fq 'Do not backfill or synthesize Calls' "$easybell_runbook" || \
  fail 'Easybell rollout must require a newly authorized real call'

recording_runbook="$repo_root/docs/easybell-recording-ingest.md"
for required_recording_setting in \
  '`NAND_UPLOAD_TOKEN` | At least 32 cryptographically random bytes, URL-safe' \
  '`DREN_UPLOAD_TOKEN` | At least 32 cryptographically random bytes, URL-safe' \
  '`DEEPGRAM_CALLBACK_TOKEN` | A third, distinct value of at least 32 cryptographically random bytes, URL-safe' \
  '`DEDUPE_PEPPER` | At least 32 cryptographically random bytes' \
  '`EMPLOYEE_CHANNEL_INDEX` | Initially unset; then literal `0` or `1` after the first controlled call' \
  '`RECORDING_S3_PREFIX` | Literal `temporary/easybell-recordings/v1/`' \
  '`PUBLIC_BASE_URL` | The service' \
  '`DEEPGRAM_API_KEY` | Dedicated Deepgram project key' \
  '`TWENTY_API_KEY` | Dedicated least-privilege recording key'; do
  grep -Fq "$required_recording_setting" "$environment_doc" || \
    fail "missing Easybell recording setting: $required_recording_setting"
done
for required_recording_contract in \
  '/easybell/recordings?token=…' \
  'https://api.eu.deepgram.com/v1/listen' \
  'http://cliproxy.railway.internal:8317/v1' \
  'gpt-6-sol' \
  'AWAITING_CHANNEL_MAPPING' \
  'per-job HMAC signature' \
  'SUMMARY_IN_FLIGHT' \
  'npm run admin -- retry' \
  'deletes the captured `VersionId`' \
  'never creates Calls'; do
  grep -Fq "$required_recording_contract" "$recording_runbook" || \
    fail "Easybell recording runbook is missing: $required_recording_contract"
done

inbox_runbook="$repo_root/docs/email-inbox.md"
for required_inbox_setting in \
  '`EMAIL_SYNC_ENABLED` | Initially literal `false`' \
  '`THROTTLE_RPM` | Literal `30`' \
  '`QUARANTINE_AFTER_MS` | Literal `21600000` (six hours)' \
  '`RETAIN_ORPHANS` | Literal `false`' \
  '`DELETE_GUARD_PCT` | Literal `20`' \
  '`FORCE_RECONCILE` | Normally unset' \
  '`TWENTY_API_KEY` | Dedicated least-privilege connector key'; do
  grep -Fq "$required_inbox_setting" "$environment_doc" || \
    fail "missing email inbox connector setting: $required_inbox_setting"
done
for required_inbox_contract in \
  'npm run admin -- reset-cursor' \
  'npm run admin -- reproject-all' \
  'metadata-only quarantine' \
  'Daily, perform two complete source-message ID crawls at least 10 minutes apart' \
  'single-use nonce' \
  'No message content or participant identity enters logs or Redis'; do
  grep -Fq "$required_inbox_contract" "$inbox_runbook" || \
    fail "email inbox runbook is missing: $required_inbox_contract"
done
grep -Fq 'FORCE_RECONCILE` is unset' "$inbox_runbook" || \
  fail 'email inbox runbook must check force authorization after Redis loss'
grep -Fq '"twenty-sdk": "2.55.0"' "$inbox_app_root/package.json" || \
  fail 'email inbox app twenty-sdk pin is not the approved server-family release'
grep -Fq '"twenty-client-sdk": "2.55.0"' "$inbox_app_root/package.json" || \
  fail 'email inbox app client SDK pin is not the approved server-family release'
grep -Fq 'defineApplication({' "$inbox_app_root/src/application.config.ts" || \
  fail 'email inbox app manifest must define the application explicitly'

(cd "$bridge_root" && npm ci --ignore-scripts)
(cd "$bridge_root" && npm test)
(cd "$bridge_root" && npm audit --omit=dev)
(cd "$connector_root" && npm ci --ignore-scripts)
(cd "$connector_root" && npm test)
(cd "$connector_root" && npm run typecheck)
(cd "$connector_root" && npm run build)
(cd "$connector_root" && npm audit --omit=dev)
(cd "$recording_ingest_root" && npm ci --ignore-scripts)
(cd "$recording_ingest_root" && npm test)
(cd "$recording_ingest_root" && npm run typecheck)
(cd "$recording_ingest_root" && npm run build)
(cd "$recording_ingest_root" && npm audit --omit=dev)
(cd "$inbox_connector_root" && npm ci --ignore-scripts)
(cd "$inbox_connector_root" && npm test)
(cd "$inbox_connector_root" && npm run typecheck)
(cd "$inbox_connector_root" && npm run build)
(cd "$inbox_connector_root" && npm audit --omit=dev)
(cd "$inbox_app_root" && npm ci --ignore-scripts)
(cd "$inbox_app_root" && npm run typecheck)
# The manifest builder is the only check that the SDK actually accepts the
# object, index, view, role and navigation definitions; a typecheck alone does
# not exercise it. It runs entirely offline and uploads nothing.
# Since twenty 2.52 the CLI lives in the `twenty` package and refuses to build
# without a non-empty yarn.lock, which it only packages for upload. This app
# has no runtime dependencies and is installed with npm, so the build runs in
# a scratch copy with a placeholder lockfile; never apply from that copy.
grep -Fq '"twenty": "2.55.0"' "$inbox_app_root/package.json" || \
  fail 'email inbox app twenty CLI pin is not the approved server-family release'
inbox_build_dir="$(mktemp -d)"
trap 'rm -rf "$inbox_build_dir"' EXIT
cp -R "$inbox_app_root/package.json" "$inbox_app_root/tsconfig.json" \
  "$inbox_app_root/application.config.ts" "$inbox_app_root/src" "$inbox_build_dir/"
ln -s "$inbox_app_root/node_modules" "$inbox_build_dir/node_modules"
printf '# placeholder for the offline manifest check; not a real lockfile\n' > "$inbox_build_dir/yarn.lock"
(cd "$inbox_build_dir" && ./node_modules/.bin/twenty --no-input --json app build) > "$inbox_build_dir/build.json" || \
  fail 'email inbox app manifest build failed'
python3 - "$inbox_build_dir/build.json" <<'PY' || fail 'email inbox app manifest was not produced'
import json
import sys

report = json.load(open(sys.argv[1]))
data = report.get("data", {})
manifest = data.get("manifest", {})


def require(condition: bool, message: str) -> None:
    if not condition:
        raise SystemExit(f"verify: email inbox app manifest {message}")


require(report.get("ok") is True, "build did not report success")
require(not data.get("warnings"), "build reported warnings")
objects = manifest.get("objects", [])
require([item.get("nameSingular") for item in objects] == ["inboxEmail"], "must define exactly the Email object")
relations = [field for field in manifest.get("fields", []) if field.get("type") == "RELATION"]
require(len(relations) == 2, "must define the Person and Company inverse relations")
indexes = manifest.get("indexes", [])
require(len(indexes) == 1 and indexes[0].get("isUnique") is True, "must define one unique sourceMessageId index")
views = manifest.get("views", [])
require(len(views) == 1 and views[0].get("name") == "Inbox", "must define the Inbox view")
sorts = views[0].get("sorts") or []
require(len(sorts) == 1 and sorts[0].get("direction") == "DESC", "Inbox view must sort descending")
navigation = manifest.get("navigationMenuItems", [])
require(
    len(navigation) == 1 and navigation[0].get("viewUniversalIdentifier") == views[0].get("universalIdentifier"),
    "sidebar entry must open the Inbox view",
)
roles = manifest.get("roles", [])
require(len(roles) == 1, "must define one default role")
require(not any(value for key, value in roles[0].items() if key.startswith("can")), "default role must grant no global flag")
require(not manifest.get("logicFunctions") and not manifest.get("permissionFlags"), "must not add logic functions or permission flags")
PY
# The metadata fallback is a first-class provisioning path, so its pinned
# toolchain and its types are verified here too.
(cd "$scripts_root" && npm ci --ignore-scripts)
(cd "$scripts_root" && npm run typecheck)

printf 'verify: all static checks passed\n'
