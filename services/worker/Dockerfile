FROM twentycrm/twenty:v2.49.0@sha256:80e1b33b0b4b9dc292e776c64c320be2ae9467677ce639ba9bde1cffca68a3b0

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
RUN node /tmp/patch-gmail-outbound.mjs && rm /tmp/patch-gmail-outbound.mjs

CMD ["node", "dist/queue-worker/queue-worker"]
