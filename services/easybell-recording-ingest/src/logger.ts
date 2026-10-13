const allowedFields = new Set([
  "attempt",
  "audioDurationSeconds",
  "billedChannelSeconds",
  // Opaque Twenty Call id; the audit link between an upload and the Call it enriched.
  "callId",
  "category",
  // Word counts per track from recording classification; never the words themselves.
  "customerWords",
  "durationMs",
  "employeeWords",
  "event",
  "jobId",
  "kind",
  "provider",
  "stage",
  "status",
  "taskCount",
  "transcriptionLatencyMs",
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
