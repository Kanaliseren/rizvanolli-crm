# Easybell call connector handoff

## Task

Continue the Easybell AMI integration from the authenticated event-probe checkpoint. Implement, verify, and deploy one durable, idempotent Twenty `Call` record per logical telephone call, with optional exact Person and Company linking.

Use the server-side worktree at `/home/nand/rizvanolli-crm-easybell-checkpoint`. It is on branch `agent/easybell-call-connector`. Do not work in `/home/nand/rizvanolli-crm`: that `main` checkout contains unrelated uncommitted work.

## Current state

- The connector is deployed in Railway production and is connected, authenticated, and heartbeat-healthy.
- Easybell requires plaintext TCP on port 5039, exact `UserName` casing in the AMI Login action, and no `Events` header. The explicit plaintext acknowledgement remains mandatory.
- The production connector currently parses AMI frames but does not persist frames or write CRM records.
- The privacy-safe diagnostic observer has been stopped. No second AMI observer should be assumed to be running.
- No raw AMI payloads, phone numbers, credentials, or captured frame hashes were committed or written to logs.
- At this checkpoint, the focused connector suite has 13 passing tests, and its typecheck and build pass in the byte-identical Mac clone. The server host currently has no Node/npm, package manager, or container runtime, so direct server-side execution was unavailable. Provision an approved runtime or use the existing verified/deployment build path before continuing.

Production Railway target:

- Project: `rizvanolli-crm` (`51e37e1d-073f-4c09-af95-ff24b682d4d6`)
- Environment: `production` (`2f734f23-24bd-4683-9958-42aaa2dbf0ed`)
- Service: Easybell call connector (`f04a9b5a-ad33-408a-b420-717646f591f9`)
- Last verified deployment: `0e7d62ec-0a30-4606-98c4-2fcc7f0e7ed9` was reported as successful. Verify current state rather than relying on this historical value.

The final deployment ID above was copied from the prior operator notes. If Railway does not recognize it, treat the current service status as authoritative; do not guess or mutate another service.

## Verified provider behavior

Six real calls were observed. Identifiers below describe relationships only; no real numbers or raw frames were retained.

1. Incoming answered: one `Linkedid` covered a source leg and two destination legs. One destination emitted `ANSWER`; the unselected parallel leg emitted `CANCEL` with cause 26 (`Answered elsewhere`). The answered leg bridged and all legs later cleared normally.
2. Incoming missed: one source leg and two ringing destination legs shared a `Linkedid`. Neither answered or entered `Up`; both dial attempts ended `CANCEL`, followed by hangups. Cause 127 (`Interworking, unspecified`) appeared and must not by itself classify the call as answered.
3. Outgoing answered: two legs shared a `Linkedid`, progressed to `ANSWER`/`Up`, entered one bridge, and ended with normal cause 16.
4. Outgoing failed or rejected: the controlled invalid destination emitted `NOANSWER` and cause 1 (`Unallocated (unassigned) number`). A separate abandoned attempt emitted `PROGRESS`, then `CANCEL`/cause 127. Both are unanswered logical calls.
5. Blind transfer: the call emitted `BlindTransfer`, hold/music-on-hold activity, teardown of the original bridge, a new destination leg under the same `Linkedid`, `ANSWER`, a new bridge, and normal clearing. The transfer must remain one CRM Call.
6. Parallel ring: two destination legs shared one `Linkedid`; one emitted `ANSWER`, the other `CANCEL`/cause 26 (`Answered elsewhere`), with a single completed bridge. This must produce one answered CRM Call, not one answered and one missed Call.

Consequences:

- Correlate by logical-call identity, primarily `Linkedid`, while tracking every `Uniqueid`/destination leg.
- The first `Hangup`, `DialEnd`, bridge leave, or cancelled parallel leg is not the logical end.
- Finalize only after every known leg is terminal and a short quiet window has elapsed; cancel finalization if another related leg appears.
- Any actual answer/connected bridge makes the logical call answered. Cause 26 on a sibling leg is not a missed call.
- A transfer creates new legs but must not create another CRM Call.

## Twenty data model already present

The production workspace has a custom `Call` object with these active fields:

- `providerCallKey`, `providerCallId`
- `externalPhoneE164`, `internalExtension`
- `durationSeconds`, `startedAt`, `answeredAt`, `endedAt`
- `direction`: `INBOUND` or `OUTBOUND`
- `status`: `ANSWERED` or `UNANSWERED`
- `matchStatus`: `MATCHED`, `NO_MATCH`, `AMBIGUOUS`, or `ANONYMOUS`
- `summary`
- optional `personId` and `companyId`

`providerCallKey` is not declared unique in metadata. Do not rely on a database uniqueness constraint that does not exist. Serialize delivery through Redis and make retries perform an exact provider-key lookup before create/update. Treat more than one existing Call for a provider key as an error requiring reconciliation, not permission to create another duplicate.

People use the composite `phones` field. Link the Call only when the normalized external number matches exactly one Person across primary and additional phone values. Set `companyId` from that Person only when the Person has a Company. Zero matches remain unlinked with `NO_MATCH`; multiple matches remain unlinked with `AMBIGUOUS`; unavailable/withheld caller identity is `ANONYMOUS`. Never create a Person from AMI data.

## Required pipeline

```text
Easybell AMI
-> correlate every leg of one logical call
-> finalize once after terminal quiet period
-> normalize and classify the external number
-> durable Redis AOF outbox
-> idempotent Twenty Call find/create-or-update
-> optional exact Person and Company link
```

Use the existing email bridge's Redis AOF outbox as the repository pattern. Persist only the normalized finalized-call envelope required for delivery, never raw AMI frames. Use bounded retry, an inspectable dead-letter state, and privacy-safe structured logs containing only opaque job IDs and operational status.

Direction and external/internal number selection must be backed by explicit configuration or provider fields proven from a fresh privacy-safe observation. Do not guess from number length or from the number of legs.

## Relevant files

- `services/easybell-call-connector/src/ami.ts` — AMI session, exact Easybell Login shape, reconnect, ping/pong, and frame emission.
- `services/easybell-call-connector/src/frames.ts` — bounded AMI frame decoder and field access.
- `services/easybell-call-connector/src/config.ts` — guarded transport and runtime configuration.
- `services/easybell-call-connector/src/index.ts` — currently connection/health wiring only; no persistence yet.
- `services/easybell-call-connector/src/health.ts` — liveness/readiness behavior.
- `services/easybell-call-connector/test/ami.test.ts` — regression proof for exact Login field casing and headers.
- `services/email-bridge/src/outbox.js` — established Redis AOF durability, claim/retry/dead-letter pattern.
- `services/email-bridge/src/worker.js` — established bounded worker retry pattern.
- `docs/easybell-call-connector.md` — connector production runbook.
- `docs/architecture.md` and `docs/environment.md` — ownership, retention, and Railway configuration boundaries.

## What was tried

- A short-lived local diagnostic listener captured ordinary cases but stopped before one transfer attempt completed. It was replaced with a tmux-hosted observer on `riz-server`, which captured the remaining cases reliably. That observer was explicitly logged off after the sixth scenario.
- The production service has intentionally remained a probe. No partial CRM writer was deployed, so there is no outbox state or CRM cleanup to inherit.
- Twenty's connected tool confirmed the Call field schema. No CRM records or metadata were changed during that inspection.

## Acceptance criteria

- [ ] Focused tests model all six verified scenarios, including multi-leg parallel ring and blind transfer.
- [ ] Exactly one finalized logical-call envelope is emitted per `Linkedid`.
- [ ] The finalized envelope contains normalized data only; no raw AMI frame is persisted or logged.
- [ ] Redis AOF persistence is confirmed before an envelope is considered accepted for delivery.
- [ ] Twenty delivery is retry-safe and does not duplicate a Call after an uncertain create response.
- [ ] Exact phone matching links one Person and its optional Company; zero/multiple/anonymous cases remain unlinked with the correct `matchStatus`.
- [ ] Retry and dead-letter behavior is bounded and operationally inspectable without exposing phone numbers.
- [ ] Connector tests, typecheck, build, and applicable repository verification pass.
- [ ] Only the exact Railway production connector above is configured/deployed, with no public domain or TCP proxy added.
- [ ] Deployment reaches terminal success and AMI readiness remains healthy.
- [ ] A new user-authorized real call proves one correct Twenty Call; do not backfill or synthesize production Calls.

## Constraints

- Read the repository instructions and deployment runbook before implementation or Railway changes.
- Preserve unrelated dirty work in the server's main checkout.
- Do not commit credentials, phone numbers, raw AMI frames, payload hashes, cookies, or API keys.
- Do not create People from calls.
- Do not infer logical completion from the first child-leg terminal event.
- Do not add public networking to Redis, Twenty worker, or this connector.
- Do not push, open a PR, or merge unless the user explicitly requests it.
