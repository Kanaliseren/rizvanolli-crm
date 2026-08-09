import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";

const validEnvironment = {
  EMAIL_FROM_ADDRESS: "accounts@mail.vlair.ai",
  REDIS_URL: "redis://example.invalid",
  RESEND_API_KEY: "test-only-resend-token-not-a-credential",
  SMTP_PASSWORD: `test-only-${"x".repeat(32)}`,
  SMTP_USERNAME: "twenty",
};

test("configuration fails closed when a secret is absent", () => {
  assert.throws(() => loadConfig({ ...validEnvironment, RESEND_API_KEY: "" }), /RESEND_API_KEY/);
});

test("configuration rejects an SMTP password shorter than 32 bytes", () => {
  assert.throws(
    () => loadConfig({ ...validEnvironment, SMTP_PASSWORD: "test-only-short-value" }),
    /at least 32 bytes/,
  );
});

test("configuration applies bounded production defaults", () => {
  const config = loadConfig(validEnvironment);
  assert.equal(config.httpPort, 8080);
  assert.equal(config.smtpPort, 2525);
  assert.equal(config.maxRecipients, 50);
  assert.equal(config.maxMessageBytes, 25 * 1024 * 1024);
});
