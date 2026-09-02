FROM twentycrm/twenty:v2.37.4@sha256:216aad464d45d41c09d7ad47ff39f328a05bce79a39ccf4e933187ab5671ccb5

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
COPY --chown=1000 patches/patch-rfc9207.cjs /tmp/patch-rfc9207.cjs
RUN node /tmp/patch-gmail-outbound.mjs \
    && node /tmp/patch-rfc9207.cjs \
    && rm /tmp/patch-gmail-outbound.mjs /tmp/patch-rfc9207.cjs
