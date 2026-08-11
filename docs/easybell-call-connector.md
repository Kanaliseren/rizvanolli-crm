# Easybell call connector

The `easybell-call-connector` service is the private, outbound-only bridge between Easybell AMI and Twenty. The initial production deployment is intentionally a probe: it validates the provider's TLS transport and captures anonymized event shapes before any event-to-Call mapping is enabled.

The approved implementation issue is [Kanaliseren/rizvanolli-crm#28](https://github.com/Kanaliseren/rizvanolli-crm/issues/28). Do not add provider credentials, captured raw frames, phone numbers, or API keys to the issue or repository.

## Deployment shape

- One Railway replica in Amsterdam.
- No public domain and no TCP proxy.
- Railway Static Outbound IPs enabled; every assigned IPv4 address must be on Easybell's allowlist.
- `AMI_CONNECT_ENABLED=false` until the allowlist and credentials have been configured.
- TLS by default. Plaintext requires both `AMI_TLS=false` and `AMI_ALLOW_PLAINTEXT=I_UNDERSTAND`; there is no automatic fallback.
- `/healthz` is liveness and remains healthy while the connector is staged. `/readyz` returns 503 until AMI is authenticated and the frame stream is fresh.

Enabling or changing Railway Static Outbound IPs requires a redeploy before egress uses the assignment. Recheck the Railway static-IP status after the redeploy and keep the Easybell allowlist synchronized with all returned addresses.

## Staged rollout

1. Deploy with `AMI_CONNECT_ENABLED=false`.
2. Enable Railway Static Outbound IPs and redeploy.
3. Add all assigned IPv4 addresses to Easybell's AMI allowlist.
4. Generate a dedicated read-only AMI credential when Easybell supports that scope. Store it only as sealed Railway variables.
5. Set `AMI_USERNAME`, `AMI_SECRET`, and a cryptographically random `PROBE_HASH_KEY` of at least 32 bytes.
6. Keep `AMI_TLS=true` unless an operator has explicitly approved a plaintext provider test. For that test only, set `AMI_TLS=false` and `AMI_ALLOW_PLAINTEXT=I_UNDERSTAND`.
7. Set `AMI_CONNECT_ENABLED=true` and redeploy.
8. Confirm `/readyz` is healthy and the logs contain anonymized event names only.
9. Perform controlled inbound answered/missed, outbound answered/busy/unanswered, transfer, parallel-ring, and forward scenarios.
10. Document the event mapping without copying raw identifiers or telephone numbers.
11. Implement and review the idempotent Redis/Twenty mapping in a follow-up change before enabling CRM writes.

Do not infer final call state from the first `Hangup`: transfers and parallel ringing can create multiple channel legs. Do not create People from telephone numbers. Only link a Call when one normalized Person phone number matches; leave zero or multiple matches unlinked.

## Expected probe behavior

The probe subscribes to AMI call events and records event semantics. It retains values for a small set of non-personal fields such as `Event`, `Response`, `DialStatus`, and `ChannelStateDesc`. Every other value is replaced with a keyed, 16-character HMAC prefix. The HMAC key never appears in logs.

Readiness fails when AMI is disconnected, unauthenticated, or has produced no frame or Pong for the configured stale interval. Liveness remains independent so operators can inspect a staged or failing deployment without Railway repeatedly replacing a healthy process.

## Rollback

Set `AMI_CONNECT_ENABLED=false` first. This closes the provider connection while preserving the Railway service and static-IP assignment. If necessary, revoke the Easybell credential and remove the Railway IPs from the Easybell allowlist. Do not disable Railway Static Outbound IPs unless the allowlist has also been reviewed; changing the assignment affects the source addresses used after the next redeploy.

There is no claim of downtime recovery until Easybell confirms a supported CDR/history API. Without one, calls occurring while the connector is unavailable cannot be guaranteed to appear later.
