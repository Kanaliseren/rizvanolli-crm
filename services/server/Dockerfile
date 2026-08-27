FROM twentycrm/twenty:v2.35.0@sha256:a8ab7d34ac102a3c75d4538f917b57ab3f3f853a2afcdf01b4e6fcb7dec2cd6f

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
COPY --chown=1000 patches/patch-rfc9207.cjs /tmp/patch-rfc9207.cjs
RUN node /tmp/patch-gmail-outbound.mjs \
    && node /tmp/patch-rfc9207.cjs \
    && rm /tmp/patch-gmail-outbound.mjs /tmp/patch-rfc9207.cjs
