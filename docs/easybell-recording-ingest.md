# Easybell recording ingest

The `easybell-recording-ingest` service is the only public ingress added for call recording. Easybell's public documentation says the iOS app uploads one completed multichannel WAV with HTTP `PUT`, while the production iOS build observed during the controlled rollout used `POST`. The service accepts both methods through the same authenticated handler, stores the recording privately, correlates it to exactly one existing AMI-created Twenty Call, transcribes it through Deepgram EU, summarizes it through private CLIProxyAPI, updates that Call, optionally creates linked follow-up Tasks, and deletes the exact S3 object version. It never creates Calls, People, Companies, or a permanent recording reference.

## Fixed boundaries

- One Railway replica in Amsterdam. Only this service receives a new public HTTP domain; the AMI connector, CLIProxyAPI, Redis, S3, databases, Twenty worker, email connectors, and bridge remain private.
- The public route is `/easybell/recordings?token=…`. The token is deliberately a query value rather than a path segment because Railway edge logs record paths. Application logs discard URLs, query values, headers, identities, phone data, transcripts, and provider responses.
- `POST` and `PUT` are method aliases only at that exact route. They share authentication, admission, WAV validation, storage, deduplication, and limits; every other method remains rejected.
- Nand and Dren have different high-entropy rotatable upload tokens. The token chooses one sealed, comma-separated list of internal extensions; the list must contain every `internalExtension` value the AMI connector stores for that employee, because the connector maps outbound calls to the shared outbound line and inbound calls to the employee's own extension. Both lists may overlap when Easybell registers the employee devices under one shared phone user. Neither value enters Git or logs.
- Uploads are strict RIFF/WAVE, PCM, two-channel, 16 kHz, 16-bit audio. `blockAlign=4`, `byteRate=64000`, declared lengths, chunk boundaries, exact file size, a 240 MB byte ceiling, and a one-hour duration ceiling are enforced while streaming.
- Redis AOF with `noeviction` durably owns the seven-day job and HMAC-based deduplication window. Admission returns success only after S3 persistence and `WAITAOF`. Five-minute owner leases, heartbeats, revision compare-and-swap transitions, and bounded retries prevent concurrent workers from advancing one job.
- The dedicated S3 credential is limited to the fixed `temporary/easybell-recordings/v1/` prefix. The lifecycle makes current versions noncurrent at day six and removes noncurrent versions one day later. The service deletes exact versions at 6.5 days on a six-hour sweep; a sweep failure immediately fails readiness and stops new admission. Successful processing deletes the captured `VersionId`, not merely the current object key.
- Deepgram calls only `https://api.eu.deepgram.com/v1/listen` with Nova-3, `language=nl` (monolingual Dutch; the earlier `multi` code-switching mode transcribed Dutch noticeably worse), `multichannel=true`, `smart_format=true`, and the committed Dutch valuation-domain keyterms. It delivers the validated two-channel result to an asynchronous callback authenticated by a per-job HMAC signature; the reusable signing secret never enters the callback URL. Every result must carry a provider UUID. A valid result remains usable when one participant's track contains no recognized speech; the absent track is never treated as agreement, rejection, or interest. An unconfirmed submission waits 30 minutes for that callback before a bounded replay, avoiding immediate duplicate paid work after a lost response. No diarization, summarization, or intelligence add-on is enabled. Each track's words are grouped into turns independently before chronological interleaving, so brief overlapping speech does not fragment a sentence. Transcript lines are labelled with the uploading employee's first name (from the upload token) and the linked Person's first name read from the correlated Call, falling back to `Medewerker`/`Klant`; the same labels are passed to the summarizer.
- CLIProxyAPI is reached only at `http://cliproxy.railway.internal:8317/v1` with `gpt-6-sol` at Medium reasoning effort. No OAuth material or proxy API key is copied into this service. Before the one model request, Redis durably checkpoints `SUMMARY_IN_FLIGHT`. If the process or response is lost, automatic recovery marks the job Failed instead of repeating potentially paid work; an operator may explicitly authorize a retry. The request key header is advisory and is not the idempotency boundary. Structured Dutch output is rejected unless it passes the committed Zod schema.
- The runtime Twenty key can read Calls and the Person/Company relations needed for verification and update Calls. When `CREATE_FOLLOW_UP_TASKS=true` it additionally reads Task Targets and creates Tasks and Task Targets. It cannot create Calls; create/edit People or Companies; delete records; or access metadata/settings.

## Correlation and channel mapping

The AMI connector remains the sole Call creator and phone matcher. Its exact policy remains authoritative: one Person match links that Person and their Company; zero Person matches plus one Company match links only the Company; ambiguous or unknown numbers remain unlinked. Recording ingest never repeats or changes those master-data decisions.

Correlation considers only answered Calls whose `internalExtension` is in the upload token's configured extension list, a narrow end/upload window, recording duration versus `answeredAt` to `endedAt`, AMI duration, and provider identifiers. Exactly one candidate is required. The Call may be `NO_MATCH`, `AMBIGUOUS`, or `ANONYMOUS`: its transcript and summary still populate the Call, and an operator can link the correct Person and Company later. Zero or multiple candidates retry and eventually fail for review; the service never creates a fallback Call or guesses between candidates.

Easybell documents separate tracks but not their order. Until the first controlled call proves the employee channel, the job stores a neutral `Kanaal 1` / `Kanaal 2` transcript on the uniquely correlated Call and waits in `AWAITING_CHANNEL_MAPPING`; it does not summarize or delete audio. After the operator sets `EMPLOYEE_CHANNEL_INDEX=0` or `1`, processing resumes from the stored channel words without buying a second transcription. The final transcript uses `Medewerker` and `Klant` labels with timestamps.

## Follow-up Tasks

The summary model returns up to five `actiepunten`, each with an `owner`, a `kind` (`EMAIL`, `CALL`, `MEETING`, `OTHER`), an optional `deadline` derived from the agreed moment relative to the call end in `Europe/Amsterdam`, and a `preparation` text for employee-owned items: a full Dutch draft e-mail for `EMAIL`, or talking points for `CALL` and `MEETING`. A call in which the employee promises to e-mail today and call back next week therefore yields two employee action items, not one.

The Call's `nextAction` lists every employee-owned action item, earliest deadline first, with a short Dutch date. It falls back to the single model `nextAction` only when no employee action item exists.

With `CREATE_FOLLOW_UP_TASKS=true` the `UPDATING_TWENTY` stage creates one Twenty Task per explicitly owned action item after the Call update succeeds. Employee-owned items become the employee's to-do; customer-owned items become a `Controleren` Task for the employee to check whether the customer did what they promised. Each Task is `TODO`, carries `dueAt` from the deadline, is assigned to the uploading employee when `NAND_WORKSPACE_MEMBER_ID` or `DREN_WORKSPACE_MEMBER_ID` is set, and is linked to the Call and any Person or Company already known at processing time. Linking an unmatched Call later does not add Person or Company targets to existing Tasks. The body holds the agreement, the deadline in words, the draft e-mail or talking points, and a pointer to the Call. Retries are safe: no Task is created when the Call already has any Task target. Items with owner `ONBEKEND` never become Tasks. Enabling the flag requires first widening the recording role to create Tasks and Task Targets and read Task Targets; the earlier role must not be widened further.

## Twenty Call fields

Provision these fields through the reviewed Twenty metadata path before deployment:

| Name | Type | Values |
| --- | --- | --- |
| `name` / Title | Text | Short Dutch description of the subject; `Gesprek` before summarization or `Niet opgenomen` for unanswered calls |
| `transcript` / Transcript | Rich text | Timestamped spoken Dutch/English |
| `summary` / Summary | Rich text | Compact Dutch summary with software, valuation markets, disposition reason, actions, and evidence-backed CRM suggestions |
| `nextAction` / Next Action | Text | Dutch action |
| `followUpAt` / Follow Up At | Date/time | Explicit model date or null |
| `outcome` / Outcome | Select | Follow-up needed, Appointment made, Information provided, Not interested, No action |
| `language` / Language | Select | Dutch, English, Mixed |
| `processingStatus` / Processing Status | Select | Uploaded, Transcribing, Summarizing, Complete, Failed |

The old deactivated text Summary must be preserved as inactive `Legacy Summary` metadata under a non-conflicting name before the rich-text Summary is created. Production inventory found a historical legacy Outcome value that cannot be mapped without guessing, so the old select must likewise remain inactive as `Legacy Outcome`; create a new Outcome field with exactly the five settled options. The AMI connector does not write Summary or Outcome.

## Rollout and controlled tests

1. Merge the independently reviewed pull request and deploy only that `main` result.
2. Read back the production Railway project, environment, service root/config, Amsterdam replica, private dependencies, variables-by-name, and networking immediately before every mutation. Never list secret values.
3. Provision and read back Twenty fields and the dedicated role/key. Seal the key in Railway without displaying it again.
4. Provision the prefix-scoped S3 principal and committed six-day-plus-one-day lifecycle. Read the applied rule back, verify a synthetic object is private, and verify an exact version delete removes the version.
5. Create the Railway service with `/services/easybell-recording-ingest` as root and `/services/easybell-recording-ingest/railway.json` as config. Add exactly one public domain and verify every previously private service remains private.
6. Seal all variables from `docs/environment.md`. Wait for deployment terminal `SUCCESS`; verify public `/healthz` and `/readyz`.
7. Send a synthetic invalid upload and confirm Railway HTTP logs contain only the fixed path, never the query token. Application logs must contain only opaque job/operational fields.
8. Give each Upload URL directly to the user, never through logs, Git, issues, pull-request text, or screenshots. Pause for Easybell iOS configuration: record all calls; multichannel; 16 kHz PCM16 WAV; seven-day local retention; completed-recording Upload URL.
9. Run Nand → Dren first. Observe only method, fixed path, response status, byte count/duration, opaque job ID, state, and latency. Determine the employee channel by inspecting the neutral transcript without reproducing it. Set `EMPLOYEE_CHANNEL_INDEX`, redeploy, and let the job finish.
10. Run Dren → Nand. For each test verify exactly one existing Call, employee extension, external Person/Company, two labelled speakers, Dutch structured summary, all structured fields, `Complete`, no duplicate Call, exact temporary audio deletion, and privacy-safe logs.
11. Report transcription wall latency, Deepgram audio duration times two billed channels, approximate cost at `$0.696` per actual call-hour, and only privacy-safe Easybell upload behavior learned.

Final failure after a unique Call is known sets Processing Status to Failed and retains audio/job for bounded retry with absolute seven-day expiry. A valid Deepgram result with no recognized speech on either track is durably accepted and acknowledged with HTTP 202, then fails once as `callback_contains_no_speech` before transcript writes or summarization. It never automatically buys another transcription; an operator retry resumes from the retained empty result. Ambiguous correlation cannot safely identify a Call to mark Failed, so only the opaque job fails. No approved operational notification path exists without broadening another service's credentials; failures are monitored through Railway until a separately reviewed notification route is approved.

Operators can inspect and resume retained failures without reading content:

```bash
npm run admin -- list
npm run admin -- retry <opaque-job-id>
```

The list output contains only the opaque job ID, stage, attempt count, timestamp, and operational category. A retry resumes the checkpointed stage and cannot extend the original seven-day expiry. A job that failed as `call_not_uniquely_correlated` because the Call was stored under an extension missing from the token's list can be retried after widening `NAND_INTERNAL_EXTENSION` or `DREN_INTERNAL_EXTENSION` and redeploying; correlation reads the live list, not the value persisted at upload time. Retrying `cliproxy_result_unconfirmed` is an explicit authorization to make one new model request because the prior result could not be recovered.

## Rollback

Remove the public domain or revoke both upload tokens to stop new ingress. Let already admitted jobs finish, or revoke the Deepgram/Twenty credentials to stop downstream processing while seven-day S3/Redis expiry remains in force. Do not make the AMI connector or CLIProxyAPI public, delete completed Calls, or remove Person/Company relations as part of rollback.
