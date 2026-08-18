/**
 * Deny-by-default structured logging.
 *
 * Only the fields below can ever reach stdout. Subjects, bodies, handles,
 * display names, recipients, and any other personal data have no allowlisted
 * field name, so they cannot be logged even accidentally: unknown fields are
 * dropped rather than redacted heuristically, and the original object is never
 * serialized.
 */
const allowedFields = new Set([
  "actualCount",
  "attempt",
  "category",
  "count",
  "createdCount",
  "cursorTs",
  "deficit",
  "deletedCount",
  "durationMs",
  "event",
  "expectedCount",
  "explainedCount",
  "guardPct",
  "messageId",
  "mode",
  "operation",
  "page",
  "port",
  "quarantinedCount",
  "recordId",
  "redisReady",
  "requestCount",
  "scannedCount",
  "signal",
  "skippedCount",
  "status",
  "updatedCount",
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
