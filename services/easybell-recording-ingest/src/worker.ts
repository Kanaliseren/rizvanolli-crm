import { createHmac, randomUUID } from "node:crypto";
import { channelText, classifyRecording, nonConversationTitle } from "./classification.js";
import { correlateCall } from "./correlation.js";
import type { Config } from "./config.js";
import { DeepgramSubmitError, type DeepgramClient } from "./deepgram.js";
import type { RecordingJob } from "./job.js";
import { logEvent } from "./logger.js";
import { LEASE_MS, type ClaimedJob, type RecordingOutbox } from "./outbox.js";
import { ProviderError, withRetries } from "./retry.js";
import type { AudioStorage } from "./storage.js";
import { renderSummary, type CallSummary, type Summarizer } from "./summary.js";
import { renderTranscript, type SpeakerLabels } from "./transcript.js";
import type { TwentyClient } from "./twenty.js";

const MAX_ATTEMPTS = 12;
const MAX_RETRY_AGE_MS = 6 * 24 * 60 * 60_000;
const CALLBACK_WAIT_MS = 30 * 60_000;
/**
 * The Easybell app uploads a recording about three seconds after the call ends, while the AMI
 * connector only creates the Call after its quiet period plus delivery (observed eight to ten
 * seconds). Correlating before the Call exists made an older short Call the only candidate, so
 * the first correlation attempt waits long enough for the connector to catch up.
 */
export const CORRELATION_GRACE_MS = 25_000;
/** Names the recogniser otherwise mangles in nearly every call; sent alongside the domain terms. */
const BRAND_KEYTERMS = ["Vlair", "Nand", "Dren"] as const;

export class RecordingWorker {
  running = false;

  constructor(private readonly options: {
    config: Pick<Config, "createFollowUpTasks" | "deepgramCallbackToken" | "employeeChannelIndex" | "endpoints" | "publicBaseUrl">;
    deepgram: DeepgramClient;
    outbox: RecordingOutbox;
    storage: AudioStorage;
    summarizer: Summarizer;
    twenty: TwentyClient;
    writeLog?: (line: string) => void;
  }) {}

  async processOne(now = Date.now()): Promise<boolean> {
    const claimed = await this.options.outbox.claim(randomUUID(), now);
    if (!claimed) return false;
    const startedAt = Date.now();
    let leaseError: unknown;
    const heartbeat = setInterval(() => {
      void this.options.outbox.renew(claimed).catch((error: unknown) => { leaseError = error; });
    }, Math.floor(LEASE_MS / 3));
    heartbeat.unref();

    let next: RecordingJob | null;
    try {
      next = await this.advance(claimed, now);
      if (leaseError) throw leaseError;
    } catch (error) {
      clearInterval(heartbeat);
      await this.handleFailure(claimed, error, now);
      return true;
    }
    clearInterval(heartbeat);

    try {
      if (next === null) {
        await this.options.outbox.complete(claimed);
        this.log({
          audioDurationSeconds: claimed.job.durationSeconds,
          billedChannelSeconds: (claimed.job.deepgramDurationSeconds ?? claimed.job.durationSeconds) * 2,
          durationMs: Date.now() - startedAt,
          event: "job_complete",
          jobId: claimed.id,
          status: "complete",
          transcriptionLatencyMs: claimed.job.transcriptionLatencyMs,
        });
      } else {
        await this.options.outbox.save(claimed, next, nextAttemptAt(next, now));
        this.log({ event: "job_advanced", jobId: claimed.id, stage: next.stage, status: "queued" });
      }
    } catch {
      this.log({ category: "checkpoint_unconfirmed", event: "job_checkpoint_unconfirmed", jobId: claimed.id, status: "leased" });
    }
    return true;
  }

  async start(): Promise<void> {
    this.running = true;
    while (this.running) {
      try {
        if (!(await this.processOne())) await pause(1_000);
      } catch {
        this.log({ category: "worker_error", event: "worker_error", status: "retrying" });
        await pause(1_000);
      }
    }
  }

  stop(): void {
    this.running = false;
  }

  private async advance(claimed: ClaimedJob, now: number): Promise<RecordingJob | null> {
    const { id } = claimed;
    const job = claimed.job;
    switch (job.stage) {
      case "UPLOADED": {
        if (Date.parse(job.createdAt) + CORRELATION_GRACE_MS > now) return job;
        // Resolve the extension list from live configuration rather than the persisted job so a
        // retry after widening an employee's extensions can still find the Call.
        const extensions = this.options.config.endpoints.find((endpoint) => endpoint.name === job.endpointName)?.extensions
          ?? [job.extension];
        const candidates = await withRetries(
          () => this.options.twenty.findCandidates({ extensions, uploadedAt: job.createdAt }),
          providerRetryOptions,
        );
        const match = correlateCall(candidates, { durationSeconds: job.durationSeconds, extensions, uploadedAt: job.createdAt });
        if (!match) throw new ProviderError("call_not_uniquely_correlated", true);
        // Ownership is taken durably in Redis first; a second upload that selected the same Call
        // retries and no longer sees it once this job has marked it. The Call is marked in Twenty
        // only from the TRANSCRIBING stage, after this job's callId is durably saved, so a lost
        // save cannot leave a claimed Call that its own retry would then exclude.
        if (!(await this.options.outbox.reserveCall(match.id, id))) throw new ProviderError("call_reserved_by_other_job", true);
        const customerName = boundedName(match.person?.name?.firstName);
        const customerLastName = boundedName(match.person?.name?.lastName);
        const companyName = boundedName(match.company?.name);
        // The Call id is an opaque CRM identifier; logging it lets an operator audit which upload
        // enriched which Call after the job itself has been deleted.
        this.log({ callId: match.id, event: "call_correlated", jobId: id, status: "matched" });
        return {
          ...job,
          attempt: 0,
          callEndedAt: match.endedAt,
          callId: match.id,
          ...(match.companyId ? { companyId: match.companyId } : {}),
          ...(companyName ? { companyName } : {}),
          ...(customerName ? { customerName } : {}),
          ...(customerLastName ? { customerLastName } : {}),
          ...(match.personId ? { personId: match.personId } : {}),
          stage: "TRANSCRIBING",
        };
      }
      case "TRANSCRIBING":
        if (!job.callId) throw new ProviderError("missing_call_id", false);
        await withRetries(() => this.options.twenty.markProcessingStatus(job.callId!, "TRANSCRIBING"), providerRetryOptions);
        return { ...job, attempt: 0, stage: "TRANSCRIPTION_SUBMITTING", transcriptionSubmittedAt: new Date(now).toISOString() };
      case "TRANSCRIPTION_SUBMITTING": {
        const callback = new URL("/deepgram/callback", this.options.config.publicBaseUrl);
        callback.searchParams.set("job", id);
        callback.searchParams.set(
          "signature",
          createHmac("sha256", this.options.config.deepgramCallbackToken).update(id).digest("hex"),
        );
        try {
          const keyterms = [
            ...BRAND_KEYTERMS,
            job.customerName,
            job.customerLastName,
            job.customerName && job.customerLastName ? `${job.customerName} ${job.customerLastName}` : undefined,
            job.companyName,
          ];
          const requestId = await withRetries(async () => {
            const body = await this.options.storage.getBody(job.key, job.versionId);
            return this.options.deepgram.submit(body, callback.toString(), keyterms);
          }, { ...providerRetryOptions, attempts: 1 });
          return {
            ...job,
            callbackDeadlineAt: new Date(now + CALLBACK_WAIT_MS).toISOString(),
            deepgramRequestId: requestId,
            stage: "AWAITING_TRANSCRIPT",
          };
        } catch (error) {
          if (error instanceof DeepgramSubmitError && error.category === "deepgram_submit_unconfirmed") {
            return {
              ...job,
              callbackDeadlineAt: new Date(now + CALLBACK_WAIT_MS).toISOString(),
              stage: "AWAITING_TRANSCRIPT",
            };
          }
          throw error;
        }
      }
      case "AWAITING_TRANSCRIPT": {
        if (!job.callbackDeadlineAt) throw new ProviderError("missing_callback_deadline", false);
        if (Date.parse(job.callbackDeadlineAt) > now) return job;
        const age = now - Date.parse(job.createdAt);
        if (job.attempt + 1 >= MAX_ATTEMPTS || age >= MAX_RETRY_AGE_MS) {
          throw new ProviderError("deepgram_callback_exhausted", false);
        }
        const { callbackDeadlineAt: _deadline, deepgramRequestId: _request, ...rest } = job;
        return { ...rest, attempt: job.attempt + 1, stage: "TRANSCRIPTION_SUBMITTING" };
      }
      case "TRANSCRIPT_READY": {
        if (!job.callId || !job.turns) throw new ProviderError("incomplete_transcript_job", false);
        // Classify no speech after callback ingestion so the valid empty result
        // is acknowledged instead of triggering repeated paid transcription.
        if (job.turns.length === 0) throw new ProviderError("callback_contains_no_speech", false);
        await withRetries(
          () => this.options.twenty.storeNeutralTranscript(job.callId!, renderTranscript(job.turns!)),
          providerRetryOptions,
        );
        return {
          ...job,
          attempt: 0,
          stage: this.options.config.employeeChannelIndex === undefined ? "AWAITING_CHANNEL_MAPPING" : "SUMMARIZING",
        };
      }
      case "AWAITING_CHANNEL_MAPPING":
        return this.options.config.employeeChannelIndex === undefined ? job : { ...job, attempt: 0, stage: "SUMMARIZING" };
      case "SUMMARIZING": {
        if (!job.callId || !job.callEndedAt || !job.turns || this.options.config.employeeChannelIndex === undefined) {
          throw new ProviderError("channel_mapping_unavailable", false);
        }
        const employeeChannel = this.options.config.employeeChannelIndex;
        const classification = classifyRecording(job.turns, employeeChannel);
        this.log({ ...classification, event: "recording_classified", jobId: id, status: classification.kind.toLowerCase() });
        if (classification.kind !== "CONVERSATION") {
          const kind = classification.kind;
          const customerText = channelText(job.turns, employeeChannel === 0 ? 1 : 0);
          const transcript = renderTranscript(job.turns, employeeChannel, {
            customer: kind === "VOICEMAIL_LEFT" ? "Voicemail" : "Automatische melding",
            employee: speakerLabels(job).employee ?? "Medewerker",
          });
          await withRetries(
            () => this.options.twenty.completeNonConversation(job.callId!, { kind, title: nonConversationTitle(kind, customerText), transcript }),
            providerRetryOptions,
          );
          return { ...job, attempt: 0, stage: "DELETING_AUDIO" };
        }
        await withRetries(() => this.options.twenty.markProcessingStatus(job.callId!, "SUMMARIZING"), providerRetryOptions);
        const speakers = speakerLabels(job);
        // The model sees the linked contact as context, not as the speaker label, so it can tell a
        // receptionist or colleague apart from the contact instead of inheriting a wrong name.
        const transcript = renderTranscript(job.turns, employeeChannel, { customer: "Gesprekspartner", employee: speakers.employee ?? "Medewerker" });
        await this.options.outbox.checkpoint(claimed, { ...job, stage: "SUMMARY_IN_FLIGHT" });
        const summary = await this.options.summarizer.summarize(transcript, job.callEndedAt, `${id}:summary:v3`, {
          customer: "Gesprekspartner",
          ...(job.companyName ? { customerCompany: job.companyName } : {}),
          ...(job.customerName ? { customerFullName: [job.customerName, job.customerLastName].filter(Boolean).join(" ") } : {}),
          employee: speakers.employee ?? "Medewerker",
        });
        return { ...claimed.job, attempt: 0, stage: "UPDATING_TWENTY", summary };
      }
      case "SUMMARY_IN_FLIGHT":
        throw new ProviderError("cliproxy_result_unconfirmed", false);
      case "UPDATING_TWENTY": {
        if (!job.callId || !job.callEndedAt || !job.turns || !job.summary || this.options.config.employeeChannelIndex === undefined) {
          throw new ProviderError("incomplete_job", false);
        }
        const speakers = speakerLabels(job, job.summary);
        const transcript = renderTranscript(job.turns, this.options.config.employeeChannelIndex, speakers);
        await withRetries(
          () => this.options.twenty.complete(job.callId!, transcript, job.summary!, renderSummary(job.summary!), speakers),
          providerRetryOptions,
        );
        if (this.options.config.createFollowUpTasks) {
          const assigneeId = this.options.config.endpoints.find((endpoint) => endpoint.name === job.endpointName)?.workspaceMemberId;
          const created = await withRetries(() => this.options.twenty.createFollowUpTasks({
            ...(assigneeId ? { assigneeId } : {}),
            callEndedAt: job.callEndedAt!,
            callId: job.callId!,
            callTitle: job.summary!.title,
            companyId: job.companyId ?? null,
            ...(speakers.customer ? { customerName: speakers.customer } : {}),
            employeeName: speakers.employee ?? "Medewerker",
            personId: job.personId ?? null,
          }, job.summary!), providerRetryOptions);
          this.log({ event: "follow_up_tasks", jobId: id, status: "created", taskCount: created });
        }
        return { ...job, attempt: 0, stage: "DELETING_AUDIO" };
      }
      case "DELETING_AUDIO":
        await withRetries(() => this.options.storage.deleteExact(job.key, job.versionId), providerRetryOptions);
        return null;
      case "FAILED":
        throw new ProviderError("failed_job_requires_operator_retry", false);
    }
  }

  private async handleFailure(claimed: ClaimedJob, error: unknown, now: number): Promise<void> {
    const attempt = claimed.job.attempt + 1;
    const age = now - Date.parse(claimed.job.createdAt);
    const category = error instanceof ProviderError ? error.category : "internal_error";
    const retryable = !(error instanceof ProviderError) || error.retryable;
    if (!retryable || attempt >= MAX_ATTEMPTS || age >= MAX_RETRY_AGE_MS) {
      if (claimed.job.callId) {
        await withRetries(() => this.options.twenty.markProcessingStatus(claimed.job.callId!, "FAILED"), providerRetryOptions)
          .catch(() => undefined);
      }
      await this.options.outbox.fail(claimed, { ...claimed.job, attempt }, category, now);
      this.log({ attempt, category, event: "job_failed", jobId: claimed.id, stage: claimed.job.stage, status: "failed" });
      return;
    }
    const ceiling = Math.min(15 * 60_000, 5_000 * 2 ** (attempt - 1));
    const delay = Math.floor(Math.random() * ceiling);
    await this.options.outbox.save(claimed, { ...claimed.job, attempt }, now + delay);
    this.log({ attempt, category, event: "job_retry", jobId: claimed.id, stage: claimed.job.stage, status: "queued" });
  }

  private log(fields: Record<string, unknown>): void {
    logEvent(fields, this.options.writeLog);
  }
}

function nextAttemptAt(job: RecordingJob, now: number): number {
  if (job.stage === "UPLOADED") return Math.max(now, Date.parse(job.createdAt) + CORRELATION_GRACE_MS);
  if (job.stage === "AWAITING_CHANNEL_MAPPING") return now + 60_000;
  if (job.stage === "AWAITING_TRANSCRIPT") return Math.min(Date.parse(job.callbackDeadlineAt ?? ""), now + 30_000);
  return now;
}

const providerRetryOptions = {
  attempts: 3,
  baseDelayMs: 500,
  isRetryable: (error: unknown): boolean => !(error instanceof ProviderError) || error.retryable,
};

/** CRM names are optional recogniser context; keep them inside the persisted job's bounds. */
function boundedName(value: string | null | undefined): string | undefined {
  const trimmed = value?.replace(/\s+/gu, " ").trim().slice(0, 120);
  return trimmed ? trimmed : undefined;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

const EMPLOYEE_NAMES: Record<RecordingJob["endpointName"], string> = { dren: "Dren", nand: "Nand" };

/**
 * Transcript labels: the employee by upload token, the other party by the linked contact's first
 * name, unless the summary established that someone else (receptionist, colleague) was speaking.
 */
function speakerLabels(
  job: Pick<RecordingJob, "customerName" | "endpointName">,
  summary?: Pick<CallSummary, "gesprekspartner" | "gesprekspartnerIsContact">,
): SpeakerLabels {
  const spokeWithSomeoneElse = summary?.gesprekspartnerIsContact === false;
  // Someone other than the contact answered: use their name, or a neutral label when the
  // transcript never gave one. The contact's name must not label a stranger's words.
  const customer = spokeWithSomeoneElse ? summary.gesprekspartner ?? "Gesprekspartner" : job.customerName;
  return {
    employee: EMPLOYEE_NAMES[job.endpointName],
    ...(customer ? { customer } : {}),
  };
}
