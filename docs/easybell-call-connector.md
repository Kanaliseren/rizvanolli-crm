# Easybell call connector

The `easybell-call-connector` service is the private, outbound-only bridge between Easybell AMI and Twenty. The staged production deployment validates the provider transport and runs an experimental `ANSWERED` or `UNANSWERED` candidate classifier. It never logs authenticated AMI frames or provider call identifiers, and it does not yet write to Twenty.

The approved implementation issue is [Kanaliseren/rizvanolli-crm#28](https://github.com/Kanaliseren/rizvanolli-crm/issues/28). Do not add provider credentials, captured raw frames, phone numbers, or API keys to the issue or repository.

## Deployment shape

- One Railway replica in Amsterdam.
- No public domain and no TCP proxy.
- Railway Static Outbound IPs enabled; every assigned IPv4 address must be on Easybell's allowlist.
- `AMI_CONNECT_ENABLED=false` until the allowlist and credentials have been configured.
- Easybell uses plaintext TCP on port 5039. Plaintext remains an explicit configuration requiring both `AMI_TLS=false` and `AMI_ALLOW_PLAINTEXT=I_UNDERSTAND`; there is no automatic fallback.
- `/healthz` is liveness and remains healthy while the connector is staged. `/readyz` returns 503 until AMI is authenticated and the frame stream is fresh.

Enabling or changing Railway Static Outbound IPs requires a redeploy before egress uses the assignment. Recheck the Railway static-IP status after the redeploy and keep the Easybell allowlist synchronized with all returned addresses.

## Staged rollout

1. Deploy with `AMI_CONNECT_ENABLED=false`.
2. Enable Railway Static Outbound IPs and redeploy.
3. Add all assigned IPv4 addresses to Easybell's AMI allowlist.
4. Generate a dedicated read-only AMI credential when Easybell supports that scope. Store it only as sealed Railway variables.
5. Set `AMI_USERNAME` and `AMI_SECRET`.
6. Set `AMI_TLS=false` and `AMI_ALLOW_PLAINTEXT=I_UNDERSTAND`. Easybell's PhoneSuite-compatible Login requires the exact `UserName` field casing and no `Events` header; conventional `Username` or any `Events` value is silently rejected.
7. Set `AMI_CONNECT_ENABLED=true` and redeploy.
8. Confirm `/readyz` is healthy and the logs contain connection state or candidate status only, never authenticated AMI frames or identifiers.
9. Perform controlled inbound answered/missed, outbound answered/busy/unanswered, transfer, parallel-ring, and forward scenarios while comparing provider-side diagnostics with the connector's privacy-safe candidate classification logs.
10. Document the validated event mapping without copying raw identifiers or telephone numbers.
11. Implement and review the idempotent Redis/Twenty writer in a follow-up change before enabling CRM writes. Call `status` is the single classification source of truth: a call with answer evidence becomes `ANSWERED`, while a completed call with no answer evidence becomes `UNANSWERED`. The writer must not write the legacy Call `outcome` field.

Do not infer final call state from the first `Hangup`: transfers and parallel ringing can create multiple channel legs. Do not create People from telephone numbers. Only link a Call when one normalized Person phone number matches; leave zero or multiple matches unlinked.

## Expected staged behavior

The connector subscribes to AMI call events to validate a live authenticated stream and stage the two-state Status mapping. It correlates `Linkedid`, `DestLinkedid`, `Uniqueid`, and `DestUniqueid` aliases in bounded memory, waits for every known channel leg to hang up, and applies a quiet period before producing a candidate classification. A `DialEnd` completes one dial action; it does not by itself prove that a transferred, forwarded, or parallel logical call is finished. The classifier therefore requires observed dial-begin evidence, recognized terminal results for every observed attempt before calling a call `UNANSWERED`, and every known leg hanging up. An `ANSWER` dial result is monotonic answer evidence once all known legs end. Generic bridge events are not sufficient evidence. Unknown or incomplete sequences are dropped instead of guessed. Only the candidate status is logged. Frame fields, values, hashes, raw responses, event payloads, and provider identifiers are never logged.

In-flight calls are deliberately discarded whenever the AMI connection drops because a missed answer event could otherwise turn an answered call into an incorrect `UNANSWERED` result. Stale calls and completed-call aliases expire, and hard entry limits bound memory during malformed or unexpectedly high-volume event streams. This safety behavior means the staged classifier may omit a call around a connection interruption; it must not guess. A leg first observed after the quiet window is currently suppressed as a duplicate, so controlled Easybell traces must validate the quiet window before CRM writes. Any later writer must be idempotent and either delay persistence until the validated sequence is complete or support a monotonic `UNANSWERED` to `ANSWERED` correction.

## Twenty two-state Status contract

The Call `status` field is the sole Kanban grouping and integration field. Its only option values and labels are:

| Value | Label |
| --- | --- |
| `ANSWERED` | Answered |
| `UNANSWERED` | Unanswered |

The provider's raw `DialStatus: ABORT`, `NOANSWER`, `BUSY`, `CHANUNAVAIL`, `CONGESTION`, or `CANCEL` values are evidence used by the classifier; they are never Twenty field values. A future CRM writer must persist only finalized classifications to Call `status`. It must never write Call `outcome` or convert an incomplete or ambiguous event sequence into a default `UNANSWERED` record.

For the one-time live metadata change, first inventory active Call records and abort rather than guessing if any active Status is null or outside `ANSWERED`/`UNANSWERED`. Preserve existing Outcome data, then deactivate the legacy Outcome field through Twenty's metadata API so it no longer appears on Call records or views. Do not destructively delete the field, rewrite its historical values, or force unknown statuses on deleted records without a separately reviewed retention decision. The Company and Person Calls Kanbans must each have exactly the matching Answered and Unanswered groups and sort Call Date descending within both groups. Read back the Status options, Outcome field inactive/hidden state, view groups, group visibility, and descending sort after the supported mutation completes its cache invalidation. This metadata operation does not enable CRM writes in the Easybell connector.

Readiness fails when AMI is disconnected, unauthenticated, or has produced no frame or Pong for the configured stale interval. Authentication and heartbeat timeouts destroy the socket so the bounded reconnect path can recover. Liveness remains independent so operators can inspect a staged or failing deployment without Railway repeatedly replacing a healthy process.

## Rollback

Set `AMI_CONNECT_ENABLED=false` first. This closes the provider connection while preserving the Railway service and static-IP assignment. If necessary, revoke the Easybell credential and remove the Railway IPs from the Easybell allowlist. Do not disable Railway Static Outbound IPs unless the allowlist has also been reviewed; changing the assignment affects the source addresses used after the next redeploy.

There is no claim of downtime recovery until Easybell confirms a supported CDR/history API. Without one, calls occurring while the connector is unavailable cannot be guaranteed to appear later.
