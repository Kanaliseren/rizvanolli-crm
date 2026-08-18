export interface Config {
  bodyMaxBytes: number;
  deleteGuardPct: number;
  emailSyncEnabled: boolean;
  forceReconcile?: string;
  pageSize: number;
  pollIntervalMs: number;
  port: number;
  quarantineAfterMs: number;
  redisUrl?: string;
  refreshWindowDays: number;
  retainOrphans: boolean;
  throttleRpm: number;
  twentyApiKey?: string;
  twentyBaseUrl?: string;
}

function parseBoolean(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function parsePort(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} must be an integer from 1 through 65535`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function required(name: string): string {
  const value = optional(name);
  if (!value) throw new Error(`${name} is required when EMAIL_SYNC_ENABLED=true`);
  return value;
}

function parsePositiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function parseBoundedInteger(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = parsePositiveInteger(name, fallback);
  if (value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} through ${maximum}`);
  }
  return value;
}

/**
 * The mass-deletion brake. A guard of 0 would disable the brake entirely and
 * a guard above 100 can never trip, so both are refused rather than accepted
 * as a silently inert configuration.
 */
function parseDeleteGuardPct(): number {
  return parseBoundedInteger("DELETE_GUARD_PCT", 20, 1, 100);
}

/**
 * The single-use nonce authorizing exactly one override sweep. It is only ever
 * compared and stored as an opaque token; it must stay short and printable so
 * an operator can confirm it in the runbook, and it must never look like a
 * boolean, which would make an accidental `FORCE_RECONCILE=true` meaningful.
 */
function parseForceReconcile(): string | undefined {
  const value = optional("FORCE_RECONCILE");
  if (value === undefined) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{3,63}$/.test(value)) {
    throw new Error(
      "FORCE_RECONCILE must be a 4-64 character alphanumeric date nonce (letters, digits, dot, colon, dash, underscore)",
    );
  }
  if (value === "true" || value === "false") {
    throw new Error("FORCE_RECONCILE must be a date nonce, not a boolean");
  }
  return value;
}

function parseTwentyBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("TWENTY_BASE_URL must be a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("TWENTY_BASE_URL must use HTTPS");
  url.pathname = url.pathname.replace(/\/$/, "");
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

export function loadConfig(): Config {
  const emailSyncEnabled = parseBoolean("EMAIL_SYNC_ENABLED", false);

  // The credentials are *required* only when sync is enabled, but they are
  // still *loaded* when it is disabled: the runbook's post-restore recovery
  // (`admin -- reset-cursor`) and quarantine inspection deliberately run while
  // the master switch is off, and they need Redis. Whatever is present is
  // validated in both modes, so a malformed value is refused before a deploy
  // rather than at the moment sync is switched on.
  const redisUrl = emailSyncEnabled ? required("REDIS_URL") : optional("REDIS_URL");
  const twentyApiKey = emailSyncEnabled ? required("TWENTY_API_KEY") : optional("TWENTY_API_KEY");
  const rawBaseUrl = emailSyncEnabled ? required("TWENTY_BASE_URL") : optional("TWENTY_BASE_URL");
  const syncConfig = {
    ...(redisUrl ? { redisUrl } : {}),
    ...(twentyApiKey ? { twentyApiKey } : {}),
    ...(rawBaseUrl ? { twentyBaseUrl: parseTwentyBaseUrl(rawBaseUrl) } : {}),
  };

  const forceReconcile = parseForceReconcile();

  return {
    bodyMaxBytes: parsePositiveInteger("BODY_MAX_BYTES", 100_000),
    deleteGuardPct: parseDeleteGuardPct(),
    emailSyncEnabled,
    // Twenty caps a response at 200 top-level records; a larger page would be
    // silently truncated by the server rather than rejected.
    pageSize: parseBoundedInteger("PAGE_SIZE", 60, 1, 200),
    pollIntervalMs: parsePositiveInteger("POLL_INTERVAL_MS", 60_000),
    port: parsePort("PORT", 8080),
    quarantineAfterMs: parsePositiveInteger("QUARANTINE_AFTER_MS", 21_600_000),
    refreshWindowDays: parsePositiveInteger("REFRESH_WINDOW_DAYS", 90),
    retainOrphans: parseBoolean("RETAIN_ORPHANS", false),
    // The workspace-wide limit is 100 requests/minute shared with every other
    // API key, so the connector never budgets the whole bucket for itself.
    throttleRpm: parseBoundedInteger("THROTTLE_RPM", 30, 1, 100),
    ...syncConfig,
    ...(forceReconcile ? { forceReconcile } : {}),
  };
}
