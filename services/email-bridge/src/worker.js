import { logEvent } from "./logger.js";
import { ResendDeliveryError, sendWithResend } from "./resend.js";

const MAX_ATTEMPTS = 12;
const MAX_AGE_MS = 23 * 60 * 60 * 1000;

export class DeliveryWorker {
  constructor({ apiKey, outbox, writeLog, fetchImpl, random = Math.random }) {
    this.apiKey = apiKey;
    this.outbox = outbox;
    this.writeLog = writeLog;
    this.fetchImpl = fetchImpl;
    this.random = random;
    this.running = false;
  }

  async processOne(now = Date.now()) {
    const job = await this.outbox.claim(now);
    if (!job) return false;
    const attempt = Number(job.attempt) + 1;
    const age = now - Number(job.createdAt);
    if (age >= MAX_AGE_MS) {
      await this.outbox.deadLetter(job, { attempt: Number(job.attempt), category: "idempotency_expired", now });
      logEvent(
        { attempt: Number(job.attempt), category: "idempotency_expired", event: "delivery_dead", jobId: job.id, status: "dead" },
        this.writeLog,
      );
      return true;
    }
    const startedAt = Date.now();
    let providerAccepted = false;
    try {
      await sendWithResend({
        apiKey: this.apiKey,
        fetchImpl: this.fetchImpl,
        id: job.id,
        payloadJson: job.payload,
      });
      providerAccepted = true;
      await this.outbox.complete(job);
      logEvent(
        {
          attachments: Number(job.attachments),
          attempt,
          durationMs: Date.now() - startedAt,
          event: "delivery_succeeded",
          jobId: job.id,
          recipients: Number(job.recipients),
          status: "accepted",
        },
        this.writeLog,
      );
    } catch (error) {
      if (providerAccepted) {
        logEvent(
          {
            attempt,
            category: "completion_unconfirmed",
            event: "delivery_completion_unconfirmed",
            jobId: job.id,
            status: "accepted",
          },
          this.writeLog,
        );
        return true;
      }
      const deliveryError =
        error instanceof ResendDeliveryError ? error : new ResendDeliveryError("internal_error", true);
      if (!deliveryError.retryable || attempt >= MAX_ATTEMPTS || age >= MAX_AGE_MS) {
        await this.outbox.deadLetter(job, { attempt, category: deliveryError.category, now });
        logEvent(
          { attempt, category: deliveryError.category, event: "delivery_dead", jobId: job.id, status: "dead" },
          this.writeLog,
        );
      } else {
        const ceiling = Math.min(3_600_000, 10_000 * 2 ** (attempt - 1));
        const delay = Math.max(deliveryError.retryAfterMs, Math.floor(this.random() * ceiling));
        await this.outbox.retry(job, {
          attempt,
          category: deliveryError.category,
          nextAt: now + delay,
          now,
        });
        logEvent(
          { attempt, category: deliveryError.category, event: "delivery_retry", jobId: job.id, status: "queued" },
          this.writeLog,
        );
      }
    }
    return true;
  }

  async start() {
    this.running = true;
    while (this.running) {
      try {
        if (!(await this.processOne())) await new Promise((resolve) => setTimeout(resolve, 1_000));
      } catch {
        logEvent({ category: "worker_error", event: "worker_error", status: "retrying" }, this.writeLog);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  stop() {
    this.running = false;
  }
}
