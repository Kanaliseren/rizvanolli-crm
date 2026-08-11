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
  "PROBE_HASH_KEY",
  "AMI_STALE_AFTER_MS",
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

test("requires probe secrets only when connection is enabled", () => {
  withEnvironment({ AMI_CONNECT_ENABLED: "true" }, () => {
    assert.throws(() => loadConfig(), /AMI_USERNAME, AMI_SECRET, and PROBE_HASH_KEY/);
  });
});

test("rejects a short probe anonymization key", () => {
  withEnvironment({ PROBE_HASH_KEY: "too-short" }, () => {
    assert.throws(() => loadConfig(), /at least 32 bytes/);
  });
});
