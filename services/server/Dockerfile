FROM twentycrm/twenty:v2.38.1@sha256:6c95b4baf3fcd9746bb513514e058f6dee3da880594c348a9e61ae1619fbd6fd

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
COPY --chown=1000 patches/patch-rfc9207.cjs /tmp/patch-rfc9207.cjs
RUN node /tmp/patch-gmail-outbound.mjs \
    && node /tmp/patch-rfc9207.cjs \
    && rm /tmp/patch-gmail-outbound.mjs /tmp/patch-rfc9207.cjs
