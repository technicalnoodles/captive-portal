#!/usr/bin/env node

if (require.main === module) {
  const { error } = require('dotenv').config({ quiet: true, override: false });
  if (error && error.code !== 'ENOENT') throw error;
}

const express = require('express');
const { readFileSync, statSync } = require('fs');
const { performance } = require('node:perf_hooks');
const path = require('path');
const os = require('os');
const mongoose = require('mongoose');

// In-memory acceptance state with IP and fingerprint
const ACCEPTED = new Map(); // Map<clientIP, { fingerprint, timestamp }>

const PORTAL_FILE = path.join(__dirname, 'index.html');
const IMAGE_DIR = path.join(__dirname, 'imgs');
const PORTAL_PATH = '/portal'; // human-facing portal UI path
const API_PATH = '/.well-known/captive-portal';
const ACCEPT_PATH = '/accept';
const PORT = Number.parseInt(process.env.PORT || '8000', 10);
const LANDING_URLS = new Map([
  ['duckduckgo', 'https://duckduckgo.com/'],
  ['google', 'https://www.google.com/']
]);
const landingProvider = process.env.PORTAL_REDIRECT?.trim().toLowerCase() || 'duckduckgo';
const landingUrl = LANDING_URLS.get(landingProvider);
if (!landingUrl) throw new Error('PORTAL_REDIRECT must be duckduckgo or google');

const portalOrigin = parsePortalOrigin(process.env.PORTAL_ORIGIN);
const portalMessage = process.env.PORTAL_MESSAGE?.trim();
const portalLogo = process.env.PORTAL_LOGO?.trim();
const portalLogoAlt = process.env.PORTAL_LOGO_ALT?.trim() || '';
const customPortalPage = portalMessage || portalLogo
  ? renderPortalPage(portalMessage, portalLogo, portalLogoAlt)
  : null;
const trustedProxies = (process.env.TRUSTED_PROXIES || '').split(',').map((proxy) => proxy.trim()).filter(Boolean);
const MONGO_URI = process.env.MONGO_URI || '';
const MONGO_DB = process.env.MONGO_DB;
const MONGO_COLLECTION = process.env.MONGO_COLLECTION || 'portal_requests';

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function renderPortalPage(message, logo, logoAlt) {
  let html = readFileSync(PORTAL_FILE, 'utf8');
  if (message) {
    html = html.replace(
      /<!-- PORTAL_MESSAGE_START -->[\s\S]*?<!-- PORTAL_MESSAGE_END -->/,
      () => `<p class="portal-message">${escapeHtml(message)}</p>`
    );
  }
  if (!logo) return html;

  const imageExtension = /\.(?:avif|gif|jpe?g|png|svg|webp)$/i;
  if (logo.startsWith('.') || /[\\/:]/.test(logo) || !imageExtension.test(logo) ||
      !statSync(path.join(IMAGE_DIR, logo), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('PORTAL_LOGO must name an existing image file in imgs/');
  }

  const src = `/imgs/${encodeURIComponent(logo)}`;
  return html.replace(/<title>[^<]*<\/title>/, '<title>Guest Wi-Fi</title>').replace(
    /<!-- PORTAL_LOGO_START -->[\s\S]*?<!-- PORTAL_LOGO_END -->/,
    () => `<img src="${src}" alt="${escapeHtml(logoAlt)}" class="masthead-logo" />`
  );
}

function parsePortalOrigin(value) {
  if (!value) return '';

  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.href === `${url.origin}/`) return url.origin;
  } catch {
    // Report the same configuration error for malformed URLs.
  }
  throw new Error('PORTAL_ORIGIN must be an HTTPS origin such as https://portal.example.org');
}

function portalUrlFromHost(hostHeader) {
  if (portalOrigin) return `${portalOrigin}${PORTAL_PATH}`;

  const host = hostHeader || `${getLocalIP()}:${PORT}`;
  return `http://${host}${PORTAL_PATH}`;
}

/**
 * Get local IP address
 */
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

/**
 * Add no-store cache header
 */
function noStore(res) {
  res.set('Cache-Control', 'no-store');
  return res;
}

const app = express();

if (trustedProxies.length) app.set('trust proxy', trustedProxies);

app.use((req, res, next) => {
  const started = performance.now();
  const request = {
    event: 'request',
    ts: new Date(),
    method: req.method,
    path: req.originalUrl,
    clientIP: req.ip,
    ua: req.headers['user-agent'] || ''
  };
  let logged = false;

  function writeRequestLog(aborted) {
    if (logged) return;
    logged = true;

    const status = aborted ? null : res.statusCode;
    const line = JSON.stringify({
      ...request,
      status,
      ms: Math.round(performance.now() - started),
      outcome: aborted ? 'aborted' : undefined,
      location: res.headersSent ? res.getHeader('Location') : undefined,
      captive: res.headersSent ? res.locals.captive : undefined
    });

    if (aborted || status >= 400) console.error(line);
    else console.log(line);
  }

  res.once('finish', () => writeRequestLog(false));
  res.once('close', () => writeRequestLog(true));
  next();
});

// JSON body parser for POST requests
app.use(express.json());

// Optional: MongoDB setup
let mongoCollection = null;

if (MONGO_URI) {
  mongoose.connect(MONGO_URI, {
    serverSelectionTimeoutMS: 3000,
    dbName: MONGO_DB || 'captive'
  })
    .then(() => {
      console.log('[mongo] connected');
      
      // Define schema for logging
      const portalRequestSchema = new mongoose.Schema({
        ts: { type: Date, default: Date.now },
        event: String,
        ip: String,
        xff_ip: String,
        ua: String,
        path: String,
        fingerprint: String
      }, { 
        collection: MONGO_COLLECTION,
        strict: false 
      });
      
      mongoCollection = mongoose.model('PortalRequest', portalRequestSchema);
    })
    .catch((err) => {
      console.error(`[mongo] connection error: ${err}`);
    });
}

function reportAcceptanceWriteFailure({ ts, ip }, reason, error) {
  console.error(JSON.stringify({
    event: 'accept_write_failed',
    ts,
    ip,
    reason,
    error: error?.name,
    code: error?.code
  }));
}

function logEvent(req, event, additionalData = {}) {
  const isAcceptance = event === 'accept';
  if (!isAcceptance && !mongoCollection) return;

  const doc = {
    ts: new Date(),
    event,
    ip: req.ip,
    xff_ip: req.ips.length ? req.ip : '',
    ua: req.headers['user-agent'] || '',
    path: req.originalUrl,
    ...additionalData
  };

  if (isAcceptance) console.log(JSON.stringify(doc));
  if (!MONGO_URI) return;

  if (!mongoCollection) {
    reportAcceptanceWriteFailure(doc, 'connection unavailable');
    return;
  }

  mongoCollection.create(doc).catch((error) => {
    if (isAcceptance) reportAcceptanceWriteFailure(doc, 'insert failed', error);
  });
}

// Preserve the existing scope of optional MongoDB request records.
if (MONGO_URI) {
  app.use((req, res, next) => {
    if (req.method === 'GET') {
      const originalSend = res.send;
      res.send = function (data) {
        logEvent(req, 'request');
        return originalSend.call(this, data);
      };
    }
    next();
  });
}

// Serve static files from imgs directory
app.use('/imgs', express.static(IMAGE_DIR));

// Serve FingerprintJS library from node_modules
app.get('/fpjs/v4.min.js', (req, res) => {
  const fpjsPath = path.join(__dirname, 'node_modules/@fingerprintjs/fingerprintjs/dist/fp.min.js');
  res.sendFile(fpjsPath, (err) => {
    if (err) {
      res.status(404).send('FingerprintJS library not found');
    }
  });
});

// API endpoint: /.well-known/captive-portal
app.get(API_PATH, (req, res) => {
  const captive = !ACCEPTED.has(req.ip);
  res.locals.captive = captive;
  
  const payload = {
    captive: captive,
    'user-portal-url': portalUrlFromHost(req.headers.host)
  };
  
  noStore(res)
    .type('application/captive+json')
    .status(200)
    .json(payload);
});

// Portal page: /portal
app.get(PORTAL_PATH, (req, res) => {
  noStore(res);
  if (customPortalPage) return res.type('html').send(customPortalPage);

  res.sendFile(PORTAL_FILE, (err) => {
    if (err) {
      res.status(404).send('index.html not found');
    }
  });
});

// Root redirect
app.get('/', (req, res) => {
  noStore(res).redirect(302, PORTAL_PATH);
});

// Apple-specific captive portal detection
// iOS/macOS expects specific HTML response with "Success"
app.get('/hotspot-detect.html', (req, res) => {
  if (ACCEPTED.has(req.ip)) {
    // Client has accepted - return Apple's expected success page
    const successHTML = '<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>';
    noStore(res).status(200).send(successHTML);
  } else {
    // Client hasn't accepted - redirect to portal
    noStore(res).redirect(302, portalUrlFromHost(req.headers.host));
  }
});

// Android/iOS/Linux connectivity check handlers
// These endpoints are probed by mobile devices and Linux to detect captive portals
const connectivityCheckPaths = [
  // Android
  '/generate_204',
  '/gen_204',
  // Windows
  '/ncsi.txt',
  '/success.txt',
  // Linux NetworkManager (Ubuntu, Debian, Fedora)
  '/connectivity-check',
  '/connectivity-check.html',
  '/check_network_status.txt',
  '/static/hotspot.txt'
];

app.get(connectivityCheckPaths, (req, res) => {
  if (ACCEPTED.has(req.ip)) {
    // Client has accepted - return success response
    noStore(res).status(204).send('');
  } else {
    // Client hasn't accepted - redirect to portal
    // Use 302 redirect for Android compatibility
    noStore(res).redirect(302, portalUrlFromHost(req.headers.host));
  }
});

// Catch-all for any domain's connectivity check
// This handles requests to connectivitycheck.gstatic.com, clients3.google.com, 
// connectivity-check.ubuntu.com, fedoraproject.org, captive.apple.com, etc.
app.use((req, res, next) => {
  const path = req.path;
  
  // Apple hotspot-detect needs special handling
  if (path === '/hotspot-detect.html' || path.includes('hotspot-detect')) {
    if (ACCEPTED.has(req.ip)) {
      const successHTML = '<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>';
      return noStore(res).status(200).send(successHTML);
    } else {
      return noStore(res).redirect(302, portalUrlFromHost(req.headers.host));
    }
  }
  
  // Other connectivity check probes
  if (path.includes('generate_204') || path.includes('gen_204') || 
      path === '/ncsi.txt' || path === '/success.txt' || 
      path.includes('connectivity-check') ||
      path === '/check_network_status.txt' ||
      path.includes('/static/hotspot')) {
    
    if (ACCEPTED.has(req.ip)) {
      return noStore(res).status(204).send('');
    } else {
      return noStore(res).redirect(302, portalUrlFromHost(req.headers.host));
    }
  }
  
  next();
});

// Accept terms endpoint
app.post(ACCEPT_PATH, (req, res) => {
  const visitorId = req.body?.visitorId;
  const fingerprint = typeof visitorId === 'string' && visitorId ? visitorId : null;
  const timestamp = new Date();

  ACCEPTED.set(req.ip, { fingerprint, timestamp });
  logEvent(req, 'accept', { ts: timestamp, fingerprint });

  noStore(res).set('Portal-Redirect', landingUrl).status(204).end();
});

app.get('/aws-health', (req, res) => {
  res.status(200).send('some text');
  }
);

// Start server
if (require.main === module) {
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Captive Portal server (Express) running on http://0.0.0.0:${server.address().port}`);
    console.log(`API: ${API_PATH}`);
    console.log(`Portal: ${PORTAL_PATH}`);
    console.log(`Accept endpoint: ${ACCEPT_PATH}`);
  });
}

module.exports = app;
