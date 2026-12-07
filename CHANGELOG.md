# Changelog

## Unreleased

- Restore DuckDuckGo as the default landing page and make Google selectable with `PORTAL_REDIRECT`.
- Make the agreement text configurable through `PORTAL_MESSAGE`.
- Load `.env` when starting the portal and include all portal settings in `.env.example`.
- Redirect after successful acceptance and provide an in-page retry when submission fails.
- Send the optional FingerprintJS visitor ID and allow the guest to continue when it is unavailable.
- Log each acceptance with its IP and timestamp, and report missed MongoDB writes.
- Add an HTTPS portal origin setting and explicit reverse-proxy trust for client IP resolution.
- Repair the npm start commands and update Express to include patched request parsing and proxy address dependencies.
- Upgrade Mongoose to 7.8.14 and `ip-address` to 10.7.7 to resolve the remaining npm audit findings.
