import { readFile, writeFile } from "node:fs/promises";

const servicePath =
  process.env.TWENTY_GMAIL_SERVICE_PATH ??
  "/app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-message-outbound.service.js";

const replacements = [
  [
    'const _tomailcomposeroptionsutil = require("../../../utils/to-mail-composer-options.util");',
    'const _tomailcomposeroptionsutil = require("../../../utils/to-mail-composer-options.util");\nconst _gmailsignature = require("./gmail-signature.cjs");',
  ],
  [
    "        const { data: peopleData } = await peopleClient.people.get({",
    "        const { data: sendAsData } = await gmailClient.users.settings.sendAs.get({\n            userId: 'me',\n            sendAsEmail: fromEmail\n        });\n        const gmailSendAs = (0, _gmailsignature.applyGmailSendAs)(sendMessageInput, sendAsData);\n        const { data: peopleData } = await peopleClient.people.get({",
  ],
  [
    "        const fromName = peopleData?.names?.[0]?.displayName;",
    "        const fromName = gmailSendAs.displayName ?? peopleData?.names?.[0]?.displayName;",
  ],
  [
    "(0, _tomailcomposeroptionsutil.toMailComposerOptions)(from, sendMessageInput)",
    "(0, _tomailcomposeroptionsutil.toMailComposerOptions)(from, gmailSendAs.message)",
  ],
];

let source = await readFile(servicePath, "utf8");

for (const [original, replacement] of replacements) {
  if (!source.includes(original)) {
    throw new Error(`Pinned Twenty Gmail patch target changed: ${original}`);
  }
  source = source.replace(original, replacement);
}

await writeFile(servicePath, source);
