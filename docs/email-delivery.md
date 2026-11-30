# System email delivery

Twenty system email is delivered through the private `email-bridge` Railway service approved in [issue #16](https://github.com/Kanaliseren/rizvanolli-crm/issues/16). This path is only for transactional messages such as invitations and password resets. It does not provide inbound mail, mailbox sync, campaigns, reply capture, or sequence analytics.

## Delivery path and ownership

```text
Twenty server/worker --authenticated SMTP over Railway private networking--> email-bridge
email-bridge --durable namespaced Redis AOF spool--> Resend HTTPS API --> recipient
```

Twenty and PostgreSQL own the send intent and original message. The bridge owns transport state until Resend accepts the message or it dead-letters. Resend owns provider delivery status after API acceptance. The bridge never writes CRM records.

The bridge authenticates every SMTP connection, pins the SMTP envelope and MIME sender to `EMAIL_FROM_ADDRESS`, limits recipients and message size, validates MIME, and does not forward arbitrary headers. It returns SMTP `250` only after the spool write is confirmed by Redis `WAITAOF`. Successful content is deleted immediately and replaced by a metadata-only seven-day deduplication tombstone. Queued and dead-letter content expires no later than seven days after initial acceptance.

The raw-message SHA-256 is the local job identifier and Resend idempotency key. An envelope digest prevents reuse of identical MIME for a different recipient set. Resend retains API idempotency for 24 hours, so the worker bounds automatic retries to 23 hours.

## Retry and dead letters

The worker retries network failures, timeouts, rate limits, transient idempotency conflicts, and provider 5xx responses with jittered exponential backoff. Authentication, sender-domain, validation, and other permanent request failures dead-letter immediately. Messages also dead-letter after 12 attempts or before the 24-hour provider idempotency window closes.

Logs contain only the job hash, attempt, recipient and attachment counts, result category, status, and duration. They must never contain addresses, subjects, bodies, filenames, invite/reset links, raw MIME, credentials, API response bodies, or provider keys.

To diagnose delivery:

1. Check the bridge deployment and `/healthz`; an unhealthy response means SMTP readiness, the worker loop, or Redis connectivity failed.
2. Search bridge logs by the non-PII job hash and inspect only its state/error category.
3. Inspect Resend delivery status in the provider dashboard. Do not paste message content or recipients into issues or pull requests.
4. List metadata-only dead letters with `railway ssh --service email-bridge npm run admin -- list`.
5. Correct the permanent cause first. Within 23 hours of initial acceptance, retry a known-safe job with `railway ssh --service email-bridge npm run admin -- retry <job-id>`. Discard one with `railway ssh --service email-bridge npm run admin -- discard <job-id>`.
6. After 23 hours, the bridge refuses replay because provider idempotency is near expiry. Inspect Resend and re-trigger only a confirmed-missing invitation or reset from Twenty.

Twenty v2.65.1 rethrows a Nodemailer failure from its SMTP driver, and the system-email queue job retries it up to three times with backoff. That covers a short bridge outage, but a longer one exhausts those retries and the message is lost on the Twenty side. The durable bridge owns retries only after it accepts `DATA`. A failure after the bridge accepted `DATA` but before Twenty saw the reply can make Twenty send the message again; the regenerated MIME has a new hash, so the bridge treats it as a new message. Monitor bridge health, check Resend before re-triggering anything, and re-trigger the affected Twenty action only for a confirmed-missing message after any outage longer than the retry window.

## Rotation

Rotate the SMTP credential by setting the same new generated secret on the bridge and both Twenty services during a controlled deployment. Deploy the bridge first with the new secret, then worker and server without overlap, and verify a real Twenty message. Roll back all three values together if verification fails.

Rotate the domain-scoped, send-only Resend API key on the bridge only. Create the replacement key, update and deploy the bridge, verify a real Twenty message, then revoke the previous key. The Resend key must never be present on the Twenty server or worker.

## Rollback

Do not restore the former direct Resend SMTP settings on Railway Hobby; outbound SMTP is blocked on that plan. Roll back to the prior bridge deployment and credentials, or fix forward. Keep the bridge private: never add a Railway public domain or TCP proxy.
