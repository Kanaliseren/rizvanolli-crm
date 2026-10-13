export interface CallCandidate {
  answeredAt: string;
  company?: { name?: string | null | undefined } | null | undefined;
  companyId: string | null;
  durationSeconds: number;
  endedAt: string;
  id: string;
  internalExtension: string;
  matchStatus: "MATCHED" | "NO_MATCH" | "AMBIGUOUS" | "ANONYMOUS";
  person?: { name?: { firstName?: string | null | undefined; lastName?: string | null | undefined } | null | undefined } | null | undefined;
  personId: string | null;
  /** Null until a recording claimed the Call; a claimed Call (FAILED included) never receives another recording. */
  processingStatus?: "UPLOADED" | "TRANSCRIBING" | "SUMMARIZING" | "COMPLETE" | "FAILED" | null | undefined;
  providerCallId: string;
  providerCallKey: string;
  status: "ANSWERED" | "UNANSWERED";
}

/**
 * Observed recording lengths track the AMI talk time within about 0.1 s on outbound calls and
 * about 1.2 s on inbound calls, so the absolute floor stays small; the relative part covers
 * clock drift on long calls.
 */
const DURATION_TOLERANCE_FLOOR_SECONDS = 2;
const DURATION_TOLERANCE_RATIO = 0.08;
/** The app uploads within seconds of hang-up; this is the "fresh upload" horizon for tie-breaks. */
const FRESH_UPLOAD_MS = 60_000;
/** Older candidates must end at least this much earlier before a fresh upload may out-rank them. */
const STALE_CANDIDATE_MARGIN_MS = 5 * 60_000;

export function correlateCall(
  candidates: readonly CallCandidate[],
  input: { durationSeconds: number; extensions: readonly string[]; uploadedAt: string },
): CallCandidate | null {
  const uploadedAtMs = Date.parse(input.uploadedAt);
  // Claimed Calls stay in the match set so they can veto a stale fallback below; they are only
  // removed from the set of Calls this recording may take.
  const matches = candidates.filter((candidate) => {
    // The recording only needs a unique Call; its contact can be linked later.
    if (
      !input.extensions.includes(candidate.internalExtension) ||
      candidate.status !== "ANSWERED" ||
      !candidate.providerCallId ||
      !candidate.providerCallKey
    ) return false;
    const answeredAtMs = Date.parse(candidate.answeredAt);
    const endedAtMs = Date.parse(candidate.endedAt);
    if (!Number.isFinite(answeredAtMs) || !Number.isFinite(endedAtMs) || endedAtMs <= answeredAtMs) {
      return false;
    }
    const talkSeconds = (endedAtMs - answeredAtMs) / 1_000;
    const tolerance = Math.max(DURATION_TOLERANCE_FLOOR_SECONDS, talkSeconds * DURATION_TOLERANCE_RATIO);
    const uploadDelayMs = uploadedAtMs - endedAtMs;
    return (
      Math.abs(talkSeconds - input.durationSeconds) <= tolerance &&
      input.durationSeconds <= candidate.durationSeconds + 3 &&
      uploadDelayMs >= -30_000 &&
      uploadDelayMs <= 30 * 60_000
    );
  });
  const available = matches.filter((candidate) => !isClaimed(candidate));
  const winner = selectWinner(available, uploadedAtMs);
  if (!winner) return null;
  // A claimed Call that ended after the winner means another recording took the fresher Call;
  // this upload most likely belonged to that one too and must not fall back to an older Call.
  const winnerEndedAt = Date.parse(winner.endedAt);
  if (matches.some((candidate) => isClaimed(candidate) && Date.parse(candidate.endedAt) > winnerEndedAt)) return null;
  return winner;
}

/**
 * Any processing status means a job owns the Call, including FAILED: that job keeps its callId
 * and Redis reservation for an operator retry, so no other upload may take the Call.
 */
function isClaimed(candidate: CallCandidate): boolean {
  return candidate.processingStatus !== null && candidate.processingStatus !== undefined;
}

function selectWinner(matches: readonly CallCandidate[], uploadedAtMs: number): CallCandidate | null {
  if (matches.length === 1) return matches[0] ?? null;
  if (matches.length === 0) return null;
  // Several short Calls of near-equal length: a recording uploaded within a minute of one Call's
  // end belongs to that Call when every other candidate ended minutes earlier.
  const byRecency = [...matches].sort((left, right) => Date.parse(right.endedAt) - Date.parse(left.endedAt));
  const freshest = byRecency[0]!;
  const runnerUp = byRecency[1]!;
  const freshDelay = uploadedAtMs - Date.parse(freshest.endedAt);
  const gap = Date.parse(freshest.endedAt) - Date.parse(runnerUp.endedAt);
  if (freshDelay >= 0 && freshDelay <= FRESH_UPLOAD_MS && gap >= STALE_CANDIDATE_MARGIN_MS) return freshest;
  return null;
}
