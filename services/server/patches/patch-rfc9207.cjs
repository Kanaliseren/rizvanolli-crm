"use strict";

const fs = require("node:fs");

const targetPath =
  "/app/packages/twenty-server/dist/engine/core-modules/auth/services/auth.service.js";

const needle = `        if (authorizeAppInput.state) {
            redirectUriValidation.parsed.searchParams.set('state', authorizeAppInput.state);
        }
        return {`;

const replacement = `        if (authorizeAppInput.state) {
            redirectUriValidation.parsed.searchParams.set('state', authorizeAppInput.state);
        }
        redirectUriValidation.parsed.searchParams.set('iss', this.twentyConfigService.get('SERVER_URL'));
        return {`;

const patchAuthorizationResponse = (source) => {
  const matches = source.split(needle).length - 1;

  if (matches !== 1) {
    throw new Error(`Expected exactly one Twenty OAuth callback patch point, found ${matches}`);
  }

  return source.replace(needle, replacement);
};

if (require.main === module) {
  const source = fs.readFileSync(targetPath, "utf8");
  fs.writeFileSync(targetPath, patchAuthorizationResponse(source));
}

module.exports = { patchAuthorizationResponse };
