import assert from "node:assert/strict";
import test from "node:test";
import { MessageValidationError, parseMessage } from "../src/message.js";

const config = {
  emailFromAddress: "accounts@mail.vlair.ai",
  maxAttachments: 20,
  maxRecipients: 50,
};

const message = ({ from = "Rizvanolli CRM <accounts@mail.vlair.ai>", to = "Visible <visible@example.com>" } = {}) =>
  Buffer.from(
    [
      `From: ${from}`,
      `To: ${to}`,
      "Cc: Copy <copy@example.com>",
      "Reply-To: Help <help@mail.vlair.ai>",
      "Subject: Welcome",
      "Message-ID: <one@mail.vlair.ai>",
      "MIME-Version: 1.0",
      "Content-Type: multipart/alternative; boundary=part",
      "",
      "--part",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hello",
      "--part",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>Hello</p>",
      "--part--",
      "",
    ].join("\r\n"),
  );

test("maps MIME fields and derives a stable identifier", async () => {
  const input = {
    config,
    envelopeFrom: "accounts@mail.vlair.ai",
    envelopeRecipients: ["visible@example.com", "copy@example.com", "hidden@example.com"],
    raw: message(),
  };
  const first = await parseMessage(input);
  const second = await parseMessage(input);
  const payload = JSON.parse(first.payloadJson);

  assert.equal(first.id, second.id);
  assert.equal(first.recipientCount, 3);
  assert.deepEqual(payload.to, ['"Visible" <visible@example.com>']);
  assert.deepEqual(payload.cc, ['"Copy" <copy@example.com>']);
  assert.deepEqual(payload.bcc, ["hidden@example.com"]);
  assert.deepEqual(payload.reply_to, ['"Help" <help@mail.vlair.ai>']);
  assert.equal(payload.text.trim(), "Hello");
  assert.match(payload.html, /<p>Hello<\/p>/);
});

test("rejects sender spoofing and header-envelope conflicts", async () => {
  await assert.rejects(
    parseMessage({
      config,
      envelopeFrom: "accounts@mail.vlair.ai",
      envelopeRecipients: ["visible@example.com", "copy@example.com"],
      raw: message({ from: "attacker@example.com" }),
    }),
    MessageValidationError,
  );
  await assert.rejects(
    parseMessage({
      config,
      envelopeFrom: "accounts@mail.vlair.ai",
      envelopeRecipients: ["copy@example.com"],
      raw: message(),
    }),
    /absent from the SMTP envelope/,
  );
});

for (const { to, recipient, expectedTo } of [
  {
    to: "Victim (x(y) <attacker@example.net>) <visible@example.com>",
    recipient: "visible@example.com",
    expectedTo: '"Victim" <visible@example.com>',
  },
  {
    to: "G: (a; <attacker@example.net>) <visible@example.com>;",
    recipient: "visible@example.com",
    expectedTo: "visible@example.com",
  },
  {
    to: '<"a@attacker.example>"@example.com>',
    recipient: '"a@attacker.example>"@example.com',
    expectedTo: '"a@attacker.example>"@example.com',
  },
]) {
  test(`preserves the recipient in ${to}`, async () => {
    const result = await parseMessage({
      config,
      envelopeFrom: "accounts@mail.vlair.ai",
      envelopeRecipients: [recipient, "copy@example.com"],
      raw: message({ to }),
    });
    assert.deepEqual(JSON.parse(result.payloadJson).to, [expectedTo]);
  });
}

test("maps attachments without forwarding arbitrary headers", async () => {
  const raw = Buffer.from(
    [
      "From: accounts@mail.vlair.ai",
      "To: visible@example.com",
      "Subject: Attachment",
      "X-Resend-Test: must-not-pass",
      "MIME-Version: 1.0",
      "Content-Type: multipart/mixed; boundary=mixed",
      "",
      "--mixed",
      "Content-Type: text/plain",
      "",
      "Body",
      "--mixed",
      "Content-Type: text/plain; name=file.txt",
      "Content-Disposition: attachment; filename=file.txt",
      "Content-Transfer-Encoding: base64",
      "",
      "aGVsbG8=",
      "--mixed--",
      "",
    ].join("\r\n"),
  );
  const result = await parseMessage({
    config,
    envelopeFrom: "accounts@mail.vlair.ai",
    envelopeRecipients: ["visible@example.com"],
    raw,
  });
  const payload = JSON.parse(result.payloadJson);
  assert.deepEqual(payload.attachments, [{ content: "aGVsbG8=", filename: "file.txt" }]);
  assert.equal(payload.headers, undefined);
});
