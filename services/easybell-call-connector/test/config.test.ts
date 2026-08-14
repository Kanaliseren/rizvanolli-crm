import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";

const managed = [
  "PORT",
  "AMI_CONNECT_ENABLED",
  "AMI_TLS",
  "AMI_ALLOW_PLAINTEXT",
  "AMI_HOST",
  "AMI_PORT",
  "AMI_USERNAME",
  "AMI_SECRET",
  "AMI_STALE_AFTER_MS",
  "CALL_SYNC_ENABLED",
  "CALL_QUIET_PERIOD_MS",
  "EASYBELL_ACCOUNT_NAMESPACE",
  "AMI_SOURCE_NUMBER_FIELDS",
  "AMI_DESTINATION_NUMBER_FIELDS",
  "AMI_INTERNAL_NUMBER_MAP_JSON",
  "PHONE_DEFAULT_COUNTRY",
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

test("defaults to a disabled TLS-only probe", () => {
  withEnvironment({}, () => {
    const config = loadConfig();
    assert.equal(config.amiEnabled, false);
    assert.equal(config.amiTls, true);
    assert.equal(config.amiHost, "jarvis.easybell.de");
    assert.equal(config.amiPort, 5039);
  });
});

test("refuses plaintext AMI", () => {
  withEnvironment({ AMI_TLS: "false" }, () => {
    assert.throws(() => loadConfig(), /AMI_ALLOW_PLAINTEXT=I_UNDERSTAND/);
  });
});

test("allows plaintext only with the explicit acknowledgement", () => {
  withEnvironment(
    { AMI_TLS: "false", AMI_ALLOW_PLAINTEXT: "I_UNDERSTAND" },
    () => assert.equal(loadConfig().amiTls, false),
  );
});

test("requires AMI credentials only when connection is enabled", () => {
  withEnvironment({ AMI_CONNECT_ENABLED: "true" }, () => {
    assert.throws(() => loadConfig(), /AMI_USERNAME and AMI_SECRET/);
  });
});

test("requires an explicit provider field and internal-number mapping for call sync", () => {
  withEnvironment({
    AMI_CONNECT_ENABLED: "true",
    AMI_USERNAME: "test-user",
    AMI_SECRET: "test-secret",
    CALL_SYNC_ENABLED: "true",
  }, () => {
    assert.throws(() => loadConfig(), /EASYBELL_ACCOUNT_NAMESPACE/);
  });
});

test("loads the guarded call synchronization configuration", () => {
  withEnvironment({
    AMI_CONNECT_ENABLED: "true",
    AMI_USERNAME: "test-user",
    AMI_SECRET: "test-secret",
    CALL_SYNC_ENABLED: "true",
    EASYBELL_ACCOUNT_NAMESPACE: "test-account",
    AMI_SOURCE_NUMBER_FIELDS: "CallerIDNum",
    AMI_DESTINATION_NUMBER_FIELDS: "DestCallerIDNum,DialString",
    AMI_INTERNAL_NUMBER_MAP_JSON: '{"101":"101"}',
    REDIS_URL: "redis://example.invalid",
    TWENTY_API_KEY: "test-only-api-key",
    TWENTY_BASE_URL: "https://crm.example.invalid",
  }, () => {
    const config = loadConfig();
    assert.equal(config.callSyncEnabled, true);
    assert.deepEqual(config.sourceNumberFields, ["CallerIDNum"]);
    assert.deepEqual(config.destinationNumberFields, ["DestCallerIDNum", "DialString"]);
    assert.deepEqual(config.internalNumberMap, { "101": "101" });
    assert.equal(config.defaultCountry, "NL");
  });
});
