FROM twentycrm/twenty:v2.39.0@sha256:aaa79085ff93049e074a5725a1f7689298ac0a07aedac07830e2bb45665d6caf

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
COPY --chown=1000 patches/patch-rfc9207.cjs /tmp/patch-rfc9207.cjs
RUN node /tmp/patch-gmail-outbound.mjs \
    && node /tmp/patch-rfc9207.cjs \
    && rm /tmp/patch-gmail-outbound.mjs /tmp/patch-rfc9207.cjs
