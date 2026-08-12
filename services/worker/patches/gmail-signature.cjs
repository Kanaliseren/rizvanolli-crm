"use strict";

const decodeHtmlEntities = (value) =>
  value.replace(/&(#(?:x[0-9a-f]+|[0-9]+)|amp|apos|gt|lt|nbsp|quot);/gi, (entity, name) => {
    const normalized = name.toLowerCase();
    if (normalized.startsWith("#x")) return String.fromCodePoint(Number.parseInt(normalized.slice(2), 16));
    if (normalized.startsWith("#")) return String.fromCodePoint(Number.parseInt(normalized.slice(1), 10));
    return { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' }[normalized];
  });

const signatureAsText = (signature) =>
  decodeHtmlEntities(
    signature
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/(?:div|p|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const withGmailSignature = (message, signature) => {
  if (typeof signature !== "string" || signature.trim() === "") return message;

  const textSignature = signatureAsText(signature);

  return {
    ...message,
    body: textSignature ? `${message.body.trimEnd()}\n\n${textSignature}` : message.body,
    html: `${message.html}<br><br><div data-twenty-gmail-signature="true">${signature}</div>`,
  };
};

const applyGmailSendAs = (message, sendAs) => ({
  displayName:
    typeof sendAs.displayName === "string" && sendAs.displayName.trim() !== ""
      ? sendAs.displayName.trim()
      : undefined,
  message: withGmailSignature(message, sendAs.signature),
});

module.exports = { applyGmailSendAs, signatureAsText, withGmailSignature };
