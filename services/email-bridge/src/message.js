import { createHash } from "node:crypto";
import { simpleParser } from "mailparser";

export class MessageValidationError extends Error {}

const normalizeAddress = (value) => value.trim().toLowerCase();

const safeAddressText = ({ address, name }) => {
  const cleanAddress = address?.trim();
  if (!cleanAddress || /[\r\n]/.test(cleanAddress)) {
    throw new MessageValidationError("Malformed email address");
  }
  const cleanName = name?.replace(/[\r\n]/g, " ").trim();
  return cleanName
    ? `"${cleanName.replace(/["\\]/g, "\\$&")}" <${cleanAddress}>`
    : cleanAddress;
};

const addressValues = (addressObject) => addressObject?.value ?? [];

const uniqueAddresses = (values) => {
  const seen = new Set();
  return values.filter((value) => {
    const key = normalizeAddress(value.address ?? "");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const parseMessage = async ({ raw, envelopeFrom, envelopeRecipients, config }) => {
  const parsed = await simpleParser(raw, {
    skipHtmlToText: true,
    skipTextToHtml: true,
  });
  const from = addressValues(parsed.from);
  if (
    from.length !== 1 ||
    normalizeAddress(from[0].address ?? "") !== config.emailFromAddress ||
    normalizeAddress(envelopeFrom) !== config.emailFromAddress
  ) {
    throw new MessageValidationError("Sender is not allowed");
  }
  if (parsed.headers.has("sender") || parsed.headers.has("return-path") || parsed.headers.has("resent-from")) {
    throw new MessageValidationError("Unsupported sender headers");
  }

  const envelope = uniqueAddresses(envelopeRecipients.map((address) => ({ address })));
  if (envelope.length === 0 || envelope.length > config.maxRecipients) {
    throw new MessageValidationError("Invalid recipient count");
  }
  const envelopeSet = new Set(envelope.map(({ address }) => normalizeAddress(address)));
  const to = uniqueAddresses(addressValues(parsed.to));
  const cc = uniqueAddresses(addressValues(parsed.cc));
  for (const recipient of [...to, ...cc]) {
    if (!envelopeSet.has(normalizeAddress(recipient.address ?? ""))) {
      throw new MessageValidationError("Header recipient is absent from the SMTP envelope");
    }
  }

  const visible = new Set([...to, ...cc].map(({ address }) => normalizeAddress(address ?? "")));
  const hidden = envelope.filter(({ address }) => !visible.has(normalizeAddress(address)));
  const effectiveTo = to.length > 0 ? to : hidden.splice(0, 1);
  if (effectiveTo.length === 0) {
    throw new MessageValidationError("A To recipient is required");
  }

  if (!parsed.subject?.trim() || (!parsed.text?.trim() && !parsed.html)) {
    throw new MessageValidationError("Subject and message body are required");
  }
  if (parsed.attachments.length > config.maxAttachments) {
    throw new MessageValidationError("Too many attachments");
  }

  const payload = {
    from: safeAddressText(from[0]),
    to: effectiveTo.map(safeAddressText),
    subject: parsed.subject,
  };
  if (cc.length > 0) payload.cc = cc.map(safeAddressText);
  if (hidden.length > 0) payload.bcc = hidden.map(safeAddressText);
  const replyTo = uniqueAddresses(addressValues(parsed.replyTo));
  if (replyTo.length > 0) payload.reply_to = replyTo.map(safeAddressText);
  if (parsed.text?.trim()) payload.text = parsed.text;
  if (typeof parsed.html === "string" && parsed.html.trim()) payload.html = parsed.html;
  if (parsed.attachments.length > 0) {
    payload.attachments = parsed.attachments.map((attachment, index) => ({
      content: attachment.content.toString("base64"),
      filename: attachment.filename?.replace(/[\r\n]/g, " ").slice(0, 255) || `attachment-${index + 1}`,
    }));
  }

  const id = createHash("sha256").update(raw).digest("hex");
  const envelopeHash = createHash("sha256")
    .update(envelope.map(({ address }) => normalizeAddress(address)).sort().join("\n"))
    .digest("hex");

  return {
    attachmentCount: parsed.attachments.length,
    envelopeHash,
    id,
    payloadJson: JSON.stringify(payload),
    recipientCount: envelope.length,
  };
};
