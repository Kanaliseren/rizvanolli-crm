# Twenty outreach: automatic company rounds

This runbook automatically sends the opted-in Vlair outreach from `dren@vlair.ai` through the mailbox already connected to Twenty v2.30.1. At 09:35 `Europe/Amsterdam` every weekday, the repository scheduler queues at most 30 People. Twenty then sends one separate message per queued Person. A Company can contribute at most one Person that day.

The 413 People with an email address at `nvmBusiness` Companies are the approved initial audience. There is no lifetime cap per Company: all of its eligible People may eventually receive one campaign email each. The planner enforces strict global rounds, so no Company's second Person is queued until the first Person at every Company is terminal; the third waits for every second Person, and so on. A partial final day in a round is not filled from the next round.

The repository planner does not call an email API or a workflow-run API. It writes only the reviewed queue state (`READY`, Amsterdam batch date, and round) to Twenty. The active Twenty record-update workflow is the only component that sends, and it listens only for an Outreach status change to `READY`.

## Mandatory permission gate

An NVM listing, a public business address, or a relevant job does **not** demonstrate permission to send commercial email. ACM's current guidance says commercial email may be sent only with provable prior consent, with a narrow exception for an existing customer's similar products or services; every message must make opting out easy. See [ACM: Spam voorkomen in uw reclame](https://www.acm.nl/nl/verkoop-aan-consumenten/reclame-en-verleiden/spam-voorkomen-uw-reclame).

The workspace owner has confirmed that the complete 413-Person lead list opted in. Record the common consent source, scope, and date once in the approved evidence record, then put the same stable evidence reference on each of those People. This assertion must be auditable; appearing on NVM by itself is not the evidence. Do not include an opt-out sentence in this campaign body. A reply asking Vlair to stop still suppresses that individual immediately as described below.

## Why this shape fits v2.30.1

Twenty's native record-update workflows support field-scoped triggers, trigger filters, connected-account **Send Email**, and record updates. Those are used for gating, composition, personalization, delivery, and tracking. The repository planner supplies the cross-record rules that a single-record workflow cannot enforce safely: the 30-per-day cap, one Person per Company per day, and strict global rounds.

Do not use Twenty's Campaigns screen for this outreach. In v2.30.1 campaigns require an `EMAIL_GROUP` channel and a verified emailing-domain driver. This deployment has a connected Gmail mailbox and a separate Resend bridge for system email; neither makes campaigns send through `dren@vlair.ai` as its Gmail account. A campaign would also not implement the global company-round rule.

Do not route this outreach through the private email bridge. That bridge is only for Twenty invitations, password resets, and other system email.

## One-time People fields

Create these fields at **Settings → Data model → People**. The API names and select values must match exactly because the planner fails closed if they do not.

This is a hard deployment boundary: the available production API key cannot create metadata fields or workflows because Twenty's metadata endpoint requires an authenticated user context. These eight fields, views, and the inactive workflow must therefore be created and reviewed by a signed-in Twenty administrator. Until that happens, the live setup is **not complete**; the planner's read query will fail and no sends are authorized. Do not work around the boundary with direct database writes.

| Label | API name | Type | Configuration |
| --- | --- | --- | --- |
| Outreach eligible | `outreachEligible` | Boolean | Default off; business relevance only, not permission |
| Outreach priority | `outreachPriority` | Number | Optional; lower number is contacted first inside one company |
| Outreach status | `outreachStatus` | Select | Default `NOT_STARTED`; values below |
| Outreach batch date | `outreachBatchDate` | Date | No default |
| Outreach round | `outreachRound` | Number | No default |
| Outreach legal basis | `outreachLegalBasis` | Select | Default `NONE`; exact values below |
| Outreach permission evidence | `outreachPermissionEvidence` | Text | No default; reference to the approved CRM record or consent evidence, never a vague note |
| Outreach opted out | `outreachOptedOut` | Boolean | Default on is safest for imported lists; must be off to plan |

Use these stored values for **Outreach status**; the visible Dutch labels may be translated:

| Value | Suggested label | Meaning |
| --- | --- | --- |
| `NOT_STARTED` | Niet gestart | Eligible for a future batch |
| `READY` | Klaargezet | In the reviewed batch, not yet confirmed sent |
| `SENT` | Verzonden | Workflow completed the send step |
| `REPLIED` | Gereageerd | Recipient replied; terminal for round progression |
| `SKIPPED` | Niet benaderen | A previously queued person was deliberately excluded; keep its batch date and round |
| `FAILED` | Mislukt | Needs human review before retry |

Use these stored values for **Outreach legal basis**:

| Value | Meaning |
| --- | --- |
| `NONE` | No reviewed permission; always blocked |
| `CONSENT` | Provable prior consent covers commercial email from Vlair for this subject |
| `EXISTING_CUSTOMER_SIMILAR` | Reviewed existing-customer exception for a genuinely similar offer |

`CONSENT` and `EXISTING_CUSTOMER_SIMILAR` are blocked unless **Outreach permission evidence** is also non-empty. The evidence reference must let an authorized reviewer find the source, scope, date, and identity without putting sensitive evidence into logs. **Outreach opted out** always wins over every other field.

Set **Outreach eligible** only when all of these are true:

- the Person has a real first name, a primary business email, and a related Company with a real name;
- the company/contact is relevant to the offer (business appraisal is a useful segment but not a hard technical requirement);
- there is an approved `CONSENT` or `EXISTING_CUSTOMER_SIMILAR` basis with evidence;
- there is no opt-out, suppression, customer-service conflict, or other do-not-contact reason, and **Outreach opted out** is off;
- the intended person order is correct. Use `outreachPriority` when the default oldest-record-first order is not appropriate.

If priorities tie or are empty, the planner uses oldest `createdAt`, then Person ID. This makes repeated dry runs deterministic.

Once any person at a Company has left `NOT_STARTED`, do not change the priority/order of that Company's outreach people. The planner stores the assigned round and refuses to continue if the current order no longer matches it. Every `READY`, `SENT`, `REPLIED`, `SKIPPED`, or `FAILED` record must retain a valid batch date and a positive round. A `NOT_STARTED` record must have both fields blank.

## Views in Twenty

Create and save these People table views:

1. **Outreach — vandaag klaar**: `outreachStatus` is `READY`; show Company, primary email, batch date, round, and priority. Before sending, additionally filter `outreachBatchDate` to the date printed by the planner.
2. **Outreach — controle**: `outreachEligible` is on and status is `NOT_STARTED`, `READY`, or `FAILED`; group by Company and show the same fields.
3. **Outreach — toestemming ontbreekt**: eligible is on and legal basis is `NONE`, permission evidence is empty, or opted out is on. Nothing in this view may be queued or sent.
4. **Outreach — verzonden**: status is `SENT` or `REPLIED`; sort batch date descending.
5. **Outreach — niet benaderen**: status is `SKIPPED` or opted out is on.

Never use a Company text field as the grouping key. The planner uses the related Company's immutable ID, so similarly named companies remain separate and spelling changes do not create a second slot.

## Workflow in Twenty

Create a workflow named **Vlair outreach — verstuur READY persoon** and leave it inactive while testing.

1. Trigger: **When a record is updated → People**.
2. In **Fields (optional)** select only **Outreach status**. This is mandatory: unrelated edits must not launch a send.
3. On the trigger, require **Outreach status** = `READY`, **Outreach eligible** = on, **Outreach legal basis** = `CONSENT` or `EXISTING_CUSTOMER_SIMILAR`, **Outreach permission evidence** is not empty, **Outreach opted out** = off, primary email is not empty, and Company is not empty. If the UI cannot express the legal-basis OR on the trigger, put only status = `READY` on the trigger and add a Filter step with the complete gate before Send Email.
4. Add **Search Records**, select **Companies**, filter Company `id` equals the trigger Person's `companyId` variable, and set limit 1. Name the step **Vind gekoppeld kantoor**. Require its total count to equal 1 and its first record's `name` to be non-empty before continuing. This explicit lookup makes the linked Company's current name available as a supported variable chip.
5. Add **Send Email** on the allowed path. Select the connected account whose handle is exactly `dren@vlair.ai`. Do not select “first connected account” or another workspace member variable.
6. Set **To** with the trigger Person's `emails.primaryEmail` variable. Keep CC and BCC empty. Each workflow run therefore has exactly one recipient.
7. Set the subject to exactly:

   ```text
   hoeveel tijd kost het verzamelen van documenten?
   ```

8. Build the body with Twenty's variable picker. The two visible placeholders below must be real variable chips, not typed bracket text or guessed `{{...}}` paths:

   | Visible meaning | Twenty source |
   | --- | --- |
   | `[voornaam]` | Trigger Person → `name.firstName` |
   | `[kantoornaam]` | **Vind gekoppeld kantoor** → first record → `name` (the Company selected by Trigger Person `companyId`) |

   ```text
   Beste [voornaam],

   Ik kwam via de NVM bij [kantoornaam] terecht, en ik mail je omdat we bij een taxatiekantoor in Amsterdam het verzamelen van documenten (Kadaster, BAG, stukken van de opdrachtgever etc.) hebben geautomatiseerd met AI. Dat bespaart ze nu zo'n 15 tot 20 uur per week.

   Zou ik je een keer online kunnen laten zien wat we exact voor hen hebben gemaakt? Ergens volgende week bijvoorbeeld.
   ```

   Do not paste a signature into the workflow body. The reviewed Gmail overlay appends the signature configured for the authenticated `dren@vlair.ai` send-as identity.
9. After **Send Email** succeeds, add **Update record** for the trigger Person and set **Outreach status** to `SENT`. Leave batch date and round unchanged. A failed send must not be marked sent.

The resulting message begins with the actual recipient first name and names that Person's currently linked Company. For example, a Person with `name.firstName = Sophie` linked to a Company with `name = Voorbeeld Taxaties` receives `Beste Sophie,` and `Ik kwam via de NVM bij Voorbeeld Taxaties terecht`. There is no fallback string: missing personalization is blocked before queueing.

Do not add a manual, bulk, cron, or second record-change trigger to this workflow. Do not activate any older manual-send workflow; two active send workflows could duplicate mail.

## Safe rollout and verification

1. Confirm the connected account handle is exactly `dren@vlair.ai`, its Gmail sending channel is enabled, and the expected signature is configured in Gmail.
2. Create two non-production People related to two non-production Companies. Use mailboxes controlled by Vlair. Mark both eligible with test-only `CONSENT` evidence, opted out off, and `NOT_STARTED` with blank batch date and round.
3. Clone the workflow and replace **Send Email** with **Draft Email**. Change each test Person's status from `NOT_STARTED` to `READY` once. In Gmail, require two separate drafts with the correct recipient, real `name.firstName`, linked Company `name`, subject, body, From address, and signature. Delete the drafts after review.
4. In the real workflow, temporarily point **To** to one approved Vlair test mailbox, set today's batch date and round 1 on one non-production Person, then change its status from `NOT_STARTED` to `READY` once. Verify exactly one message, its Gmail Sent copy, its Twenty activity, and the Person status transition to `SENT`.
5. Restore **To** to the trigger Person primary email and have a second operator compare every workflow field with this runbook. Activation requires written approval confirming the 413-record audience, consent evidence, sender, exact copy, personalization chips, schedule, daily cap, round behavior, and opt-out process. Merging this repository change alone does not activate Twenty or authorize a test against a prospect.
6. Remove or mark `SKIPPED` all test People so they cannot enter a live round.

Never test with a live prospect. Workflow test runs can send real email.

## Automatic weekday schedule

The GitHub Actions workflow `.github/workflows/twenty-outreach.yml` is the schedule owner. It registers both possible UTC equivalents of 09:35 Amsterdam (`07:35` and `08:35`) on weekdays. A tested IANA-timezone guard activates exactly one of them and supplies the Amsterdam business date, so daylight-saving changes do not move the local time. GitHub Actions may start a scheduled job a few minutes late under platform load; 09:35 is the requested schedule time, not a real-time delivery guarantee.

The workflow has one non-cancelling concurrency group and a ten-minute timeout. It runs the planner with the fixed 30-record cap, fixed sender confirmation, and a log mode that prints counts but no Person or Company names. A scheduled event delayed by more than two hours is skipped instead of sending far outside the intended morning window. Re-runs are safe with respect to the daily cap: reservations already carrying that Amsterdam date consume capacity, and a Company already reserved that day cannot contribute another Person.

Before activation:

1. Create a GitHub Actions repository secret named `TWENTY_OUTREACH_API_KEY`. It must be a dedicated least-privilege Twenty key that can read the required People/Company fields and update People, but cannot send email or manage workflows.
2. Create the fields, views, and tested inactive Twenty workflow in this runbook.
3. Bulk-initialize only the approved 413 People with email at `nvmBusiness` Companies: eligible on, legal basis `CONSENT`, the common evidence reference, opted out off, status `NOT_STARTED`, and blank batch date/round. Do not bulk-change People outside that exact audience.
4. Activate **Vlair outreach — verstuur READY persoon** only after the non-production draft and redirected-recipient checks pass.
5. Merge the GitHub workflow to the default branch before the next intended 09:35 Amsterdam run. Scheduled workflows run only from the default branch. Inspect the first run in GitHub Actions, then confirm the count in Twenty workflow runs and Gmail Sent without copying recipient data into logs.

If any prerequisite is missing, the automation must fail closed: a missing secret fails the job, an explicit GraphQL schema preflight requires all eight outreach fields before any People query or update, stale `READY` records stop the next day, and an inactive/misconfigured Twenty workflow leaves records `READY` for investigation instead of silently advancing. The schema preflight is mandatory because Twenty's direct API can return `null` for an unknown selected field instead of reporting it as an error.

## Manual dry run

Run from `tools/twenty-outreach-planner` with a least-privilege Twenty API key that can read the required People/Company fields and update People. The tool itself writes only status, batch date, and round. Store the key outside Git and shell history. The key does not need email or workflow-run permission.

Always supply the Amsterdam business date explicitly. First run a read-only plan:

```sh
TWENTY_BASE_URL=https://crm.rizvanolli.com \
TWENTY_API_KEY='<from secret manager>' \
npm run plan -- --date YYYY-MM-DD
```

Review the round, count, and one-company-per-line list. The command excludes records without legal basis/evidence, opted-out records, and incomplete personalization data, and reports those counts. It refuses to plan when it finds an unknown status or legal basis, a stale `READY` record, duplicate normalized target emails, out-of-order contact progress, two same-day reservations from one Company, or more than 30 records already reserved for that date.

The command below marks the plan `READY`. In production, an active record-update workflow will send as each status changes, so this is not a harmless preparation command after activation. Use `--apply` only during the approved automated run or a documented recovery:

```sh
TWENTY_BASE_URL=https://crm.rizvanolli.com \
TWENTY_API_KEY='<from secret manager>' \
npm run plan -- --date YYYY-MM-DD --apply \
  --confirm-date YYYY-MM-DD \
  --confirm-sender dren@vlair.ai
```

The planner reads all People but selects only records that are business-eligible, have an approved legal basis with evidence, and are not opted out. It works only on the current global round, subtracts records already reserved on that date from the hard limit of 30, and excludes every Company that already has any reservation on that date before writing `READY`, batch date, and round. Re-running it on the same date is idempotent with respect to the daily cap and Company uniqueness. Run only one planner/apply at a time; the Twenty API update has no compare-and-set condition.

## Daily verification in Twenty

1. After the scheduled run, open **Outreach — vandaag klaar** with the Amsterdam batch date. A healthy completed run has no `READY` rows because each successful send moved to `SENT`.
2. Open the workflow runs. Require at most 30 runs from the batch, one Person per run, no duplicate Company for that date, and no unexpected recipient.
3. Any row still `READY` did not complete. Deactivate the send workflow before changing its status, inspect its failed run and Gmail Sent, and reconcile it to `SENT`, `FAILED`, or an approved retry. Never let another day's planner run while old `READY` state is unresolved.
4. Spot-check Gmail Sent and the matching Twenty activity. Record counts only; do not paste addresses, subjects, or bodies into deployment logs or issues.

When all usable round-1 contacts are `SENT`, `REPLIED`, or `SKIPPED`, the next planner run begins round 2. A failed, ready, or not-started round-1 contact blocks round 2 but does not prevent finishing the other companies in round 1.

## Replies, opt-outs, and corrections

- When a reply arrives, change that Person to `REPLIED`. An ordinary reply makes that Person terminal and does not itself suppress the rest of the Company; another eligible Person can be contacted only when the strict global next round arrives.
- Treat any reply asking not to receive more email as an opt-out. Immediately turn **Outreach opted out** on and turn **Outreach eligible** off. If the Person was already queued, set it to `SKIPPED` and retain its batch date and round. If it was never queued, leave it `NOT_STARTED` with batch date and round blank; the opt-out and eligibility gates keep it out without inventing a historical round. Review and suppress other People at the same Company when the request or circumstances apply company-wide.
- To retry a genuine send failure, inspect Gmail Sent and Twenty first. Only when no message was sent may an operator reset that one Person from `FAILED` or stale `READY` to `NOT_STARTED` and clear batch date/round.
- If a selected Person changes companies, rerun the dry plan before sending. The current Company relation determines uniqueness.
- If more than 30 messages were sent or a duplicate send is suspected, deactivate the workflow immediately, leave record state intact, inspect Gmail Sent and workflow runs, and reconcile statuses before another plan.

This mechanism is operational control, not a legal determination. The workspace owner remains responsible for lawful targeting, accurate claims, identity/signature content, suppression, and handling objections.
