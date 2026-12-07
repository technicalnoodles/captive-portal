# Captive Portal (DHCP Option 114 + RFC 8910 & 8908)

A sign-in-free guest Wi-Fi agreement page. Once the server records acceptance, the browser opens DuckDuckGo or Google. The server also reports captive status to clients using the Captive Portal API or supported connectivity probes.

## Files
- `index.html` — Agreement page with expandable terms, visible policy links, and a single acceptance checkbox.
- `index.js` — Node.js/Express HTTP server:
  - Serves Captive Portal API at `/.well-known/captive-portal`.
  - Serves UI at `/portal`.
  - Records acceptance at `POST /accept`.

## Quick Start
1. Requirements: Node.js 18+
2. Install dependencies:
   ```bash
   npm ci
   ```
3. Start the server under PM2:
   ```bash
   npm start
   ```
4. Portal UI:
   ```
   http://<server>:8000/portal
   ```
5. Local Captive Portal API:
   ```
   http://<server>:8000/.well-known/captive-portal
   ```

Use a hostname or IP reachable by clients in place of `<server>`. For guest Wi-Fi deployment, see the [HTTPS and proxy setup](docs/deployment.md).

## Configuration

`npm start` runs the portal under PM2 and loads `.env` from the project directory. Copy `.env.example` to `.env` to configure all portal settings in one file. Variables already set in the process environment take precedence.

| Setting | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8000` | Express listener port. |
| `PORTAL_REDIRECT` | `duckduckgo` | Landing page after acceptance. Set `PORTAL_REDIRECT=google` for Google. |
| `PORTAL_MESSAGE` | Default agreement and policy links | Plain text for the agreement section, with support for line breaks. |
| `PORTAL_LOGO` | Bundled GovWare logo | Image filename in `imgs/` for the top logo. |
| `PORTAL_LOGO_ALT` | Empty | Optional accessible description of the custom logo. |
| `PORTAL_ORIGIN` | Local HTTP URL derived from the request | Public HTTPS origin, such as `https://portal.example.org`. Set this for DHCP Option 114 and for probes forwarded to the portal. |
| `TRUSTED_PROXIES` | Empty | Comma-separated IP addresses or CIDR ranges for the proxies that provide client addresses. With the default, Express uses the socket address. |
| `PORTAL_LOG_DIR` | `logs` | Directory for PM2’s combined `portal.log`. Relative paths start at the project root. |
| `MONGO_URI` | Empty | MongoDB connection URI. Set it to enable MongoDB acceptance logging. |
| `MONGO_DB` | `captive` | MongoDB database name. |
| `MONGO_COLLECTION` | `portal_requests` | MongoDB collection name. |

## Service and logs

PM2 writes the portal’s stdout and stderr to `logs/portal.log` by default. The file records every request handled by Express, including portal probes, redirects, and static file requests, with the client IP and UTC timestamp. Use `npm restart` after a configuration change and `npm stop` to stop the portal. `npm run start:node` runs it in the foreground and writes to the terminal. [Log format and placement](docs/deployment.md#service-and-log-file)

## How It Works
- API returns JSON like:
  ```json
  {
    "captive": true,
    "user-portal-url": "http://<server>:8000/portal"
  }
  ```
- The page sends `POST /accept` with an optional `visitorId`. Express records the acceptance and returns `204` with the `Portal-Redirect` header. The page follows that URL after success and offers a retry after a failed submission.
- Captive status is tracked in memory by client IP. Retained acceptance events can be queried by IP and correlated with the optional fingerprint. See [acceptance records](docs/deployment.md#acceptance-records).

## Configure DHCP Option 114
Set DHCP Option 114 to the public HTTPS Captive Portal API URI.

```
https://portal.example.org/.well-known/captive-portal
```

- dnsmasq (`dnsmasq.conf`):
  ```
  dhcp-option=option:captive-portal,https://portal.example.org/.well-known/captive-portal
  ```

- ISC dhcpd (`dhcpd.conf`):
  ```
  option captive-portal code 114 = text;
  option captive-portal "https://portal.example.org/.well-known/captive-portal";
  ```

- Kea DHCP (JSON):
  ```json
  {
    "Dhcp4": {
      "option-data": [
        {
          "name": "captive-portal",
          "code": 114,
          "space": "dhcp4",
          "data": "https://portal.example.org/.well-known/captive-portal"
        }
      ]
    }
  }
  ```

- Windows Server DHCP (PowerShell):
  ```powershell
  Add-DhcpServerv4OptionDefinition -Name "Captive Portal" -OptionId 114 -Type String -Description "RFC8910 Captive Portal API URI"
  Set-DhcpServerv4OptionValue -OptionId 114 -Value "https://portal.example.org/.well-known/captive-portal"
  ```

## Testing

Run `npm test` on Node.js 20 or newer. The suite opens loopback HTTP servers and uses a MongoDB stub for logging success and failure.

- Check API before acceptance:
  ```bash
  curl -H "Host: <server>:8000" http://<server>:8000/.well-known/captive-portal
  ```
  Should show `"captive": true`.

- Open the portal UI, check the box, click Accept:
  ```
  http://<server>:8000/portal
  ```

- Re-check API after acceptance:
  ```bash
  curl -H "Host: <server>:8000" http://<server>:8000/.well-known/captive-portal
  ```
  Should show `"captive": false` for your client IP.

## Production Considerations
- Configure the public HTTPS origin and trusted proxies for your network.
- Retain `portal.log` or enable MongoDB for acceptance history used by automation.
- Verify that a guest device can reach the terms page and the selected search engine from the guest Wi-Fi.

## Troubleshooting
- If clients still appear captive:
  - Verify DHCP Option 114 value is the API URI.
  - Confirm client can reach `/.well-known/captive-portal`.
  - Ensure clients and server see distinct client IPs (NAT may cause sharing).
- If the server restarts, acceptance state is lost (in-memory). Consider persistence.

### Apple (iOS/macOS) Detection Issues
Apple devices require **specific responses** to properly detect captive portals:

**Apple's Captive Portal Detection:**
1. **Domain**: Apple devices probe `captive.apple.com` and other Apple domains
2. **Endpoint**: `/hotspot-detect.html`
3. **Expected Response**:
   - **Not Captive** (after acceptance): HTTP 200 with exact HTML: `<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>`
   - **Captive** (before acceptance): HTTP 302 redirect to portal

**This server now correctly handles Apple detection** with a dedicated `/hotspot-detect.html` endpoint.

**Testing Apple Detection:**
```bash
# Test Apple captive portal endpoint (before acceptance)
curl -v http://your-portal-ip:8000/hotspot-detect.html
# Should return: 302 redirect to /portal

# After acceptance, should return:
# HTTP 200 with: <HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>
```

**Critical Requirements:**
- **DNS Interception**: Must redirect `captive.apple.com` to your portal server
- **HTTP Port 80**: Apple probes on port 80, so either run on port 80 or use port forwarding/NAT
- **No HTTPS Required**: Apple uses HTTP (not HTTPS) for initial detection

### Linux-Specific Issues
Linux systems (NetworkManager, systemd-networkd) may not detect your captive portal without proper network configuration:

**Requirements for Linux Detection:**
1. **DNS Interception**: Your network must intercept DNS queries and redirect them to your captive portal server. Without this, Linux will successfully resolve external domains (e.g., `connectivity-check.ubuntu.com`) and never hit your portal.

2. **HTTP Interception**: Your network firewall/router must intercept all HTTP traffic on port 80 and redirect it to your captive portal server.

3. **Connectivity Check Endpoints**: This server now includes handlers for Linux connectivity check paths:
   - `/connectivity-check`
   - `/connectivity-check.html`
   - `/check_network_status.txt`
   - `/static/hotspot.txt`

**Testing Linux Detection:**
```bash
# Test connectivity check endpoint
curl -v http://your-portal-ip:8000/connectivity-check

# Should return 302 redirect to portal (before acceptance)
# Should return 204 No Content (after acceptance)
```

**Common Linux NetworkManager URLs:**
- Ubuntu/Debian: `http://connectivity-check.ubuntu.com`
- Fedora/RHEL: `http://fedoraproject.org/static/hotspot.txt`
- Arch Linux: `http://www.archlinux.org/check_network_status.txt`

**Network Configuration Required:**
Without DNS/HTTP interception at the network level, Linux and Apple clients will bypass your captive portal entirely. This requires configuration on your DHCP server, router, or firewall (e.g., dnsmasq, iptables, etc.).
