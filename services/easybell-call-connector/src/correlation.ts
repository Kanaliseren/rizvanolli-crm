import { createHash } from "node:crypto";
import type { CountryCode } from "libphonenumber-js";
import type { AmiFrame } from "./frames.js";
import { amiValue } from "./frames.js";
import type { CallDirection, FinalizedCallEnvelope } from "./calls.js";
import { normalizePhone } from "./phone.js";

const TERMINAL_DIAL_STATUSES = new Set([
  "ABORT",
  "BUSY",
  "CANCEL",
  "CHANUNAVAIL",
  "CONGESTION",
  "DONTCALL",
  "INVALIDARGS",
  "NOANSWER",
  "TORTURE",
]);
const COMPLETED_RETENTION_MS = 24 * 60 * 60 * 1_000;
const MAX_FINALIZED_CALLS = 100_000;
const MAX_LEGS_PER_CALL = 256;
const MAX_OBSERVATIONS_PER_CALL = 256;
const MAX_TRACKED_CALLS = 10_000;
const STALE_CALL_AFTER_MS = 6 * 60 * 60 * 1_000;
const ANONYMOUS_VALUES = new Set([
  "<unknown>",
  "anonymous",
  "restricted",
  "unavailable",
  "unknown",
  "withheld",
]);

export interface CorrelatorOptions {
  accountNamespace: string;
  defaultCountry: CountryCode;
  destinationNumberFields: string[];
  internalNumberMap: Readonly<Record<string, string>>;
  quietPeriodMs: number;
  sourceNumberFields: string[];
}

interface Leg {
  answeredAt?: number;
  terminal: boolean;
  terminalAt?: number;
}

interface EndpointObservation {
  anonymous: boolean;
  direction: CallDirection;
  externalPhoneE164?: string;
  internalExtension: string;
  internalLegId?: string;
  sequence: number;
}

interface LogicalCall {
  /** Which AMI signals made the call count as answered; logged so false answers can be diagnosed. */
  answerEvidence: Set<AnswerEvidence>;
  finalizeAt?: number;
  /** Numeric Q.850 hangup causes seen on any leg (for example 16 normal clearing, 17 user busy). */
  hangupCauses: Set<string>;
  lastEventAt: number;
  legs: Map<string, Leg>;
  linkedId: string;
  observations: EndpointObservation[];
  observedDialBegin: boolean;
  sequence: number;
  startedAt: number;
}

export type AnswerEvidence = "dial_answer" | "channel_up";

export interface CorrelationFailure {
  category: "endpoint_mapping_failed";
  jobId: string;
}

/**
 * Privacy-safe evidence behind one finalized classification. Contains no identities or numbers;
 * it exists because a call the carrier answered only to play a busy announcement is otherwise
 * indistinguishable from a conversation in the logs.
 */
export interface CallDiagnostics {
  answerEvidence: AnswerEvidence[];
  callStatus: FinalizedCallEnvelope["status"];
  direction: CallDirection;
  hangupCauses: string[];
  jobId: string;
  legs: number;
  /** Seconds between the first answer and the last hangup; null when unanswered. */
  talkSeconds: number | null;
}

export interface FinalizationBatch {
  diagnostics: CallDiagnostics[];
  envelopes: FinalizedCallEnvelope[];
  failures: CorrelationFailure[];
}

export class CallCorrelator {
  private readonly calls = new Map<string, LogicalCall>();
  private readonly finalized = new Map<string, number>();

  constructor(private readonly options: CorrelatorOptions) {}

  ingest(frame: AmiFrame, now = Date.now()): void {
    this.prune(now);
    const linkedId = clean(amiValue(frame, "Linkedid"));
    if (!linkedId || this.finalized.has(linkedId)) return;
    const event = clean(amiValue(frame, "Event"));
    if (!event) return;
    const uniqueId = clean(amiValue(frame, "Uniqueid"));
    const destinationUniqueId = clean(amiValue(frame, "DestUniqueid"));
    if (!uniqueId && !destinationUniqueId) return;

    const time = frameTime(frame, now);
    const existing = this.calls.get(linkedId);
    if (!existing && this.calls.size >= MAX_TRACKED_CALLS) this.removeOldestCall();
    const logicalCall: LogicalCall = existing ?? {
      answerEvidence: new Set(),
      hangupCauses: new Set(),
      lastEventAt: time,
      legs: new Map(),
      linkedId,
      observations: [],
      observedDialBegin: false,
      sequence: 0,
      startedAt: time,
    };
    logicalCall.startedAt = Math.min(logicalCall.startedAt, time);
    logicalCall.lastEventAt = Math.max(logicalCall.lastEventAt, time);
    delete logicalCall.finalizeAt;
    this.calls.set(linkedId, logicalCall);

    const legIds = new Set([uniqueId, destinationUniqueId].filter((id): id is string => Boolean(id)));
    const newLegCount = [...legIds].filter((id) => !logicalCall.legs.has(id)).length;
    if (logicalCall.legs.size + newLegCount > MAX_LEGS_PER_CALL) {
      this.calls.delete(linkedId);
      return;
    }
    if (uniqueId) ensureLeg(logicalCall, uniqueId);
    if (destinationUniqueId) ensureLeg(logicalCall, destinationUniqueId);
    if (!this.observeEndpoints(logicalCall, frame, uniqueId, destinationUniqueId)) {
      this.calls.delete(linkedId);
      return;
    }
    this.applyEvent(logicalCall, event, frame, uniqueId, destinationUniqueId, time);
    this.scheduleIfTerminal(logicalCall);
  }

  finalizeDue(now = Date.now()): FinalizationBatch {
    this.prune(now);
    const diagnostics: CallDiagnostics[] = [];
    const envelopes: FinalizedCallEnvelope[] = [];
    const failures: CorrelationFailure[] = [];
    for (const [linkedId, logicalCall] of this.calls) {
      if (!logicalCall.finalizeAt || logicalCall.finalizeAt > now || !allTerminal(logicalCall)) continue;
      const jobId = providerCallKey(this.options.accountNamespace, linkedId);
      try {
        const envelope = this.toEnvelope(logicalCall, jobId);
        envelopes.push(envelope);
        diagnostics.push(toDiagnostics(logicalCall, envelope));
      } catch {
        failures.push({ category: "endpoint_mapping_failed", jobId });
      }
      this.calls.delete(linkedId);
      this.finalized.set(linkedId, now);
      while (this.finalized.size > MAX_FINALIZED_CALLS) {
        const oldest = this.finalized.keys().next().value as string | undefined;
        if (!oldest) break;
        this.finalized.delete(oldest);
      }
    }
    return { diagnostics, envelopes, failures };
  }

  /** An AMI observation gap makes every in-flight classification unsafe. */
  discardActiveCalls(): void {
    this.calls.clear();
  }

  private observeEndpoints(
    logicalCall: LogicalCall,
    frame: AmiFrame,
    uniqueId: string | undefined,
    destinationUniqueId: string | undefined,
  ): boolean {
    for (const source of frameValues(frame, this.options.sourceNumberFields)) {
      for (const destination of frameValues(frame, this.options.destinationNumberFields)) {
        const sourceExtension = this.options.internalNumberMap[source];
        const destinationExtension = this.options.internalNumberMap[destination];
        if (Boolean(sourceExtension) === Boolean(destinationExtension)) continue;

        const direction: CallDirection = sourceExtension ? "OUTBOUND" : "INBOUND";
        const external = sourceExtension ? destination : source;
        const anonymous = isAnonymous(external);
        const externalPhoneE164 = anonymous
          ? undefined
          : normalizePhone(external, this.options.defaultCountry);
        if (!anonymous && !externalPhoneE164) continue;
        const internalExtension = sourceExtension ?? destinationExtension;
        if (!internalExtension) continue;
        const internalLegId = sourceExtension ? uniqueId : destinationUniqueId ?? uniqueId;
        const duplicate = logicalCall.observations.some((observation) =>
          observation.direction === direction &&
          observation.externalPhoneE164 === externalPhoneE164 &&
          observation.anonymous === anonymous &&
          observation.internalExtension === internalExtension &&
          observation.internalLegId === internalLegId
        );
        if (!duplicate) {
          if (logicalCall.observations.length >= MAX_OBSERVATIONS_PER_CALL) return false;
          logicalCall.sequence += 1;
          logicalCall.observations.push({
            anonymous,
            direction,
            ...(externalPhoneE164 ? { externalPhoneE164 } : {}),
            internalExtension,
            ...(internalLegId ? { internalLegId } : {}),
            sequence: logicalCall.sequence,
          });
        }
        return true;
      }
    }
    return true;
  }

  private applyEvent(
    logicalCall: LogicalCall,
    event: string,
    frame: AmiFrame,
    uniqueId: string | undefined,
    destinationUniqueId: string | undefined,
    time: number,
  ): void {
    if (event === "DialBegin") logicalCall.observedDialBegin = true;
    if (event === "Hangup" && uniqueId) {
      markTerminal(logicalCall, uniqueId, time);
      const cause = clean(amiValue(frame, "Cause"));
      if (cause && /^\d{1,3}$/.test(cause)) logicalCall.hangupCauses.add(cause);
    }

    if (event === "DialEnd") {
      const status = clean(amiValue(frame, "DialStatus"))?.toUpperCase();
      const dialedLeg = destinationUniqueId ?? uniqueId;
      if (status === "ANSWER" && dialedLeg) {
        markAnswered(logicalCall, dialedLeg, time);
        logicalCall.answerEvidence.add("dial_answer");
      }
      if (status && TERMINAL_DIAL_STATUSES.has(status) && dialedLeg) {
        markTerminal(logicalCall, dialedLeg, time);
      }
    }

    const state = clean(amiValue(frame, "ChannelStateDesc"))?.toLowerCase();
    const stateNumber = clean(amiValue(frame, "ChannelState"));
    if (event === "Newstate" && uniqueId && (state === "up" || stateNumber === "6")) {
      markAnswered(logicalCall, uniqueId, time);
      logicalCall.answerEvidence.add("channel_up");
    }
  }

  private scheduleIfTerminal(logicalCall: LogicalCall): void {
    if (!allTerminal(logicalCall)) return;
    logicalCall.finalizeAt = logicalCall.lastEventAt + this.options.quietPeriodMs;
  }

  private toEnvelope(logicalCall: LogicalCall, jobId: string): FinalizedCallEnvelope {
    const observation = selectObservation(logicalCall);
    const directions = new Set(logicalCall.observations.map(({ direction }) => direction));
    if (directions.size !== 1) throw new Error("Conflicting call directions");
    const externalNumbers = new Set(
      logicalCall.observations.flatMap(({ externalPhoneE164 }) => externalPhoneE164 ? [externalPhoneE164] : []),
    );
    const hasAnonymous = logicalCall.observations.some(({ anonymous }) => anonymous);
    if (externalNumbers.size > 1 || (externalNumbers.size === 1 && hasAnonymous)) {
      throw new Error("Conflicting external call identities");
    }
    const answeredTimes = [...logicalCall.legs.values()]
      .flatMap(({ answeredAt }) => answeredAt === undefined ? [] : [answeredAt]);
    const terminalTimes = [...logicalCall.legs.values()]
      .flatMap(({ terminalAt }) => terminalAt === undefined ? [] : [terminalAt]);
    const answeredAt = answeredTimes.length > 0 ? Math.min(...answeredTimes) : undefined;
    const endedAt = terminalTimes.length > 0 ? Math.max(...terminalTimes) : logicalCall.lastEventAt;
    const status = answeredAt === undefined ? "UNANSWERED" : "ANSWERED";
    const directionLabel = observation.direction === "INBOUND" ? "Inbound" : "Outbound";
    return {
      answeredAt: answeredAt === undefined ? null : new Date(answeredAt).toISOString(),
      direction: observation.direction,
      durationSeconds: Math.max(0, Math.floor((endedAt - logicalCall.startedAt) / 1_000)),
      endedAt: new Date(endedAt).toISOString(),
      externalPhoneE164: externalNumbers.values().next().value ?? null,
      internalExtension: observation.internalExtension,
      providerCallId: logicalCall.linkedId,
      providerCallKey: jobId,
      startedAt: new Date(logicalCall.startedAt).toISOString(),
      status,
      summary: `${directionLabel} ${status === "ANSWERED" ? "answered" : "unanswered"} call`,
    };
  }

  private prune(now: number): void {
    const staleCutoff = now - STALE_CALL_AFTER_MS;
    for (const [linkedId, logicalCall] of this.calls) {
      if (logicalCall.lastEventAt < staleCutoff) this.calls.delete(linkedId);
    }

    const cutoff = now - COMPLETED_RETENTION_MS;
    for (const [linkedId, finalizedAt] of this.finalized) {
      if (finalizedAt < cutoff) this.finalized.delete(linkedId);
    }
  }

  private removeOldestCall(): void {
    let oldest: LogicalCall | undefined;
    for (const logicalCall of this.calls.values()) {
      if (!oldest || logicalCall.lastEventAt < oldest.lastEventAt) oldest = logicalCall;
    }
    if (oldest) this.calls.delete(oldest.linkedId);
  }
}

function toDiagnostics(logicalCall: LogicalCall, envelope: FinalizedCallEnvelope): CallDiagnostics {
  const talkSeconds = envelope.answeredAt === null
    ? null
    : Math.max(0, Math.round((Date.parse(envelope.endedAt) - Date.parse(envelope.answeredAt)) / 100) / 10);
  return {
    answerEvidence: [...logicalCall.answerEvidence].sort(),
    callStatus: envelope.status,
    direction: envelope.direction,
    hangupCauses: [...logicalCall.hangupCauses].sort(),
    jobId: envelope.providerCallKey,
    legs: logicalCall.legs.size,
    talkSeconds,
  };
}

export function providerCallKey(accountNamespace: string, linkedId: string): string {
  return createHash("sha256").update(`${accountNamespace}:${linkedId}`).digest("hex");
}

function ensureLeg(logicalCall: LogicalCall, id: string): Leg {
  const existing = logicalCall.legs.get(id);
  if (existing) return existing;
  const leg: Leg = { terminal: false };
  logicalCall.legs.set(id, leg);
  return leg;
}

function markAnswered(logicalCall: LogicalCall, id: string, time: number): void {
  const leg = ensureLeg(logicalCall, id);
  leg.answeredAt = leg.answeredAt === undefined ? time : Math.min(leg.answeredAt, time);
}

function markTerminal(logicalCall: LogicalCall, id: string, time: number): void {
  const leg = ensureLeg(logicalCall, id);
  leg.terminal = true;
  leg.terminalAt = leg.terminalAt === undefined ? time : Math.max(leg.terminalAt, time);
}

function allTerminal(logicalCall: LogicalCall): boolean {
  return logicalCall.observedDialBegin &&
    logicalCall.legs.size > 0 &&
    [...logicalCall.legs.values()].every(({ terminal }) => terminal);
}

function selectObservation(logicalCall: LogicalCall): EndpointObservation {
  if (logicalCall.observations.length === 0) throw new Error("No exact endpoint mapping");
  const answeredLegIds = new Set(
    [...logicalCall.legs.entries()]
      .filter(([, leg]) => leg.answeredAt !== undefined)
      .map(([id]) => id),
  );
  const answered = logicalCall.observations.filter(({ internalLegId }) =>
    internalLegId !== undefined && answeredLegIds.has(internalLegId)
  );
  const candidates = answered.length > 0 ? answered : logicalCall.observations;
  const extensions = new Set(candidates.map(({ internalExtension }) => internalExtension));
  if (answered.length > 0 && extensions.size > 1) {
    throw new Error("Multiple answered internal extensions");
  }
  const selected = [...candidates].sort((left, right) => left.sequence - right.sequence)[0];
  if (!selected) throw new Error("No endpoint mapping candidate");
  return selected;
}

function frameValues(frame: AmiFrame, fields: string[]): string[] {
  const values: string[] = [];
  for (const field of fields) {
    const value = clean(amiValue(frame, field));
    if (value) values.push(value);
  }
  return values;
}

function isAnonymous(value: string): boolean {
  return ANONYMOUS_VALUES.has(value.trim().toLowerCase());
}

function clean(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned || undefined;
}

function frameTime(frame: AmiFrame, fallback: number): number {
  const timestamp = Number(amiValue(frame, "Timestamp"));
  return Number.isFinite(timestamp) && timestamp > 0 ? Math.floor(timestamp * 1_000) : fallback;
}
