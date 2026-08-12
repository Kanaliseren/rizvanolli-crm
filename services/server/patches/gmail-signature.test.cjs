"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { applyGmailSendAs, signatureAsText, withGmailSignature } = require("./gmail-signature.cjs");

test("applies the Gmail send-as display name and signature together", () => {
  const message = { body: "Hello", html: "<p>Hello</p>" };
  const result = applyGmailSendAs(message, {
    displayName: "Nand Rizvanolli | Vlair",
    signature: "<div>Vlair signature</div>",
  });

  assert.equal(result.displayName, "Nand Rizvanolli | Vlair");
  assert.equal(result.message.body, "Hello\n\nVlair signature");
  assert.match(result.message.html, /Vlair signature/);
});

test("falls back when Gmail has no configured display name", () => {
  const message = { body: "Hello", html: "<p>Hello</p>" };
  const result = applyGmailSendAs(message, { displayName: "  ", signature: "" });

  assert.equal(result.displayName, undefined);
  assert.equal(result.message, message);
});

test("appends the Gmail HTML signature to both message alternatives", () => {
  const message = { body: "Hello", html: "<p>Hello</p>", subject: "Hi", to: "test@example.com" };
  const signature = '<div>Regards,<br><b>Nand</b> &amp; Vlair</div><img src="logo.png">';
  const result = withGmailSignature(message, signature);

  assert.equal(result.body, "Hello\n\nRegards,\nNand & Vlair");
  assert.equal(
    result.html,
    '<p>Hello</p><br><br><div data-twenty-gmail-signature="true">' + signature + "</div>",
  );
  assert.equal(result.subject, message.subject);
  assert.equal(message.body, "Hello");
});

test("leaves the message unchanged when Gmail has no signature", () => {
  const message = { body: "Hello", html: "<p>Hello</p>" };

  assert.equal(withGmailSignature(message, ""), message);
  assert.equal(withGmailSignature(message), message);
});

test("converts common and numeric HTML entities for the text alternative", () => {
  assert.equal(signatureAsText("<div>A&nbsp;&#38;&#x20;B</div>"), "A & B");
});
