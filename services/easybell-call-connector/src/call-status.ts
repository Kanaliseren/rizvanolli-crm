import { amiValue, type AmiFrame } from "./frames.js";

export const finalCallStatuses = ["ANSWERED", "UNANSWERED"] as const;

export type FinalCallStatus = typeof finalCallStatuses[number];

export interface FinalizedCallStatus {
  providerCallKey: string;
  status: FinalCallStatus;
  startedAt: number;
  answeredAt?: number;
  endedAt: number;
}

interface TrackedCall {
  internalId: number;
  providerCallKey: string;
  providerCallKeyIsLinkedId: boolean;
  aliases: Set<string>;
  startedAt: number;
  lastSeenAt: number;
  lastHangupAt?: number;
  answeredAt?: number;
  observedDialBegin: boolean;
  dialAttempts: Map<string, DialAttemptProgress>;
  activeChannelIds: Set<string>;
}

interface DialAttemptProgress {
  begun: number;
  terminal: number;
}

export interface CallStatusTrackerOptions {
  quietAfterHangupMs?: number;
  staleAfterMs?: number;
  completedRetentionMs?: number;
  maxTrackedCalls?: number;
  maxAliasesPerCall?: number;
  maxCompletedAliases?: number;
}

const trackedEvents = new Set([
  "BridgeEnter",
  "DialBegin",
  "DialEnd",
  "Hangup",
  "Newchannel",
  "Newstate",
]);

const terminalDialStatuses = new Set([
  "ABORT",
  "ANSWER",
  "BUSY",
  "CANCEL",
  "CHANUNAVAIL",
  "CONGESTION",
  "NOANSWER",
]);

export class CallStatusTracker {
  private readonly calls = new Map<number, TrackedCall>();
  private readonly callByAlias = new Map<string, number>();
  private readonly completedAliases = new Map<string, number>();
  private readonly quietAfterHangupMs: number;
  private readonly staleAfterMs: number;
  private readonly completedRetentionMs: number;
  private readonly maxTrackedCalls: number;
  private readonly maxAliasesPerCall: number;
  private readonly maxCompletedAliases: number;
  private nextInternalId = 1;

  constructor(options: CallStatusTrackerOptions = {}) {
    this.quietAfterHangupMs = nonNegativeInteger(
      "quietAfterHangupMs",
      options.quietAfterHangupMs ?? 5_000,
    );
    this.staleAfterMs = positiveInteger(
      "staleAfterMs",
      options.staleAfterMs ?? 6 * 60 * 60 * 1_000,
    );
    this.completedRetentionMs = positiveInteger(
      "completedRetentionMs",
      options.completedRetentionMs ?? 24 * 60 * 60 * 1_000,
    );
    this.maxTrackedCalls = positiveInteger(
      "maxTrackedCalls",
      options.maxTrackedCalls ?? 10_000,
    );
    this.maxAliasesPerCall = positiveInteger(
      "maxAliasesPerCall",
      options.maxAliasesPerCall ?? 256,
    );
    this.maxCompletedAliases = positiveInteger(
      "maxCompletedAliases",
      options.maxCompletedAliases ?? 100_000,
    );
  }

  ingest(frame: AmiFrame, now = Date.now()): void {
    const event = amiValue(frame, "Event");
    if (!event || !trackedEvents.has(event)) return;

    const linkedId = amiValue(frame, "Linkedid");
    const uniqueId = amiValue(frame, "Uniqueid");
    const destinationUniqueId = amiValue(frame, "DestUniqueid");
    const destinationLinkedId = amiValue(frame, "DestLinkedid");
    const identifiers = uniqueNonEmpty([
      linkedId,
      destinationLinkedId,
      uniqueId,
      destinationUniqueId,
    ]);
    if (identifiers.length === 0) return;

    const completedAt = identifiers
      .map((identifier) => this.completedAliases.get(identifier))
      .find((value): value is number => value !== undefined);
    if (completedAt !== undefined) {
      for (const identifier of identifiers) {
        this.rememberCompletedAlias(identifier, completedAt);
      }
      return;
    }

    const call = this.resolveCall(identifiers, linkedId, now);
    if (!call) return;
    call.lastSeenAt = now;

    if (
      event === "Newchannel" ||
      event === "Newstate" ||
      event === "BridgeEnter" ||
      event === "DialBegin"
    ) {
      if (uniqueId) call.activeChannelIds.add(uniqueId);
      if (event === "DialBegin" && destinationUniqueId) {
        call.activeChannelIds.add(destinationUniqueId);
      }
    }

    if (event === "DialBegin") {
      call.observedDialBegin = true;
      const attemptId = dialAttemptId(uniqueId, destinationUniqueId);
      if (attemptId) {
        const progress = call.dialAttempts.get(attemptId) ?? { begun: 0, terminal: 0 };
        progress.begun += 1;
        call.dialAttempts.set(attemptId, progress);
      }
    }

    const dialStatus = event === "DialEnd"
      ? amiValue(frame, "DialStatus")?.toUpperCase()
      : undefined;
    const attemptId = dialAttemptId(uniqueId, destinationUniqueId);
    const attemptProgress = attemptId ? call.dialAttempts.get(attemptId) : undefined;
    const recognizedAttemptTerminal =
      dialStatus !== undefined &&
      terminalDialStatuses.has(dialStatus) &&
      attemptProgress !== undefined &&
      attemptProgress.terminal < attemptProgress.begun;
    if (recognizedAttemptTerminal) {
      attemptProgress.terminal += 1;
    }

    if (call.observedDialBegin && dialStatus === "ANSWER") {
      call.answeredAt ??= now;
    }

    if (event === "Hangup") {
      if (uniqueId) call.activeChannelIds.delete(uniqueId);
      call.lastHangupAt = Math.max(call.lastHangupAt ?? now, now);
    }
  }

  sweep(now = Date.now()): FinalizedCallStatus[] {
    const finalized: FinalizedCallStatus[] = [];

    for (const call of this.calls.values()) {
      if (
        call.lastHangupAt !== undefined &&
        call.observedDialBegin &&
        call.dialAttempts.size > 0 &&
        (call.answeredAt !== undefined || everyAttemptIsTerminal(call.dialAttempts)) &&
        call.activeChannelIds.size === 0 &&
        now - call.lastSeenAt >= this.quietAfterHangupMs
      ) {
        finalized.push({
          providerCallKey: call.providerCallKey,
          status: call.answeredAt === undefined ? "UNANSWERED" : "ANSWERED",
          startedAt: call.startedAt,
          ...(call.answeredAt === undefined ? {} : { answeredAt: call.answeredAt }),
          endedAt: call.lastHangupAt,
        });
        this.removeCall(call);
        for (const alias of call.aliases) {
          this.rememberCompletedAlias(alias, now);
        }
        continue;
      }

      if (now - call.lastSeenAt >= this.staleAfterMs) {
        this.removeCall(call);
      }
    }

    for (const [alias, completedAt] of this.completedAliases) {
      if (now - completedAt >= this.completedRetentionMs) {
        this.completedAliases.delete(alias);
      }
    }

    return finalized;
  }

  /**
   * A reconnect creates an observation gap, so any in-flight classification is
   * unsafe. Completed aliases remain bounded and retained for late-frame dedupe.
   */
  discardActiveCalls(): void {
    this.calls.clear();
    this.callByAlias.clear();
  }

  private resolveCall(
    identifiers: string[],
    linkedId: string | undefined,
    now: number,
  ): TrackedCall | undefined {
    const matchedCalls = new Set<TrackedCall>();
    for (const identifier of identifiers) {
      const internalId = this.callByAlias.get(identifier);
      if (internalId === undefined) continue;
      const matched = this.calls.get(internalId);
      if (matched) matchedCalls.add(matched);
    }

    let call = [...matchedCalls].sort(
      (left, right) => left.startedAt - right.startedAt || left.internalId - right.internalId,
    )[0];
    if (!call) {
      call = {
        internalId: this.nextInternalId++,
        providerCallKey: linkedId ?? identifiers[0]!,
        providerCallKeyIsLinkedId: linkedId !== undefined,
        aliases: new Set<string>(),
        startedAt: now,
        lastSeenAt: now,
        observedDialBegin: false,
        dialAttempts: new Map<string, DialAttemptProgress>(),
        activeChannelIds: new Set<string>(),
      };
      this.calls.set(call.internalId, call);
    }

    for (const matched of matchedCalls) {
      if (matched === call) continue;
      if (!call.providerCallKeyIsLinkedId && matched.providerCallKeyIsLinkedId) {
        call.providerCallKey = matched.providerCallKey;
        call.providerCallKeyIsLinkedId = true;
      }
      call.startedAt = Math.min(call.startedAt, matched.startedAt);
      call.lastSeenAt = Math.max(call.lastSeenAt, matched.lastSeenAt);
      const lastHangupAt = latest(call.lastHangupAt, matched.lastHangupAt);
      if (lastHangupAt !== undefined) call.lastHangupAt = lastHangupAt;
      const answeredAt = earliest(call.answeredAt, matched.answeredAt);
      if (answeredAt !== undefined) call.answeredAt = answeredAt;
      call.observedDialBegin ||= matched.observedDialBegin;
      for (const [attemptId, matchedProgress] of matched.dialAttempts) {
        const progress = call.dialAttempts.get(attemptId) ?? { begun: 0, terminal: 0 };
        progress.begun += matchedProgress.begun;
        progress.terminal += matchedProgress.terminal;
        call.dialAttempts.set(attemptId, progress);
      }
      for (const channelId of matched.activeChannelIds) {
        call.activeChannelIds.add(channelId);
      }
      for (const alias of matched.aliases) {
        call.aliases.add(alias);
        this.callByAlias.set(alias, call.internalId);
      }
      this.calls.delete(matched.internalId);
    }

    if (call.aliases.size + identifiers.filter((id) => !call.aliases.has(id)).length > this.maxAliasesPerCall) {
      this.removeCall(call);
      return undefined;
    }

    for (const identifier of identifiers) {
      call.aliases.add(identifier);
      this.callByAlias.set(identifier, call.internalId);
    }
    if (linkedId && !call.providerCallKeyIsLinkedId) {
      call.providerCallKey = linkedId;
      call.providerCallKeyIsLinkedId = true;
    }

    this.enforceTrackedCallLimit(call.internalId);
    return this.calls.get(call.internalId);
  }

  private enforceTrackedCallLimit(currentInternalId: number): void {
    while (this.calls.size > this.maxTrackedCalls) {
      const oldest = this.calls.values().next().value as TrackedCall | undefined;
      if (!oldest) return;
      this.removeCall(oldest);
      if (oldest.internalId === currentInternalId) return;
    }
  }

  private removeCall(call: TrackedCall): void {
    this.calls.delete(call.internalId);
    for (const alias of call.aliases) {
      if (this.callByAlias.get(alias) === call.internalId) {
        this.callByAlias.delete(alias);
      }
    }
  }

  private rememberCompletedAlias(alias: string, completedAt: number): void {
    if (this.completedAliases.has(alias)) this.completedAliases.delete(alias);
    this.completedAliases.set(alias, completedAt);
    while (this.completedAliases.size > this.maxCompletedAliases) {
      const oldestAlias = this.completedAliases.keys().next().value as string | undefined;
      if (oldestAlias === undefined) return;
      this.completedAliases.delete(oldestAlias);
    }
  }
}

function uniqueNonEmpty(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function dialAttemptId(
  uniqueId: string | undefined,
  destinationUniqueId: string | undefined,
): string | undefined {
  return destinationUniqueId ?? uniqueId;
}

function everyAttemptIsTerminal(attempts: Map<string, DialAttemptProgress>): boolean {
  return [...attempts.values()].every(
    ({ begun, terminal }) => begun > 0 && terminal >= begun,
  );
}

function earliest(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.min(left, right);
}

function latest(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

function nonNegativeInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return value;
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}
