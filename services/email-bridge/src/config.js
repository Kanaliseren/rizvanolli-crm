const required = (environment, name) => {
  const value = environment[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

const positiveInteger = (environment, name, fallback) => {
  const value = Number(environment[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
};

export const loadConfig = (environment = process.env) => {
  const fromAddress = required(environment, "EMAIL_FROM_ADDRESS").toLowerCase();
  const smtpPassword = required(environment, "SMTP_PASSWORD");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress)) {
    throw new Error("EMAIL_FROM_ADDRESS must be a valid email address");
  }
  if (Buffer.byteLength(smtpPassword) < 32) {
    throw new Error("SMTP_PASSWORD must contain at least 32 bytes");
  }

  return Object.freeze({
    emailFromAddress: fromAddress,
    httpPort: positiveInteger(environment, "PORT", 8080),
    maxAttachments: positiveInteger(environment, "MAX_ATTACHMENTS", 20),
    maxMessageBytes: positiveInteger(environment, "MAX_MESSAGE_BYTES", 25 * 1024 * 1024),
    maxRecipients: positiveInteger(environment, "MAX_RECIPIENTS", 50),
    redisUrl: required(environment, "REDIS_URL"),
    resendApiKey: required(environment, "RESEND_API_KEY"),
    smtpPassword,
    smtpPort: positiveInteger(environment, "SMTP_PORT", 2525),
    smtpUsername: required(environment, "SMTP_USERNAME"),
  });
};
