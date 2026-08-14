import { isSupportedCountry, type CountryCode } from "libphonenumber-js";

export interface Config {
  port: number;
  amiEnabled: boolean;
  amiTls: boolean;
  amiHost: string;
  amiPort: number;
  amiUsername?: string;
  amiSecret?: string;
  staleAfterMs: number;
  callSyncEnabled: boolean;
  accountNamespace?: string;
  defaultCountry: CountryCode;
  destinationNumberFields: string[];
  internalNumberMap: Readonly<Record<string, string>>;
  quietPeriodMs: number;
  redisUrl?: string;
  sourceNumberFields: string[];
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
  if (!value) throw new Error(`${name} is required when CALL_SYNC_ENABLED=true`);
  return value;
}

function parsePositiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function parseFieldList(name: string): string[] {
  const values = required(name).split(",").map((value) => value.trim());
  if (values.some((value) => !/^[A-Za-z][A-Za-z0-9]*$/.test(value))) {
    throw new Error(`${name} must contain comma-separated AMI field names`);
  }
  return [...new Set(values)];
}

function parseInternalNumberMap(): Readonly<Record<string, string>> {
  const raw = required("AMI_INTERNAL_NUMBER_MAP_JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("AMI_INTERNAL_NUMBER_MAP_JSON must be a JSON object");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AMI_INTERNAL_NUMBER_MAP_JSON must be a JSON object");
  }

  const entries = Object.entries(parsed);
  if (
    entries.length === 0 ||
    entries.some(([providerNumber, extension]) =>
      providerNumber.trim() !== providerNumber ||
      providerNumber.length === 0 ||
      typeof extension !== "string" ||
      extension.trim().length === 0
    )
  ) {
    throw new Error("AMI_INTERNAL_NUMBER_MAP_JSON must map exact AMI numbers to non-empty extensions");
  }
  return Object.freeze(Object.fromEntries(entries.map(([number, extension]) => [number, extension.trim()])));
}

function parseTwentyBaseUrl(): string {
  const raw = required("TWENTY_BASE_URL");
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
  const amiEnabled = parseBoolean("AMI_CONNECT_ENABLED", false);
  const amiTls = parseBoolean("AMI_TLS", true);
  const callSyncEnabled = parseBoolean("CALL_SYNC_ENABLED", false);

  if (!amiTls && optional("AMI_ALLOW_PLAINTEXT") !== "I_UNDERSTAND") {
    throw new Error(
      "Plaintext AMI requires AMI_ALLOW_PLAINTEXT=I_UNDERSTAND",
    );
  }

  const amiUsername = optional("AMI_USERNAME");
  const amiSecret = optional("AMI_SECRET");

  if (amiEnabled && (!amiUsername || !amiSecret)) {
    throw new Error(
      "AMI_USERNAME and AMI_SECRET are required when AMI_CONNECT_ENABLED=true",
    );
  }

  const staleAfterMs = Number(process.env.AMI_STALE_AFTER_MS ?? 90_000);
  if (!Number.isInteger(staleAfterMs) || staleAfterMs < 30_000) {
    throw new Error("AMI_STALE_AFTER_MS must be an integer of at least 30000");
  }

  const configuredCountry = (optional("PHONE_DEFAULT_COUNTRY") ?? "NL").toUpperCase();
  if (!isSupportedCountry(configuredCountry)) {
    throw new Error("PHONE_DEFAULT_COUNTRY must be a supported ISO 3166-1 alpha-2 country code");
  }

  const syncConfig = callSyncEnabled
    ? {
        accountNamespace: required("EASYBELL_ACCOUNT_NAMESPACE"),
        destinationNumberFields: parseFieldList("AMI_DESTINATION_NUMBER_FIELDS"),
        internalNumberMap: parseInternalNumberMap(),
        redisUrl: required("REDIS_URL"),
        sourceNumberFields: parseFieldList("AMI_SOURCE_NUMBER_FIELDS"),
        twentyApiKey: required("TWENTY_API_KEY"),
        twentyBaseUrl: parseTwentyBaseUrl(),
      }
    : {
        destinationNumberFields: [],
        internalNumberMap: Object.freeze({}),
        sourceNumberFields: [],
      };

  return {
    port: parsePort("PORT", 8080),
    amiEnabled,
    amiTls,
    amiHost: optional("AMI_HOST") ?? "jarvis.easybell.de",
    amiPort: parsePort("AMI_PORT", 5039),
    staleAfterMs,
    callSyncEnabled,
    defaultCountry: configuredCountry,
    quietPeriodMs: parsePositiveInteger("CALL_QUIET_PERIOD_MS", 5_000),
    ...syncConfig,
    ...(amiUsername ? { amiUsername } : {}),
    ...(amiSecret ? { amiSecret } : {}),
  };
}
