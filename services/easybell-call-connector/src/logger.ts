const allowedFields = new Set([
  "answerEvidence",
  "attempt",
  "authenticated",
  "callStatus",
  "category",
  "connected",
  "direction",
  "durationMs",
  "event",
  "hangupCauses",
  "jobId",
  "legs",
  "port",
  "signal",
  "status",
  "talkSeconds",
]);

export function logEvent(
  fields: Record<string, unknown>,
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): void {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (allowedFields.has(key) && value !== undefined) safe[key] = value;
  }
  write(JSON.stringify({ ...safe, time: new Date().toISOString() }));
}
