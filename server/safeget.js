// HTTP GET for links that come from third parties (mod pages, download buttons): the address is checked at the
// moment of connecting (the name is resolved once, and the connection goes to exactly that address, so a name
// that changes its answer between check and use gains nothing), every redirect is checked again, and
// private, loopback, link-local and cloud-metadata addresses are refused.
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const { Transform } = require('stream');

const blocked = () => new Error('Dieser Link zeigt auf eine Adresse im eigenen Netz oder auf den Server selbst. Das lädt das Panel nicht.');

function isPrivateV4(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
}
function isPrivateIp(ip) {
  ip = String(ip).toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(ip)) return isPrivateV4(ip);
  if (!net.isIPv6(ip)) return true;
  const mapped = ip.match(/^(?:0:0:0:0:0:ffff|::ffff):(\d+\.\d+\.\d+\.\d+)$/) || ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const v4 = mapped[2] ? [parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255, parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255].join('.') : mapped[1];
    return isPrivateV4(v4);
  }
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return ip === '::' || ip === '::1' || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00
    || ip.startsWith('64:ff9b:') || ip.startsWith('2002:') || ip.startsWith('::ffff:') || /^::\d+\.\d+/.test(ip);
}

// Used as `lookup` of http(s).request: resolves, refuses private answers, hands back the checked address.
function guardedLookup(hostname, opts, cb) {
  dns.lookup(hostname, { ...opts, all: true, verbatim: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some(a => isPrivateIp(a.address))) return cb(blocked());
    if (opts.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

// resolves { status, headers, res (IncomingMessage), url }. 2xx/other statuses are handed on, redirects followed.
function safeGet(url, { idleMs = 90e3, maxRedirects = 5, allowPrivate = false, error = () => new Error('Zeitüberschreitung'), headers = {} } = {}) {
  const hop = (target, left) => new Promise((resolve, reject) => {
    let u;
    try { u = new URL(target); } catch { return reject(new Error('Ungültiger Link')); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return reject(new Error('Nur http- und https-Links sind erlaubt'));
    if (!allowPrivate && net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && isPrivateIp(u.hostname)) return reject(blocked());
    let answer = null;
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; mxb-server-panel)', ...headers }, ...(allowPrivate ? {} : { lookup: guardedLookup }), agent: false }, res => {
      const { statusCode } = res;
      if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
        res.resume();
        if (left <= 0) return reject(new Error('Zu viele Weiterleitungen'));
        let next;
        try { next = new URL(res.headers.location, u).href; } catch { return reject(new Error('Ungültiger Weiterleitungs-Link')); } // a throw here would escape as uncaughtException
        return hop(next, left - 1).then(resolve, reject);
      }
      answer = res;
      resolve({ status: statusCode, headers: res.headers, res, url: u.href });
    });
    // no data for idleMs, in the headers or in the body: cut with the caller's German message
    req.setTimeout(idleMs, () => { const e = error(); req.destroy(e); answer?.destroy(e); });
    req.on('error', e => reject(e.message === 'fetch failed' || !e.code || e.code === 'IDLE' ? e : Object.assign(new Error('fetch failed'), { cause: e })));
    req.end();
  });
  return hop(url, maxRedirects);
}

// pass-through that fails once more than max bytes went by
const limit = (max, msg = 'Die Datei ist größer als erlaubt.') => {
  let n = 0;
  return new Transform({ transform(c, _e, cb) { n += c.length; cb(n > max ? new Error(msg) : null, c); } });
};

// the body as text, at most max bytes
async function text(res, max = 2 << 20) {
  const chunks = [];
  let n = 0;
  for await (const c of res) { n += c.length; if (n > max) { res.destroy(); throw new Error('Die Antwort ist zu groß.'); } chunks.push(c); }
  return Buffer.concat(chunks).toString();
}

module.exports = { safeGet, isPrivateIp, guardedLookup, limit, text };
