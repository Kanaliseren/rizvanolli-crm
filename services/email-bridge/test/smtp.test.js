import assert from "node:assert/strict";
import test from "node:test";
import nodemailer from "nodemailer";
import { createSmtpServer } from "../src/smtp.js";

const config = {
  emailFromAddress: "accounts@mail.vlair.ai",
  maxAttachments: 20,
  maxMessageBytes: 1024 * 1024,
  maxRecipients: 2,
  smtpPassword: `test-only-${"x".repeat(32)}`,
  smtpUsername: "twenty",
};

const listen = async (server) => {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.server.address().port;
};

const close = (server) => new Promise((resolve) => server.close(resolve));

test("authenticated SMTP returns success only after durable enqueue", async (context) => {
  const enqueued = [];
  const server = createSmtpServer({
    config,
    outbox: {
      async enqueue(value) {
        enqueued.push(value);
        return "QUEUED";
      },
    },
    writeLog() {},
  });
  const port = await listen(server);
  context.after(() => close(server));
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    auth: { user: config.smtpUsername, pass: config.smtpPassword },
    tls: { rejectUnauthorized: false },
  });
  const result = await transport.sendMail({
    from: "Rizvanolli CRM <accounts@mail.vlair.ai>",
    to: "recipient@example.com",
    subject: "Welcome",
    text: "Hello",
  });
  assert.match(result.response, /queued id=/);
  assert.equal(enqueued.length, 1);
});

test("rejects invalid SMTP authentication", async (context) => {
  const server = createSmtpServer({ config, outbox: {}, writeLog() {} });
  const port = await listen(server);
  context.after(() => close(server));
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    auth: { user: config.smtpUsername, pass: "wrong" },
    tls: { rejectUnauthorized: false },
  });
  await assert.rejects(transport.verify(), /535/);
});

test("rejects recipients beyond the configured limit", async (context) => {
  const enqueued = [];
  const server = createSmtpServer({
    config: { ...config, maxRecipients: 1 },
    outbox: { async enqueue(value) { enqueued.push(value); return "QUEUED"; } },
    writeLog() {},
  });
  const port = await listen(server);
  context.after(() => close(server));
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    auth: { user: config.smtpUsername, pass: config.smtpPassword },
    tls: { rejectUnauthorized: false },
  });
  await assert.rejects(
    transport.sendMail({
      from: "accounts@mail.vlair.ai",
      to: ["first@example.com", "second@example.com"],
      subject: "Recipient limit",
      text: "Body",
    }),
    /554|absent from the SMTP envelope/i,
  );
  assert.equal(enqueued.length, 0);
});

test("rejects messages beyond the configured size limit", async (context) => {
  const server = createSmtpServer({
    config: { ...config, maxMessageBytes: 256 },
    outbox: { async enqueue() { throw new Error("must not enqueue"); } },
    writeLog() {},
  });
  const port = await listen(server);
  context.after(() => close(server));
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    auth: { user: config.smtpUsername, pass: config.smtpPassword },
    tls: { rejectUnauthorized: false },
  });
  await assert.rejects(
    transport.sendMail({
      from: "accounts@mail.vlair.ai",
      to: "recipient@example.com",
      subject: "Oversized",
      text: "x".repeat(2_000),
    }),
    /552|too large/i,
  );
});
