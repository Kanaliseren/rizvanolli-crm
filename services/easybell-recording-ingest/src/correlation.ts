export interface CallCandidate {
  answeredAt: string;
  companyId: string | null;
  durationSeconds: number;
  endedAt: string;
  id: string;
  internalExtension: string;
  matchStatus: "MATCHED" | "NO_MATCH" | "AMBIGUOUS" | "ANONYMOUS";
  person?: { name?: { firstName?: string | null | undefined; lastName?: string | null | undefined } | null | undefined } | null | undefined;
  personId: string | null;
  providerCallId: string;
  providerCallKey: string;
  status: "ANSWERED" | "UNANSWERED";
}

export function correlateCall(
  candidates: readonly CallCandidate[],
  input: { durationSeconds: number; extensions: readonly string[]; uploadedAt: string },
): CallCandidate | null {
  const uploadedAtMs = Date.parse(input.uploadedAt);
  const matches = candidates.filter((candidate) => {
    if (
      !input.extensions.includes(candidate.internalExtension) ||
      candidate.status !== "ANSWERED" ||
      candidate.matchStatus !== "MATCHED" ||
      (!candidate.personId && !candidate.companyId) ||
      !candidate.providerCallId ||
      !candidate.providerCallKey
    ) return false;
    const answeredAtMs = Date.parse(candidate.answeredAt);
    const endedAtMs = Date.parse(candidate.endedAt);
    if (!Number.isFinite(answeredAtMs) || !Number.isFinite(endedAtMs) || endedAtMs <= answeredAtMs) {
      return false;
    }
    const talkSeconds = (endedAtMs - answeredAtMs) / 1_000;
    const tolerance = Math.max(5, talkSeconds * 0.08);
    const uploadDelayMs = uploadedAtMs - endedAtMs;
    return (
      Math.abs(talkSeconds - input.durationSeconds) <= tolerance &&
      input.durationSeconds <= candidate.durationSeconds + 3 &&
      uploadDelayMs >= -30_000 &&
      uploadDelayMs <= 30 * 60_000
    );
  });
  return matches.length === 1 ? matches[0] ?? null : null;
}
