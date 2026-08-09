import { timingSafeEqual } from "node:crypto";
import { SMTPServer } from "smtp-server";
import { MessageValidationError, parseMessage } from "./message.js";
import { logEvent } from "./logger.js";

const equalSecret = (actual, expected) => {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
};

const smtpError = (message, responseCode) => Object.assign(new Error(message), { responseCode });

export const createSmtpServer = ({ config, outbox, writeLog }) =>
  new SMTPServer({
    allowInsecureAuth: true,
    authMethods: ["PLAIN", "LOGIN"],
    banner: "Rizvanolli private email bridge",
    disabledCommands: ["STARTTLS"],
    hidePIPELINING: false,
    maxClients: 20,
    size: config.maxMessageBytes,
    socketTimeout: 60_000,
    onAuth(auth, _session, callback) {
      if (equalSecret(auth.username, config.smtpUsername) && equalSecret(auth.password, config.smtpPassword)) {
        callback(null, { user: config.smtpUsername });
        return;
      }
      callback(smtpError("Authentication failed", 535));
    },
    onMailFrom(address, _session, callback) {
      if (address.address.toLowerCase() !== config.emailFromAddress) {
        callback(smtpError("Sender is not allowed", 553));
        return;
      }
      callback();
    },
    onRcptTo(_address, session, callback) {
      if (session.envelope.rcptTo.length >= config.maxRecipients) {
        callback(smtpError("Too many recipients", 452));
        return;
      }
      callback();
    },
    async onData(stream, session, callback) {
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > config.maxMessageBytes) throw smtpError("Message is too large", 552);
          chunks.push(chunk);
        }
        const message = await parseMessage({
          config,
          envelopeFrom: session.envelope.mailFrom.address,
          envelopeRecipients: session.envelope.rcptTo.map(({ address }) => address),
          raw: Buffer.concat(chunks),
        });
        const result = await outbox.enqueue(message);
        logEvent(
          {
            attachments: message.attachmentCount,
            event: "smtp_accepted",
            jobId: message.id,
            recipients: message.recipientCount,
            status: result.toLowerCase(),
          },
          writeLog,
        );
        callback(null, `queued id=${message.id}`);
      } catch (error) {
        if (error instanceof MessageValidationError) {
          callback(smtpError(error.message, 554));
          return;
        }
        callback(error.responseCode ? error : smtpError("Temporary queue failure", 451));
      }
    },
  });
