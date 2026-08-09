const allowedFields = new Set([
  "attachments",
  "attempt",
  "category",
  "durationMs",
  "event",
  "jobId",
  "recipients",
  "status",
]);

export const logEvent = (fields, write = console.log) => {
  const safe = {};
  for (const [key, value] of Object.entries(fields)) {
    if (allowedFields.has(key) && value !== undefined) {
      safe[key] = value;
    }
  }
  write(JSON.stringify(safe));
};
