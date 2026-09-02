FROM twentycrm/twenty:v2.37.4@sha256:216aad464d45d41c09d7ad47ff39f328a05bce79a39ccf4e933187ab5671ccb5

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
RUN node /tmp/patch-gmail-outbound.mjs && rm /tmp/patch-gmail-outbound.mjs

CMD ["yarn", "worker:prod"]
