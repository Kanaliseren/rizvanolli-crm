const allowedFields = new Set([
  "attempt",
  "audioDurationSeconds",
  "billedChannelSeconds",
  "category",
  "durationMs",
  "event",
  "jobId",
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
