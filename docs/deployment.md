# Guest Wi-Fi deployment

The portal serves a single agreement form and records guest acceptance by IP. DHCP or the network’s existing probe handling brings the guest to the form. The browser opens the selected search engine after the server confirms acceptance.

## HTTPS and proxies

Run Express behind an HTTPS reverse proxy for your portal hostname. Set `PORTAL_ORIGIN` to that HTTPS origin and advertise its `/.well-known/captive-portal` path through DHCP Option 114. The API and legacy probe redirects use this origin. The Express listener serves HTTP behind the proxy. [RFC 8908](https://www.rfc-editor.org/rfc/rfc8908.html#section-4)

Set `TRUSTED_PROXIES` to the actual IP addresses or CIDRs of the proxies that supply `X-Forwarded-For`. Have the edge proxy establish the forwarded chain from the connection. Express uses the socket address by default. [Express proxy guidance](https://expressjs.com/en/guide/behind-proxies/)

These `.env` settings select Google and use a proxy on the same host as Express.

```dotenv
PORTAL_ORIGIN=https://portal.example.org
TRUSTED_PROXIES=127.0.0.1
PORTAL_REDIRECT=google
```

## Agreement message

Copy `.env.example` to `.env` in the project directory. Set `PORTAL_MESSAGE` to replace the default agreement, including its policy links. The portal displays the custom message directly as plain text and preserves line breaks. The default agreement expands within the page and keeps both policy links visible beside the form.

```dotenv
PORTAL_MESSAGE="Welcome to guest Wi-Fi.
Please follow the venue's network policy."
```

Restart the running portal with `npm restart` after editing `.env`. Leave the value empty to use the default agreement. A `PORTAL_MESSAGE` already set in the process environment takes precedence.

## Header logo

Put your logo file in `imgs/` and set `PORTAL_LOGO` to its filename in `.env`. The portal serves the image locally. Use `PORTAL_LOGO_ALT` to give a logo that identifies your venue an accessible name.

```dotenv
PORTAL_LOGO="Venue Logo.png"
PORTAL_LOGO_ALT="Venue name"
```

Restart the portal to apply the settings. An empty `PORTAL_LOGO` uses the bundled GovWare logo.

## Service and log file

Run `npm start` to launch the portal under PM2. PM2 lists it as `captive-portal-<checkout-id>`. Use `npm restart` to apply settings changes and `npm stop` to stop the portal in the current checkout. The project installs PM2 with its other dependencies and requires Node.js 18 or newer.

Set `PORTAL_LOG_DIR` in `.env` to choose where PM2 writes `portal.log`. The default is `logs/portal.log` in the project directory. For a directory outside the project, use its absolute path. PM2 captures both process streams in this file, so it contains the same JSON event lines and plain-text diagnostics the portal emits in the foreground. [PM2 log management](https://pm2.keymetrics.io/docs/usage/log-management/)

```dotenv
PORTAL_LOG_DIR=/var/log/captive-portal
```

Each request handled by Express produces one JSON line with `event: "request"`, the UTC start time `ts`, `method`, `path`, `status`, elapsed milliseconds `ms`, the resolved `clientIP`, and `ua`. This includes captive portal probes, redirects, static files, and requests that end in an error. When response headers have been sent, redirect records include `location` and Captive Portal API records include the API’s `captive` value. A request that disconnects before the response finishes has `outcome: "aborted"` and `status: null`.

Acceptance events carry `event: "accept"`, `ip`, and `ts`. An accepted `POST /accept` produces both an access record and a separate acceptance event. Startup messages, application errors, and `accept_write_failed` records also go to `portal.log`.

## Acceptance records

Every successful `POST /accept` writes a JSON event to stdout with the server-resolved `ip`, UTC timestamp `ts`, and a `fingerprint` value when available. It also includes `event`, `path`, `ua`, and `xff_ip`. The `xff_ip` field is populated when Express resolves the address through trusted forwarding. Under PM2, the event is appended to `portal.log` across app restarts.

```json
{"ts":"2026-12-07T16:00:00.000Z","event":"accept","ip":"192.0.2.45","xff_ip":"","ua":"Example browser","path":"/accept","fingerprint":null}
```

Set the MongoDB connection URI in the same `.env` file to enable database logging. The example file includes the default database and collection names.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MONGO_URI` | Empty | Enables a MongoDB copy of the acceptance event. |
| `MONGO_DB` | `captive` | Database name. |
| `MONGO_COLLECTION` | `portal_requests` | Collection name. |

MongoDB inserts run asynchronously. If a connection is unavailable or an insert fails, stderr emits an `accept_write_failed` event with the same `ip` and `ts` as the stdout record. The guest can continue, and the original record in `portal.log` is available for recovery.

Query the latest acceptance events for an IP in `mongosh`.

```js
db.portal_requests.find({ event: "accept", ip: "192.0.2.45" }).sort({ ts: -1 }).limit(5)
```

The optional `fingerprint` can correlate acceptance events across addresses. The device status probe uses the request IP, and its in-memory acceptance state resets on process restart.

## Verify on the guest network

1. Join the guest Wi-Fi with a fresh client and open the captive window. If using DHCP Option 114, verify that the advertised API and its `user-portal-url` are both HTTPS and reachable from the guest network.
2. Check the agreement and click **Accept and Continue**. Confirm the browser requests the configured search engine and a status recheck from the same IP reports `captive: false`.
3. Confirm the acceptance event carries the client IP and timestamp in the data source automation will use.
