# Run the portal with PM2

Use PM2 as the default process manager and keep the portal’s existing stdout and stderr events as the logging interface. A single forked process preserves the current in-memory acceptance behavior. PM2 appends both streams to `portal.log` under `PORTAL_LOG_DIR`, with the existing event format intact. MongoDB remains an optional second destination for acceptance history.

Install PM2 as a project dependency so `npm ci` resolves the same process manager on deployment hosts. The default startup now requires Node.js 18 or newer. The direct `npm run start:node` command is available for foreground troubleshooting.
