import assert from "node:assert/strict";
import { test } from "vitest";
import { loadConfig } from "../src/config.js";

const managed = [
  "PORT",
  "EMAIL_SYNC_ENABLED",
  "POLL_INTERVAL_MS",
  "PAGE_SIZE",
  "THROTTLE_RPM",
  "BODY_MAX_BYTES",
  "REFRESH_WINDOW_DAYS",
  "QUARANTINE_AFTER_MS",
  "RETAIN_ORPHANS",
  "DELETE_GUARD_PCT",
  "FORCE_RECONCILE",
  "REDIS_URL",
  "TWENTY_API_KEY",
  "TWENTY_BASE_URL",
] as const;

function withEnvironment(values: Record<string, string | undefined>, run: () => void): void {
  const previous = Object.fromEntries(managed.map((key) => [key, process.env[key]]));
  for (const key of managed) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const key of managed) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const enabled = {
  EMAIL_SYNC_ENABLED: "true",
  REDIS_URL: "redis://example.invalid",
  TWENTY_API_KEY: "test-only-api-key",
  TWENTY_BASE_URL: "https://crm.example.invalid",
};

test("defaults to a staged, disabled connector with the documented defaults", () => {
  withEnvironment({}, () => {
    const config = loadConfig();
    assert.equal(config.emailSyncEnabled, false);
    assert.equal(config.port, 8080);
    assert.equal(config.pollIntervalMs, 60_000);
    assert.equal(config.pageSize, 60);
    assert.equal(config.throttleRpm, 30);
    assert.equal(config.bodyMaxBytes, 100_000);
    assert.equal(config.refreshWindowDays, 90);
    assert.equal(config.quarantineAfterMs, 21_600_000);
    assert.equal(config.retainOrphans, false);
    assert.equal(config.deleteGuardPct, 20);
    assert.equal(config.forceReconcile, undefined);
    assert.equal(config.redisUrl, undefined);
  });
});

test("requires Redis and Twenty credentials only when sync is enabled", () => {
  withEnvironment({ EMAIL_SYNC_ENABLED: "true" }, () => {
    assert.throws(() => loadConfig(), /REDIS_URL is required when EMAIL_SYNC_ENABLED=true/);
  });
  withEnvironment({ EMAIL_SYNC_ENABLED: "true", REDIS_URL: "redis://example.invalid" }, () => {
    assert.throws(() => loadConfig(), /TWENTY_API_KEY is required/);
  });
});

test("keeps Redis usable while sync is paused, as post-restore recovery needs", () => {
  // The runbook runs `admin -- reset-cursor` with EMAIL_SYNC_ENABLED=false, so
  // a paused deploy must still expose REDIS_URL.
  withEnvironment({ EMAIL_SYNC_ENABLED: "false", REDIS_URL: "redis://example.invalid" }, () => {
    const config = loadConfig();
    assert.equal(config.emailSyncEnabled, false);
    assert.equal(config.redisUrl, "redis://example.invalid");
  });
});

test("validates a Twenty base URL even while sync is paused", () => {
  withEnvironment({ EMAIL_SYNC_ENABLED: "false", TWENTY_BASE_URL: "http://crm.example.invalid" }, () => {
    assert.throws(() => loadConfig(), /must use HTTPS/);
  });
});

test("loads the guarded synchronization configuration", () => {
  withEnvironment(enabled, () => {
    const config = loadConfig();
    assert.equal(config.emailSyncEnabled, true);
    assert.equal(config.redisUrl, "redis://example.invalid");
    assert.equal(config.twentyApiKey, "test-only-api-key");
    assert.equal(config.twentyBaseUrl, "https://crm.example.invalid");
  });
});

test("normalizes TWENTY_BASE_URL and refuses plaintext transport", () => {
  withEnvironment({ ...enabled, TWENTY_BASE_URL: "https://crm.example.invalid/api/?x=1#y" }, () => {
    assert.equal(loadConfig().twentyBaseUrl, "https://crm.example.invalid/api");
  });
  withEnvironment({ ...enabled, TWENTY_BASE_URL: "http://crm.example.invalid" }, () => {
    assert.throws(() => loadConfig(), /must use HTTPS/);
  });
  withEnvironment({ ...enabled, TWENTY_BASE_URL: "not-a-url" }, () => {
    assert.throws(() => loadConfig(), /must be a valid URL/);
  });
});

test("accepts only exact lowercase booleans", () => {
  withEnvironment({ EMAIL_SYNC_ENABLED: "TRUE" }, () => {
    assert.throws(() => loadConfig(), /EMAIL_SYNC_ENABLED must be true or false/);
  });
  withEnvironment({ RETAIN_ORPHANS: "yes" }, () => {
    assert.throws(() => loadConfig(), /RETAIN_ORPHANS must be true or false/);
  });
  withEnvironment({ RETAIN_ORPHANS: "true" }, () => {
    assert.equal(loadConfig().retainOrphans, true);
  });
});

test("bounds the page size to Twenty's 200-record response cap", () => {
  withEnvironment({ PAGE_SIZE: "201" }, () => {
    assert.throws(() => loadConfig(), /PAGE_SIZE must be an integer from 1 through 200/);
  });
  withEnvironment({ PAGE_SIZE: "0" }, () => {
    assert.throws(() => loadConfig(), /PAGE_SIZE must be a positive integer/);
  });
  withEnvironment({ PAGE_SIZE: "200" }, () => assert.equal(loadConfig().pageSize, 200));
});

test("keeps the request budget inside the shared workspace rate limit", () => {
  withEnvironment({ THROTTLE_RPM: "101" }, () => {
    assert.throws(() => loadConfig(), /THROTTLE_RPM must be an integer from 1 through 100/);
  });
  withEnvironment({ THROTTLE_RPM: "10" }, () => assert.equal(loadConfig().throttleRpm, 10));
});

test("refuses a delete guard that could never brake or never trip", () => {
  withEnvironment({ DELETE_GUARD_PCT: "0" }, () => {
    assert.throws(() => loadConfig(), /DELETE_GUARD_PCT must be a positive integer/);
  });
  withEnvironment({ DELETE_GUARD_PCT: "120" }, () => {
    assert.throws(() => loadConfig(), /DELETE_GUARD_PCT must be an integer from 1 through 100/);
  });
});

test("rejects numeric variables that are not positive integers", () => {
  withEnvironment({ POLL_INTERVAL_MS: "-1" }, () => {
    assert.throws(() => loadConfig(), /POLL_INTERVAL_MS must be a positive integer/);
  });
  withEnvironment({ QUARANTINE_AFTER_MS: "6h" }, () => {
    assert.throws(() => loadConfig(), /QUARANTINE_AFTER_MS must be a positive integer/);
  });
  withEnvironment({ BODY_MAX_BYTES: "1.5" }, () => {
    assert.throws(() => loadConfig(), /BODY_MAX_BYTES must be a positive integer/);
  });
});

test("treats FORCE_RECONCILE as an opaque single-use nonce, never a boolean", () => {
  withEnvironment({ FORCE_RECONCILE: "true" }, () => {
    assert.throws(() => loadConfig(), /FORCE_RECONCILE/);
  });
  withEnvironment({ FORCE_RECONCILE: "ab" }, () => {
    assert.throws(() => loadConfig(), /date nonce/);
  });
  withEnvironment({ FORCE_RECONCILE: "2026-08-18-account-removal" }, () => {
    assert.equal(loadConfig().forceReconcile, "2026-08-18-account-removal");
  });
});
