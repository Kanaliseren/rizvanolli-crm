FROM twentycrm/twenty:v2.31.1@sha256:49555f596be6ef5b03e96692c9692b170645bc601097a499307cd79ae2406d30

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
COPY --chown=1000 patches/patch-rfc9207.cjs /tmp/patch-rfc9207.cjs
RUN node /tmp/patch-gmail-outbound.mjs \
    && node /tmp/patch-rfc9207.cjs \
    && rm /tmp/patch-gmail-outbound.mjs /tmp/patch-rfc9207.cjs
