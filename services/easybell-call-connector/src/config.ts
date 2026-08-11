export interface Config {
  port: number;
  amiEnabled: boolean;
  amiTls: boolean;
  amiHost: string;
  amiPort: number;
  amiUsername?: string;
  amiSecret?: string;
  probeHashKey?: string;
  staleAfterMs: number;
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

export function loadConfig(): Config {
  const amiEnabled = parseBoolean("AMI_CONNECT_ENABLED", false);
  const amiTls = parseBoolean("AMI_TLS", true);

  if (!amiTls && optional("AMI_ALLOW_PLAINTEXT") !== "I_UNDERSTAND") {
    throw new Error(
      "Plaintext AMI requires AMI_ALLOW_PLAINTEXT=I_UNDERSTAND",
    );
  }

  const amiUsername = optional("AMI_USERNAME");
  const amiSecret = optional("AMI_SECRET");
  const probeHashKey = optional("PROBE_HASH_KEY");

  if (amiEnabled && (!amiUsername || !amiSecret || !probeHashKey)) {
    throw new Error(
      "AMI_USERNAME, AMI_SECRET, and PROBE_HASH_KEY are required when AMI_CONNECT_ENABLED=true",
    );
  }

  if (probeHashKey && Buffer.byteLength(probeHashKey, "utf8") < 32) {
    throw new Error("PROBE_HASH_KEY must contain at least 32 bytes");
  }

  const staleAfterMs = Number(process.env.AMI_STALE_AFTER_MS ?? 90_000);
  if (!Number.isInteger(staleAfterMs) || staleAfterMs < 30_000) {
    throw new Error("AMI_STALE_AFTER_MS must be an integer of at least 30000");
  }

  return {
    port: parsePort("PORT", 8080),
    amiEnabled,
    amiTls,
    amiHost: optional("AMI_HOST") ?? "jarvis.easybell.de",
    amiPort: parsePort("AMI_PORT", 5039),
    staleAfterMs,
    ...(amiUsername ? { amiUsername } : {}),
    ...(amiSecret ? { amiSecret } : {}),
    ...(probeHashKey ? { probeHashKey } : {}),
  };
}
