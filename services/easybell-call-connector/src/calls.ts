export type CallDirection = "INBOUND" | "OUTBOUND";
export type CallStatus = "ANSWERED" | "UNANSWERED";
export type MatchStatus = "MATCHED" | "NO_MATCH" | "AMBIGUOUS" | "ANONYMOUS";

export interface FinalizedCallEnvelope {
  answeredAt: string | null;
  direction: CallDirection;
  durationSeconds: number;
  endedAt: string;
  externalPhoneE164: string | null;
  internalExtension: string;
  providerCallId: string;
  providerCallKey: string;
  startedAt: string;
  status: CallStatus;
  summary: string;
}

export interface MatchedCall extends FinalizedCallEnvelope {
  companyId: string | null;
  matchStatus: MatchStatus;
  personId: string | null;
}
