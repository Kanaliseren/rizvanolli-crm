# Easybell call connector

The private `easybell-call-connector` service consumes Easybell AMI events and synchronizes one Twenty `Call` for each logical telephone call. It never receives public traffic, logs authenticated frames or phone numbers, or creates People or Companies.

The approved implementation issue is [Kanaliseren/rizvanolli-crm#28](https://github.com/Kanaliseren/rizvanolli-crm/issues/28). Do not add provider credentials, captured raw frames, phone numbers, internal-number maps, or API keys to the issue or repository.

## Deployment shape and ownership

- One Railway replica in Amsterdam, with no public domain or TCP proxy.
- Railway Static Outbound IPs enabled; every assigned IPv4 address must remain on Easybell's allowlist.
- Easybell uses plaintext TCP on port 5039. Plaintext requires both `AMI_TLS=false` and `AMI_ALLOW_PLAINTEXT=I_UNDERSTAND`; there is no fallback.
- Easybell's PhoneSuite-compatible Login requires the exact `UserName` field casing and no `Events` header; conventional `Username` or any `Events` value is silently rejected.
- Easybell owns live call-event truth. In-memory correlation groups every `Uniqueid` and destination leg under one `Linkedid`.
- A finalized normalized call enters the private Redis AOF outbox only after `WAITAOF` confirms a local fsync. Redis owns delivery state, not canonical call history.
- Twenty owns synchronized Calls. The connector reads People and Companies and read/creates/updates Calls through one dedicated API role. It cannot create or edit People or Companies, delete records, or change metadata.

`/healthz` is liveness. `/readyz` requires a connected, authenticated, fresh AMI stream and, when call sync is enabled, a ready Redis dependency. Redis must run with AOF and `noeviction` as documented in `docs/bootstrap.md`.

## Correlation and matching invariants

The connector correlates primarily by `Linkedid`, tracks every observed `Uniqueid` and `DestUniqueid`, and finalizes only after an observed dial begins, every known leg is terminal, and `CALL_QUIET_PERIOD_MS` passes in silence. A new related leg cancels pending finalization. `DialEnd: ANSWER` or an `Up` channel makes the entire logical call answered; a generic bridge event alone does not. A cancelled sibling, including cause 26, cannot turn an answered logical call into a missed call. Transfers under the same `Linkedid` remain one Call.

In-flight calls are discarded whenever the AMI connection drops because an observation gap could otherwise turn an answered call into an incorrect `UNANSWERED` record. Unknown or incomplete sequences are dropped instead of guessed. Stale calls and finalized-call keys expire, and hard entry limits bound memory during malformed or unexpectedly high-volume event streams.

Direction is never inferred from number length or leg count. `AMI_SOURCE_NUMBER_FIELDS` and `AMI_DESTINATION_NUMBER_FIELDS` declare the ordered fields established by the provider review. `AMI_INTERNAL_NUMBER_MAP_JSON` maps their exact internal values to the canonical extension stored in Twenty. Calls without one internal and one external endpoint are discarded with an opaque correlation-failure job ID instead of being guessed.

## Twenty two-state Status contract

The Call `status` field is the sole Kanban grouping and integration field. Its only option values and labels are:

| Value | Label |
| --- | --- |
| `ANSWERED` | Answered |
| `UNANSWERED` | Unanswered |

The provider's raw `DialStatus: ABORT`, `NOANSWER`, `BUSY`, `CHANUNAVAIL`, `CONGESTION`, or `CANCEL` values are evidence used by the classifier; they are never Twenty field values. The connector persists only finalized classifications to Call `status`. It never writes Call `outcome` or converts an incomplete or ambiguous event sequence into a default `UNANSWERED` record.

For the one-time live metadata change, first inventory active Call records and abort rather than guessing if any active Status is null or outside `ANSWERED`/`UNANSWERED`. Preserve existing Outcome data, then deactivate the legacy Outcome field through Twenty's metadata API so it no longer appears on Call records or views. Do not destructively delete the field, rewrite its historical values, or force unknown statuses on deleted records without a separately reviewed retention decision. The Company and Person Calls Kanbans must each have exactly the matching Answered and Unanswered groups and sort Call Date descending within both groups. Read back the Status options, Outcome field inactive/hidden state, view groups, group visibility, and descending sort after the supported mutation completes its cache invalidation. This metadata operation does not enable CRM writes in the Easybell connector.

External numbers are normalized to E.164 with `PHONE_DEFAULT_COUNTRY=NL`. The connector first scans the Person `phones` composite across the primary value and every additional value. Exactly one normalized Person match sets `personId`, plus `companyId` only when that Person has a Company. A unique Person match wins even when the same number is stored on a Company, and multiple Person matches are `AMBIGUOUS`; neither case falls through to Company matching, though an `AMBIGUOUS` number can still be resolved by unanimous linked history as described below.

Only zero Person matches allow a Company fallback. The production workspace's Company field is the singular `phone` composite, with `primaryPhoneNumber`, `primaryPhoneCountryCode`, `primaryPhoneCallingCode`, and `additionalPhones`. Exactly one normalized Company match sets only `companyId`; multiple Company matches stay unlinked as `AMBIGUOUS`, and zero remain `NO_MATCH`. Unavailable identity stays unlinked as `ANONYMOUS` without reading either object. The connector never creates or edits People or Companies.

When the phone fields leave a number `NO_MATCH` or `AMBIGUOUS` without a Person, the connector reads every Call with the same `externalPhoneE164` whose own `matchStatus` is `NO_MATCH` or `AMBIGUOUS` yet carries a Person or Company: the connector never links such a Call itself, so that link is an operator's. If every such Call names the same Person, the new Call links that Person (and their Company); if none names a Person but all name one Company, it links that Company; it records `matchStatus=MATCHED`. Disagreeing history, including a company-only link to another Company, history consisting only of the Call being re-synchronized, or history longer than five pages of sixty, changes nothing. Links on `MATCHED` Calls are excluded on purpose: they came from the phone fields and must not outlive a corrected number. This turns one manual correction into a durable rule without writing to People or Companies, and a unique phone-field match still takes precedence over history.

Every finalized classification is logged as `call_finalized` with the opaque job id, `callStatus`, `direction`, `answerEvidence` (`dial_answer` for `DialEnd: ANSWER`, `channel_up` for an `Up` channel), the numeric Q.850 `hangupCauses`, the leg count, and `talkSeconds`. These fields hold no numbers or identities. They exist because a carrier that answers only to play a busy announcement or voicemail greeting produces a genuine `ANSWERED` here; recording ingest reclassifies such calls from the transcript, and this log is the evidence trail when the two disagree.

## Idempotency, retry, and privacy

`providerCallKey` is SHA-256 of the stable account namespace and `Linkedid`. Because the field is not protected by a Twenty uniqueness constraint, the single Redis worker performs an exact provider-key lookup limited to two records before every create or update. Zero records permits create, one permits update, and two requires reconciliation and dead-letters without creating another record. If a create succeeds but its response is lost, the retry finds and updates that record.

Only the normalized finalized-call envelope is stored in Redis. No AMI frame is persisted. Delivery retries at most 12 times with bounded exponential jitter and for no longer than six days. Queued data and metadata-only dead-letter indexes expire within seven days. Successful content is removed and replaced by a payload-hash deduplication tombstone. Structured logs allow only opaque job IDs and operational fields.

Inspect or operate dead letters from a private Railway shell:

```bash
npm run admin -- list
npm run admin -- retry <64-character-job-id>
npm run admin -- discard <64-character-job-id>
```

`list` returns only job ID, attempt, category, and creation time. Verify a retry is safe against Twenty before requeueing. More than one Twenty Call for the same provider key requires manual reconciliation; do not use retry as permission to create another record.

## Rollout

1. Deploy with `CALL_SYNC_ENABLED=false`. Keep the existing explicit plaintext acknowledgement and AMI credentials sealed.
2. Verify the exact project, production environment, connector service, one Amsterdam replica, no public networking, and all static outbound IP assignments before any Railway mutation.
3. Confirm Redis AOF and `noeviction`, then give the connector the existing private `REDIS_URL` reference.
4. Create a dedicated Twenty API key whose role can read People and Companies and read/create/update Calls, but cannot create or edit People or Companies, delete records, or access metadata/settings. Store it only as `TWENTY_API_KEY`.
5. Set a permanent `EASYBELL_ACCOUNT_NAMESPACE`, `PHONE_DEFAULT_COUNTRY=NL`, `CALL_QUIET_PERIOD_MS=5000`, and `TWENTY_BASE_URL=https://crm.rizvanolli.com`.
6. From a fresh privacy-safe observation, set the exact source/destination field lists and sealed internal-number map. Do not copy observed values into tickets, logs, or Git.
7. Enable `CALL_SYNC_ENABLED=true` and wait for deployment terminal success. Confirm `/readyz` and privacy-safe connection/outbox logs.
8. With new user authorization, make one non-sensitive real call. Verify exactly one Twenty Call, correct direction/status/times, exact Person or Company relation according to the precedence rules above, and no phone number in logs. Do not backfill or synthesize Calls.
9. Exercise answered, missed, failed, transfer, and parallel-ring cases before declaring rollout complete. Inspect dead letters after each controlled case.

Changing Railway Static Outbound IPs requires a redeploy before egress uses the new assignment. Recheck the assignment and Easybell allowlist together.

## Recovery and rollback

To stop ingest while allowing an existing outbox to drain, set `AMI_CONNECT_ENABLED=false` and leave call sync configured. To stop Twenty delivery too, set `CALL_SYNC_ENABLED=false` after inspecting queued/dead state. Revoke the Easybell credential or remove the connector IP allowlist if a provider-side cutoff is required. Revoke the Twenty API key for a CRM-side cutoff. Retain existing Call records unless a separate removal plan is approved.

There is no downtime-recovery claim until Easybell confirms a supported CDR/history API. Calls that occur while the AMI connector is unavailable cannot be guaranteed to appear later.
