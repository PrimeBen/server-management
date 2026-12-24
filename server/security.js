// Protection of the panel itself: response headers (CSP), Host allow-list (DNS rebinding), CSRF checks,
// deadline for slow request bodies, connection cap and the error handler that never shows paths or stack traces.
const fs = require('fs');
const os = require('os');
const HOSTNAME = os.hostname().toLowerCase(); // os.hostname() costs ~30 µs per call, and this runs on every request; shortcut: a hostname change needs a panel restart
const net = require('net');
const path = require('path');
const crypto = require('crypto');

const PUBLIC = path.join(__dirname, '..', 'public');

// The inline scripts of index.html (theme before first paint) are allowed by hash, so an edit to them
// needs no change here; everything else must come from /app.js.
function inlineScriptHashes(html) {
  const out = [];
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    // the browser hashes with LF line ends, also when the file on disk has CRLF
    out.push(`'sha256-${crypto.createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64')}'`);
  }
  return out;
}

function csp() {
  let hashes = [];
  try { hashes = inlineScriptHashes(fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')); } catch {} // no index.html: no extra hashes
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'", // style="" attributes in the page and in app.js
    "img-src 'self' data: https:", // mod pictures come from mxb-mods.com and the Modrinth CDN
    "connect-src 'self'",
    "frame-src 'self'", // race results, shown in an iframe with its own sandbox
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

// Names the panel may be reached under. IP addresses and "localhost" always; names without a dot
// (the machine's own name, "server") and the usual home-network endings; the rest from MXB_ALLOWED_HOSTS
// (comma separated) or "allowedHosts" in data/panel.json. Anything else is answered with 421: a web page
// on another domain that points its name at this machine (DNS rebinding) must not reach the panel.
const HOME_SUFFIX = /\.(local|lan|home|home\.arpa|fritz\.box|internal|ts\.net)$/i; // ts.net: Tailscale MagicDNS names
function hostAllowed(hostHeader, extra = []) {
  let h = String(hostHeader || '').toLowerCase();
  if (!h) return false;
  if (h.startsWith('[')) { const end = h.indexOf(']'); return end > 0 && net.isIPv6(h.slice(1, end)); }
  h = h.replace(/:\d+$/, '').replace(/\.$/, '');
  if (net.isIP(h) || h === 'localhost' || h === HOSTNAME) return true;
  if (!h.includes('.') && /^[a-z0-9-]+$/.test(h)) return true;
  if (HOME_SUFFIX.test(h)) return true;
  return extra.some(x => x === h || (x.startsWith('*.') && h.endsWith(x.slice(1))));
}
const extraHosts = settings => [process.env.MXB_ALLOWED_HOSTS, ...[].concat(settings?.allowedHosts || [])]
  .flatMap(v => String(v || '').split(',')).map(s => s.trim().toLowerCase()).filter(Boolean);

const isUpload = req => req.method === 'PUT' && /^\/api\/(upload\/|g\/[^/]+\/(upload|import|files)$)/.test(req.path);
// A refused request whose body is still coming must not keep the connection (a trickling upload has no deadline).
const hangUp = (req, res) => { if (!req.complete) res.set('Connection', 'close'); };
const API_JSON = (res, status, error) => { hangUp(res.req, res); return res.status(status).json({ error }); };

function middleware({ settings = () => ({}), deadlineMs = 30e3 } = {}) {
  const policy = csp();
  return {
    // first in the chain, before anything that ends a response itself
    headers(req, res, next) {
      res.set({
        'Content-Security-Policy': policy,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      });
      if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
      next();
    },
    host(req, res, next) {
      if (hostAllowed(req.headers.host, extraHosts(settings()))) return next();
      const name = String(req.headers.host || '').replace(/[^\w.:\[\]-]/g, '').slice(0, 100);
      const short = name.replace(/:\d+$/, '');
      hangUp(req, res);
      res.status(421).type('text/plain; charset=utf-8').send(
        `Das Panel wurde unter dem Namen „${name}“ geöffnet. Diesen Namen kennt es nicht.\n\n`
        + `Öffne es über die IP-Adresse des Servers. Oder trag den Namen ein: MXB_ALLOWED_HOSTS=${short} (sudo systemctl edit mxb-panel), danach neu starten.`);
    },
    // Cross-site requests with the login cookie: the browser tells where a request comes from.
    csrf(req, res, next) {
      const site = req.headers['sec-fetch-site'];
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        // reading is not state-changing, but some GETs reach out (update check, mod search): not on behalf of another site either
        if (site && site !== 'same-origin' && site !== 'none' && req.path.startsWith('/api/')) return API_JSON(res, 403, 'Anfrage von einer anderen Seite abgelehnt');
        return next();
      }
      if (site && site !== 'same-origin' && site !== 'none') return API_JSON(res, 403, 'Anfrage von einer anderen Seite abgelehnt');
      const origin = req.headers.origin;
      if (origin) {
        let host = '';
        try { host = new URL(origin).host; } catch {} // malformed Origin: stays empty and is refused
        // behind a reverse proxy the Host header is the proxy's own and the Origin is the public name: with a trusted proxy that name must be one we allow
        const viaProxy = process.env.MXB_TRUST_PROXY === '1' && hostAllowed(host, extraHosts(settings()));
        if (host !== req.headers.host && !viaProxy) return API_JSON(res, 403, 'Anfrage von einer anderen Seite abgelehnt');
      }
      // A form can send text/plain without a preflight; JSON (or an upload) it cannot.
      const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'];
      if ((hasBody || req.headers['content-type']) && !isUpload(req) && !/^application\/json\b/i.test(req.headers['content-type'] || '')) return API_JSON(res, 415, 'Nur JSON erlaubt');
      next();
    },
    // A body that trickles in (the panel has no global request timeout, uploads can take hours) is cut after 30 s.
    deadline(req, res, next) {
      if (isUpload(req)) return next();
      const t = setTimeout(() => { if (!req.complete) req.destroy(); }, deadlineMs);
      t.unref();
      res.on('close', () => clearTimeout(t));
      next();
    },
    // The login needs a few bytes; the generic 1 MB limit is for config texts.
    smallLogin(req, res, next) {
      if (req.path === '/api/login' && Number(req.headers['content-length']) > 4096) return API_JSON(res, 413, 'Anfrage zu groß');
      next();
    },
    error(err, req, res, next) {
      if (res.headersSent) return res.destroy();
      if (err?.type === 'entity.too.large') return API_JSON(res, 413, 'Anfrage zu groß');
      if (err?.type === 'entity.parse.failed' || err?.status === 400) return API_JSON(res, 400, 'Ungültige Anfrage');
      const id = crypto.randomBytes(3).toString('hex');
      console.error(`[Panel] Fehler ${id} bei ${req.method} ${req.path}:`, err);
      API_JSON(res, 500, `Interner Fehler (${id}). Details stehen im Log des Panels.`);
    },
  };
}

// For wrap(): what a route error shows the user. Deliberate messages are German Errors; errors of the system
// (ENOENT with a path), of JSON.parse or of a bug carry paths and file contents and are replaced.
function publicMessage(e) {
  const plain = e && e.constructor === Error && !e.syscall && !/^E[A-Z0-9]+$/.test(String(e.code || ''));
  if (plain) return e.message;
  const id = crypto.randomBytes(3).toString('hex');
  console.error(`[Panel] Fehler ${id}:`, e);
  if (e?.code === 'ENOSPC') return 'Kein Speicherplatz mehr frei auf dem Server.';
  return `Auf dem Server ist ein Fehler aufgetreten (${id}). Details stehen im Log des Panels.`;
}

// At most `max` open connections per address: one client can't use up all sockets.
function limitConnections(server, max = 100) {
  const open = new Map();
  server.on('connection', sock => {
    const ip = sock.remoteAddress;
    const n = (open.get(ip) || 0) + 1;
    if (n > max) return sock.destroy();
    open.set(ip, n);
    sock.on('close', () => { if (open.get(ip) <= 1) open.delete(ip); else open.set(ip, open.get(ip) - 1); });
  });
}

module.exports = { isUpload, middleware, publicMessage, limitConnections, hostAllowed, inlineScriptHashes, csp, extraHosts };
