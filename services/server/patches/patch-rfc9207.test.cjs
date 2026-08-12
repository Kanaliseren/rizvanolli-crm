"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { patchAuthorizationResponse } = require("./patch-rfc9207.cjs");

const callbackSource = `        if (authorizeAppInput.state) {
            redirectUriValidation.parsed.searchParams.set('state', authorizeAppInput.state);
        }
        return {`;

test("adds the RFC 9207 issuer to an OAuth authorization response", () => {
  const result = patchAuthorizationResponse(callbackSource);

  assert.match(
    result,
    /searchParams\.set\('iss', this\.twentyConfigService\.get\('SERVER_URL'\)\)/,
  );
});

test("fails closed when the pinned Twenty patch point changes", () => {
  assert.throws(
    () => patchAuthorizationResponse("changed upstream source"),
    /Expected exactly one Twenty OAuth callback patch point, found 0/,
  );
});
