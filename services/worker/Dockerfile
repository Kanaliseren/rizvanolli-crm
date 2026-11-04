FROM twentycrm/twenty:v2.55.0@sha256:5afac62daadedf25525fda6cb1c8df865272a14c87a658bf3df8f03fe30f9946

COPY --chown=1000 patches/gmail-signature.cjs /app/packages/twenty-server/dist/modules/messaging/message-outbound-manager/drivers/gmail/services/gmail-signature.cjs
COPY --chown=1000 patches/patch-gmail-outbound.mjs /tmp/patch-gmail-outbound.mjs
RUN node /tmp/patch-gmail-outbound.mjs && rm /tmp/patch-gmail-outbound.mjs

CMD ["node", "dist/queue-worker/queue-worker"]
