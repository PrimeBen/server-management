// The panel as a whole, attacked from outside: login wall, headers, Host and CSRF checks, error messages, limits.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { startPanel, PASSWORD } = require('./panel-harness');

const SERVER = path.join(__dirname, '..', 'server');
const PUBLIC_OK = new Set(['/api/login', '/api/logout', '/api/me']);

// Every /api route registered anywhere in server/, found in the source so a route added later is covered too.
function apiRoutes() {
  const out = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const f = path.join(d, e.name);
    if (e.isDirectory()) return walk(f);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bapp\.(get|post|put|delete)\(\s*'(\/api[^']*)'/g)) out.push([m[1].toUpperCase(), m[2].replace(/:\w+/g, 'x')]);
  });
  walk(SERVER);
  return out;
}

test('auth: every /api route answers 401 without a login cookie (except login, logout, me)', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const routes = apiRoutes();
  assert.ok(routes.length > 60, `found ${routes.length} routes`);
  for (const [method, url] of routes) {
    if (PUBLIC_OK.has(url)) continue;
    const r = await p.json(method, url, method === 'GET' ? undefined : {}).catch(e => { throw new Error(`${method} ${url}: ${e.message}`); });
    assert.equal(r.status, 401, `${method} ${url} -> ${r.status}`);
  }
  // a forged or empty cookie is no login either
  assert.equal((await p.json('GET', '/api/system', undefined, { cookie: 'mxbp=' })).status, 401);
  assert.equal((await p.json('GET', '/api/system', undefined, { cookie: 'mxbp=' + 'a'.repeat(64) })).status, 401);
  // the data folder is not served, and neither is anything outside public/
  for (const u of ['/data/panel.json', '/../data/panel.json', '/%2e%2e/data/panel.json', '/server/index.js', '/package.json', '/.git/config']) {
    const r = await p.request('GET', u);
    assert.ok(r.status === 404 || r.status === 400 || r.status === 403, `${u} -> ${r.status}`);
    assert.ok(!/passwordHash|require\(/.test(r.text), u);
  }
});

test('errors: a broken body gives a short German answer, no stack trace and no path', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const r = await p.request('POST', '/api/login', { headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(r.status, 400);
  assert.ok(!/\bat |node_modules|\.js|SyntaxError/.test(r.text), r.text);
  const big = await p.request('POST', '/api/login', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'x'.repeat(5000) }) });
  assert.equal(big.status, 413);
});

test('errors: a file error inside a route shows no path of the server', async t => {
  // gameDir points to a folder that does not exist: saving the rotation fails with ENOENT and the full path
  const p = await startPanel({ setup: data => {
    const f = path.join(data, 'panel.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), gameDir: path.join(data, 'gibt', 'es', 'nicht') }));
  } });
  t.after(p.stop);
  const cookie = await p.login();
  const r = await p.json('POST', '/api/rotation', { tracks: ['x'] }, { cookie });
  assert.equal(r.status, 400);
  assert.ok(!/mxbp-sec|ENOENT|gibt/.test(r.text), r.text);
  assert.match(r.json().error, /Fehler aufgetreten \([0-9a-f]{6}\)/);
  // a wrong type gets a German message, not "map is not a function"
  const bad = await p.json('POST', '/api/rotation', { tracks: 'x' }, { cookie });
  assert.equal(bad.status, 400);
  assert.equal(bad.json().error, 'Erwartet wird eine Liste');
  // a German message of the panel itself passes unchanged
  const x = await p.json('POST', '/api/settings/password', { current: 'falsch', next: 'neues-passwort' }, { cookie });
  assert.equal(x.json().error, 'Das aktuelle Passwort stimmt nicht');
});

test('headers: CSP and friends on pages and API, no-store on the API, results frame allowed', async t => {
  const p = await startPanel();
  t.after(p.stop);
  for (const u of ['/', '/app.js', '/api/me']) {
    const h = (await p.request('GET', u)).headers;
    assert.match(h['content-security-policy'], /default-src 'self'/, u);
    assert.match(h['content-security-policy'], /script-src 'self' 'sha256-/, u);
    assert.match(h['content-security-policy'], /frame-ancestors 'none'/, u);
    assert.match(h['content-security-policy'], /base-uri 'none'/, u);
    assert.equal(h['x-content-type-options'], 'nosniff', u);
    assert.equal(h['referrer-policy'], 'no-referrer', u);
    assert.equal(h['x-frame-options'], 'DENY', u);
    assert.equal(h['cross-origin-opener-policy'], 'same-origin', u);
    assert.ok(h['permissions-policy'], u);
    assert.equal(h['x-powered-by'], undefined, u);
  }
  assert.equal((await p.request('GET', '/api/me')).headers['cache-control'], 'no-store');
  // gzip path of the static files keeps the headers
  assert.match((await p.request('GET', '/app.js', { headers: { 'Accept-Encoding': 'gzip' } })).headers['content-security-policy'], /default-src/);
  // the inline theme script of index.html is allowed by its hash (page must keep working)
  const { inlineScriptHashes } = require('../server/security');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const csp = (await p.request('GET', '/')).headers['content-security-policy'];
  assert.ok(inlineScriptHashes(html).length >= 1);
  for (const h of inlineScriptHashes(html)) assert.ok(csp.includes(h), 'hash of an inline script missing');
  assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/i.test(html.replace(/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/i, '')), 'a second inline script would need its own hash');
});

test('host: a foreign name is refused (DNS rebinding), IP, localhost and own name pass, extra names via env', async t => {
  const p = await startPanel({ env: { MXB_ALLOWED_HOSTS: 'panel.example.org,*.mein-netz.test' } });
  t.after(p.stop);
  const host = async h => (await p.request('GET', '/api/me', { headers: { Host: h } })).status;
  assert.equal(await host('evil.example.com'), 421);
  assert.equal(await host('evil.example.com:8095'), 421);
  assert.equal(await host('127.0.0.1:8095'), 200);
  assert.equal(await host('192.168.1.5'), 200);
  assert.equal(await host('[::1]:8095'), 200);
  assert.equal(await host('localhost'), 200);
  assert.equal(await host('server'), 200);
  assert.equal(await host('server.fritz.box'), 200);
  assert.equal(await host('panel.example.org'), 200);
  assert.equal(await host('x.mein-netz.test'), 200);
  assert.equal(await host('panel.example.org.evil.com'), 421);
  const msg = (await p.request('GET', '/', { headers: { Host: 'evil.example.com' } })).text;
  assert.match(msg, /MXB_ALLOWED_HOSTS/);
  assert.ok(!/<script/i.test(msg));
});

test('csrf: cross-site, same-site, foreign Origin and form-encoded posts are refused, normal ones pass', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const cookie = await p.login();
  const post = (headers, body = '{}') => p.request('POST', '/api/settings/logout-others', { cookie, headers, body });
  assert.equal((await post({ 'Content-Type': 'application/json' })).status, 200);
  assert.equal((await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  assert.equal((await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await post({ 'Content-Type': 'application/json', Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post({ 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${p.port}` })).status, 200);
  assert.equal((await post({ 'Content-Type': 'text/plain' }, 'a=b')).status, 415);
  assert.equal((await post({ 'Content-Type': 'application/x-www-form-urlencoded' }, 'a=b')).status, 415);
  assert.equal((await p.request('GET', '/api/update/check', { cookie, headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  assert.notEqual((await p.request('GET', '/api/me', { cookie, headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 403);
  assert.equal((await p.request('GET', '/', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200, 'the page itself can be linked to');
  // the cookie is no good for the forged requests: the state stayed
  assert.equal((await p.json('GET', '/api/me', undefined, { cookie })).json().authed, true);
  // login itself is protected too
  const l = await p.request('POST', '/api/login', { headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(l.status, 403);
});

test('cookie: HttpOnly, SameSite=Strict, Path, Max-Age; Secure only behind a trusted https proxy; new token after a password change', async t => {
  const plain = await startPanel();
  t.after(plain.stop);
  const r = await plain.json('POST', '/api/login', { password: PASSWORD });
  const c = r.headers['set-cookie'][0];
  assert.match(c, /^mxbp=[0-9a-f]{64};/);
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=']) assert.ok(c.includes(flag), flag);
  assert.ok(!/Secure/.test(c), 'plain http: the browser would drop a Secure cookie');
  // an untrusted X-Forwarded-Proto changes nothing
  const spoof = await plain.json('POST', '/api/login', { password: PASSWORD }, { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.ok(!/Secure/.test(spoof.headers['set-cookie'][0]));
  const wrong = await plain.json('POST', '/api/login', { password: 'falsch' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers['set-cookie'], undefined);
  assert.equal((await plain.json('POST', '/api/login', { password: ['a'] })).status, 401);
  assert.equal((await plain.json('POST', '/api/login', { password: { $ne: 1 } })).status, 401);

});

test('password at every opening: /api/me says so, the cookie loses its Max-Age, off again brings it back', async t => {
  const plain = await startPanel();
  t.after(plain.stop);
  const cookie = await plain.login();
  assert.equal((await plain.json('GET', '/api/me', undefined, { cookie })).json().every, false);
  const on = await plain.json('POST', '/api/settings/login-every-time', { on: true }, { cookie });
  assert.equal(on.status, 200);
  assert.ok(!/Max-Age/.test(on.headers['set-cookie'][0]), 'a session cookie: gone when the browser closes');
  const me = await plain.json('GET', '/api/me', undefined, { cookie });
  assert.equal(me.json().every, true);
  assert.ok(!/Max-Age/.test(me.headers['set-cookie'][0]));
  const off = await plain.json('POST', '/api/settings/login-every-time', { on: false }, { cookie });
  assert.match(off.headers['set-cookie'][0], /Max-Age=/);
  assert.equal((await plain.json('POST', '/api/settings/login-every-time', { on: true })).status, 401); // not without the login
});

test('password change: this browser gets a new token, the old one and everyone else\'s are void', async t => {
  const plain = await startPanel();
  t.after(plain.stop);
  const c = (await plain.json('POST', '/api/login', { password: PASSWORD })).headers['set-cookie'][0];
  const old = c.split(';')[0], other = await plain.login();
  const ch = await plain.json('POST', '/api/settings/password', { current: PASSWORD, next: 'neues-passwort-1' }, { cookie: old });
  assert.equal(ch.status, 200, ch.text);
  const fresh = ch.headers['set-cookie'][0].split(';')[0];
  assert.notEqual(fresh, old);
  assert.equal((await plain.json('GET', '/api/me', undefined, { cookie: fresh })).json().authed, true);
  assert.equal((await plain.json('GET', '/api/me', undefined, { cookie: old })).json().authed, false);
  assert.equal((await plain.json('GET', '/api/me', undefined, { cookie: other })).json().authed, false);
  assert.equal((await plain.json('POST', '/api/settings/password', { current: 'neues-passwort-1', next: 'kurz' }, { cookie: fresh })).status, 400);

  const proxied = await startPanel({ env: { MXB_TRUST_PROXY: '1' } });
  t.after(proxied.stop);
  const s = await proxied.json('POST', '/api/login', { password: PASSWORD }, { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.match(s.headers['set-cookie'][0], /; Secure/);
});

test('sse: no more than 20 live connections', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const cookie = await p.login();
  const open = [];
  const connect = () => new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port: p.port, path: '/api/events', headers: { Cookie: cookie } }, res => { open.push(res); resolve(res.statusCode); });
    r.on('error', reject);
  });
  const codes = [];
  for (let i = 0; i < 22; i++) codes.push(await connect());
  open.forEach(r => r.destroy());
  assert.equal(codes.filter(c => c === 200).length, 20);
  assert.deepEqual(codes.slice(20), [429, 429]);
});

test('uploads: a body over the limit is refused, a stalled body of a normal route is cut', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const cookie = await p.login();
  // declared size over the cap of the route: refused before anything is written
  const r = await p.request('PUT', '/api/upload/mod?kind=track&name=x.zip', { cookie, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(3e9) } });
  assert.equal(r.status, 413);
  assert.match(r.json().error, /größer/);
  // nothing left in the tmp folder
  assert.deepEqual(fs.readdirSync(path.join(p.data, 'tmp')), []);
});

test('deadline: a request body that stops coming is cut (slowloris), uploads are exempt', async () => {
  const express = require('express');
  const net = require('net');
  const sec = require('../server/security').middleware({ deadlineMs: 200 });
  const app = express();
  app.use(sec.deadline, express.json());
  app.post('/api/x', (req, res) => res.json({ ok: true }));
  app.put('/api/upload/mod', (req, res) => req.on('end', () => res.json({ ok: true })).resume());
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const closedAfter = (head, ms) => new Promise(resolve => {
    const t0 = Date.now();
    const sock = net.connect(server.address().port, '127.0.0.1', () => sock.write(head));
    sock.on('close', () => resolve(Date.now() - t0));
    sock.on('error', () => {});
    setTimeout(() => { sock.destroy(); resolve(-1); }, ms);
  });
  try {
    const cut = await closedAfter('POST /api/x HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"a"', 2000);
    assert.ok(cut > 0 && cut < 1500, `slow body cut after ${cut} ms`);
    const kept = await closedAfter('PUT /api/upload/mod HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nab', 700);
    assert.equal(kept, -1, 'an upload may be slow');
  } finally { server.closeAllConnections(); server.close(); }
});

test('browser: links from the network only become http(s) hrefs, every target=_blank has noopener', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const safeUrl = new Function(`${src.match(/const safeUrl = [^\n]*/)[0]}; return safeUrl;`)();
  for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:x', 'data:text/html,<script>', 'vbscript:x', '//evil.example', '']) assert.equal(safeUrl(bad), '#', bad);
  assert.equal(safeUrl('https://mxb-mods.com/x'), 'https://mxb-mods.com/x');
  // no href built from a value without safeUrl, except fixed in-page links
  for (const m of src.matchAll(/href="\$\{(?!esc\(safeUrl)([^}]*)\}/g)) assert.match(m[1], /^(st\.href|'\/api|`\/api)|currentGame|^id/, `unchecked href: ${m[0]}`);
  for (const f of ['app.js', 'index.html']) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
    for (const m of text.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) assert.match(m[0], /rel="noopener/, m[0]);
  }
  // nothing writes untrusted markup through document.write or eval-like calls
  assert.ok(!/document\.write|\beval\(|new Function\(/.test(src));
});

const RAW = '[event]\nname=x\n[connection]\nname=y\n';
test('config: the game port cannot be the panel port; logged-in but odd input gives a plain message', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const cookie = await p.login();
  const r = await p.json('POST', '/api/config', { gamePort: p.port, raw: RAW }, { cookie });
  assert.equal(r.status, 400);
  assert.match(r.json().error, /Panel selbst/);
  for (const bad of [0, 80, 70000, 1e3, '1e3', -1, NaN, Infinity, 'abc']) {
    const x = await p.json('POST', '/api/config', { gamePort: bad, raw: RAW }, { cookie });
    assert.ok(x.status === 400 || (bad === '1e3' || bad === 1e3), `${bad} -> ${x.status}`);
  }
});

test('proxy: behind a trusted HTTPS proxy the public name in Origin passes, other origins and other names do not; Tailscale names pass the host check', async t => {
  const p = await startPanel({ env: { MXB_TRUST_PROXY: '1', MXB_ALLOWED_HOSTS: 'panel.example.org' } });
  t.after(p.stop);
  // nginx with a plain proxy_pass: Host is the proxy's own address, Origin the public name
  const login = origin => p.request('POST', '/api/login', { headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ password: PASSWORD }) });
  const ok = await login('https://panel.example.org');
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.headers['set-cookie'][0], /; Secure/);
  assert.equal((await login('https://evil.example')).status, 403);
  assert.equal((await login('https://panel.example.org.evil.example')).status, 403);
  assert.equal((await p.request('GET', '/api/me', { headers: { Host: 'server.tailnet-1234.ts.net' } })).status, 200);
  // without MXB_TRUST_PROXY the same Origin is refused (the default install has no proxy)
  const plain = await startPanel({ env: { MXB_ALLOWED_HOSTS: 'panel.example.org' } });
  t.after(plain.stop);
  assert.equal((await plain.request('POST', '/api/login', { headers: { 'Content-Type': 'application/json', Origin: 'https://panel.example.org' }, body: JSON.stringify({ password: PASSWORD }) })).status, 403);
});

test('csrf: an empty POST with a form content type is refused too', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const cookie = await p.login();
  assert.equal((await p.request('POST', '/api/settings/logout-others', { cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await p.request('POST', '/api/settings/logout-others', { cookie, headers: { 'Content-Type': 'multipart/form-data; boundary=x' } })).status, 415);
  assert.equal((await p.request('POST', '/api/settings/logout-others', { cookie })).status, 200, 'no content type, no body: fetch() without a body');
});
