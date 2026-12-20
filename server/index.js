const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const express = require('express');
const store = require('./store');
const { safeName } = require('./download');
const mx = require('./games/mxbikes');

// ---------- Password ----------
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
const scrypt = promisify(crypto.scrypt);
// async: scryptSync blocks the whole panel for ~50 ms per login attempt
const verify = async (pw, stored) => {
  const [salt, h] = (stored || '').split(':');
  if (!salt || !/^[0-9a-f]{64}$/.test(h || '')) return false; // corrupt entry must not throw (crash)
  return crypto.timingSafeEqual(await scrypt(pw, salt, 32), Buffer.from(h, 'hex'));
};

if (process.argv.includes('--set-password')) {
  const pw = process.argv[process.argv.indexOf('--set-password') + 1] || process.env.PANEL_PASSWORD;
  if (!pw || pw.length < 6) { console.error('Passwort mit mindestens 6 Zeichen angeben: npm run set-password -- <passwort>'); process.exit(1); }
  store.save({ passwordHash: hash(pw) });
  console.log('Passwort gespeichert.');
  process.exit(0);
}

const app = express();
const sessions = require('./sessions')({ file: path.join(store.paths.data, 'sessions.json'), password: store.get().passwordHash });
const cookie = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith('mxbp='))?.slice(5);
const authed = req => sessions.has(cookie(req));
const setCookie = (res, token) => res.setHeader('Set-Cookie', `mxbp=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);

// Leftovers of uploads, downloads and unpacking cut off by a crash or restart.
for (const f of fs.readdirSync(store.paths.tmp)) {
  if (/^(up|dl|x|ac)-/.test(f)) fs.rmSync(path.join(store.paths.tmp, f), { recursive: true, force: true });
}

// ---------- Compression ----------
const gzip = promisify(zlib.gzip);
const acceptsGzip = req => /\bgzip\b/.test(req.headers['accept-encoding'] || '');
const encoded = new WeakMap(); // object -> { json, gz, etag }, for big results that stay the same object until they change

// JSON over 8 KB goes out gzipped (res.send adds ETag and 304 as with res.json).
// keep: the object is never mutated, so it is encoded once and keeps one ETag for both encodings.
async function sendJson(req, res, body, keep = false) {
  let e = keep && encoded.get(body);
  if (!e) {
    const json = Buffer.from(JSON.stringify(body));
    e = { json, gz: json.length > 8192 ? await gzip(json) : null };
    if (keep) { e.etag = `W/"${crypto.createHash('sha1').update(json).digest('base64url')}"`; encoded.set(body, e); }
  }
  res.set({ 'Content-Type': 'application/json; charset=utf-8', Vary: 'Accept-Encoding' });
  if (e.etag) res.set({ ETag: e.etag, 'Cache-Control': 'no-cache' });
  const gz = e.gz && acceptsGzip(req);
  if (gz) res.set('Content-Encoding', 'gzip');
  res.send(gz ? e.gz : e.json);
}

// Service worker (only active once the page registers it, see README): must not be cached for long and may control "/".
app.get('/sw.js', (req, res, next) => { res.set({ 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' }); next(); });

// app.js, style.css and index.html gzipped once per file change (~4x smaller); everything else via express.static.
const PUBLIC = path.join(__dirname, '..', 'public');
const gzFiles = new Map(); // file -> { mtimeMs, ver, gz }
// index.html names app.js and style.css as "app.js?v=<hash of their size and mtime>". That URL's content never changes,
// so the browser keeps it for a year and a repeat visit skips the revalidation round trip. A change gives a new hash.
const assetVer = async () => {
  const st = await Promise.all(['app.js', 'style.css'].map(f => fs.promises.stat(path.join(PUBLIC, f))));
  return crypto.createHash('sha1').update(st.map(x => `${x.size}-${x.mtimeMs}`).join()).digest('hex').slice(0, 10);
};
app.use(async (req, res, next) => {
  const name = req.path === '/' ? 'index.html' : req.path.slice(1);
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !/^[\w-]+\.(js|css|html)$/.test(name) || !acceptsGzip(req)) return next();
  const file = path.join(PUBLIC, name);
  try {
    const st = await fs.promises.stat(file);
    const ver = name === 'index.html' || req.query.v ? await assetVer() : '';
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${name === 'index.html' ? ver : ''}gz"`;
    const forever = name !== 'index.html' && req.query.v === ver; // only the current version, never an arbitrary ?v=
    res.set({ ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': forever ? 'public, max-age=31536000, immutable' : 'public, max-age=0', 'Last-Modified': st.mtime.toUTCString() });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    let c = gzFiles.get(file);
    if (c?.mtimeMs !== st.mtimeMs || (name === 'index.html' && c.ver !== ver)) {
      let body = await fs.promises.readFile(file);
      if (name === 'index.html') body = Buffer.from(body.toString().replace('src="app.js"', `src="app.js?v=${ver}"`).replace('href="style.css"', `href="style.css?v=${ver}"`));
      gzFiles.set(file, c = { mtimeMs: st.mtimeMs, ver, gz: await gzip(body) });
    }
    res.type(path.extname(name)).set({ 'Content-Encoding': 'gzip', 'Content-Length': c.gz.length });
    res.end(req.method === 'HEAD' ? undefined : c.gz);
  } catch { next(); }
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC));

const lockout = require('./lockout')();
app.post('/api/login', async (req, res) => {
  const { passwordHash } = store.get();
  if (!passwordHash) {
    const bad = store.problems.find(p => p.file === 'panel.json');
    return res.status(400).json({ error: bad
      ? `Die Einstellungsdatei data/panel.json ist beschädigt und hat keine brauchbare Sicherung. Eine Kopie liegt in data/${bad.copy}. Stell sie wieder her (Panel stoppen, Datei reparieren und als panel.json speichern) oder setz ein neues Passwort mit npm run set-password -- <passwort>. Dann sind aber Spielordner, Port und Zeitplan auf Standard.`
      : 'Noch kein Passwort gesetzt. Auf dem Server ausführen: npm run set-password -- <passwort>' });
  }
  const ip = req.socket.remoteAddress;
  const { lockedMs, left } = lockout.attempt(ip);
  if (lockedMs) {
    return res.status(429).json({ error: `Zu viele Fehlversuche. Versuch es in ${Math.ceil(lockedMs / 60e3)} Minuten noch mal.` });
  }
  if (!await verify(String(req.body?.password || ''), passwordHash)) {
    await new Promise(r => setTimeout(r, 1000)); // slows down guessing
    return res.status(401).json({ error: left > 0 ? `Falsches Passwort (noch ${left} ${left === 1 ? "Versuch" : "Versuche"})` : 'Falsches Passwort. Anmeldung für 15 Minuten gesperrt.' });
  }
  lockout.success(ip);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.add(token);
  setCookie(res, token);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => { sessions.delete(cookie(req)); closeStale(); res.json({ ok: true }); });
// The page asks this on every load: renew the cookie so a panel in regular use never logs out (sliding 30 days).
app.get('/api/me', (req, res) => {
  const ok = authed(req);
  if (ok) setCookie(res, cookie(req));
  res.json({ authed: ok });
});

app.use('/api', (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Bitte anmelden' })));

const wrap = fn => async (req, res) => {
  let out;
  try { out = (await fn(req, res)) ?? { ok: true }; }
  catch (e) { return res.status(400).json({ error: e.message }); }
  sendJson(req, res, out).catch(() => res.destroy());
};

// ---------- Live events (log, status, downloads) via Server-Sent Events ----------
// The init event carries MX Bikes' log, status and live timing; the other games load theirs per page.
const clients = new Set(); // responses; each remembers the login token it was opened with (c.token)
const sendAll = msg => {
  for (const c of clients) {
    // logged out, "log out the others", password changed: the stream ends with the session
    if (!sessions.alive(c.token)) { clients.delete(c); c.end(); continue; }
    // A stalled tab (sleeping laptop) would buffer without end; drop it, EventSource reconnects and gets a fresh init.
    if (c.writableLength > 1 << 20) { clients.delete(c); c.destroy(); } else c.write(msg);
  }
};
// Events of the same 20 ms go out as one write per client (a busy console is up to thousands of lines a second).
let pending = '', pendingTimer = null;
const flushPending = () => { clearTimeout(pendingTimer); pendingTimer = null; const m = pending; pending = ''; if (m) sendAll(m); };
const broadcast = (type, data) => {
  if (!clients.size) return;
  pending += `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  pendingTimer ??= setTimeout(flushPending, 20);
};
setInterval(() => sendAll(': ping\n\n'), 25000).unref();
function closeStale() {
  for (const c of clients) if (!sessions.alive(c.token)) { clients.delete(c); c.end(); }
}
const { jobs, job } = require('./jobs')(broadcast);

app.get('/api/events', (req, res) => {
  // X-Accel-Buffering: nginx in front would otherwise hold the events back
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  // games: status of every game, so a reconnect also corrects Minecraft and Assetto Corsa
  const games = Object.fromEntries(Object.values(GAMES).map(g => [g.id, g.proc.status()]));
  flushPending(); // lines still waiting are already in the log below: the new client must not get them twice
  res.write(`event: init\ndata: ${JSON.stringify({ log: mx.proc.log, status: mx.proc.status(), games, jobs: [...jobs.values()], live: mx.liveState() })}\n\n`);
  res.token = cookie(req);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

// Streams the uploaded body straight to disk (no size limit in memory). An aborted upload leaves nothing behind.
async function receive(req, name) {
  const dir = fs.mkdtempSync(path.join(store.paths.tmp, 'up-'));
  const file = path.join(dir, safeName(name));
  try { await pipeline(req, fs.createWriteStream(file)); }
  catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(e.code === 'ENOSPC' ? 'Kein Speicherplatz mehr frei auf dem Server. Lösch alte Dateien oder Backups und versuch es noch einmal.' : 'Upload abgebrochen');
  }
  return file;
}

// ---------- Server load ----------
function cpuTimes() {
  return os.cpus().reduce((a, c) => {
    const t = c.times;
    a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq;
    return a;
  }, { idle: 0, total: 0 });
}
// Measured here every 5 s: with one shared reference point, several open tabs each saw only a sliver.
let lastCpu = cpuTimes(), cpu = 0;
setInterval(() => {
  const now = cpuTimes();
  if (now.total > lastCpu.total) cpu = 1 - (now.idle - lastCpu.idle) / (now.total - lastCpu.total);
  lastCpu = now;
}, 5000).unref();
app.get('/api/system', wrap(() => {
  let disk = null;
  try { const st = fs.statfsSync(store.paths.data); disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize }; } catch {}
  return { cpu, memTotal: os.totalmem(), memFree: os.freemem(), disk, uptime: os.uptime(), problems: store.problems.map(p => p.msg) };
}));

const { GAMES, startGame, makeReachable } = require('./games-routes')(app, { wrap, broadcast, job, jobs, receive });
// ---------- Load history (Settings > Verlauf) ----------
// Reuses the CPU value measured above; players only where known without asking the game (MX Bikes live timing).
const { create: createHistory, GAME_IDS } = require('./history');
const history = createHistory({
  file: path.join(store.paths.data, 'history.json'),
  sample: () => {
    const st = GAME_IDS.map(id => GAMES[id]?.proc.status().running);
    const live = st[0] ? GAMES.mxbikes.liveState() : null;
    return {
      cpu: Math.round(cpu * 1000) / 10, ramMb: Math.round((os.totalmem() - os.freemem()) / 1048576),
      running: st.reduce((m, r, i) => m | (r ? 1 << i : 0), 0),
      players: GAME_IDS.map((id, i) => (i === 0 && live?.connected ? Object.keys(live.riders).length : null)),
    };
  },
});
history.start();
const historyBody = new WeakMap(); // history.range() result -> the same result plus memTotalMb, one object so sendJson can keep its encoding
app.get('/api/history', async (req, res) => {
  try {
    const r = history.range(String(req.query.range || '24h'));
    if (!historyBody.has(r)) historyBody.set(r, { ...r, memTotalMb: Math.round(os.totalmem() / 1048576) });
    await sendJson(req, res, historyBody.get(r), true);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

require('./mxbikes-routes')(app, { wrap, sendJson, receive, broadcast, job, jobs, startGame, makeReachable });

// ---------- General settings (gear, bottom right) ----------
app.post('/api/settings/password', wrap(async req => {
  const { current = '', next = '' } = req.body || {};
  if (!await verify(String(current), store.get().passwordHash)) throw new Error('Das aktuelle Passwort stimmt nicht');
  if (String(next).length < 6) throw new Error('Das neue Passwort braucht mindestens 6 Zeichen');
  store.save({ passwordHash: hash(String(next)) });
  sessions.keepOnly(cookie(req)); // everyone else logs in again
  sessions.setPassword(store.get().passwordHash);
  closeStale();
}));
app.post('/api/settings/logout-others', wrap(req => { sessions.keepOnly(cookie(req)); closeStale(); }));

// Game servers run detached; without this a panel restart (systemctl restart) would leave them running orphaned.
// The update exits with code 1 so systemd (Restart=on-failure) starts the new version.
let quitting = false;
function shutdown(code = 0) {
  if (quitting) return;
  quitting = true;
  history.flush();
  for (const g of Object.values(GAMES)) g.stop();
  require('./playit').agent.stop();
  setTimeout(() => process.exit(code), 8000).unref();
  const check = setInterval(() => {
    if (Object.values(GAMES).every(g => !g.proc.status().running)) process.exit(code);
  }, 300);
  check.unref();
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(0));

// ---------- Panel update from GitHub (gear) ----------
const update = require('./update');
update.routes(app, wrap, update.createUpdater(), shutdown);

const port = Number(process.env.PORT) || store.get().panelPort;
const server = app.listen(port, () => console.log(`Server Management läuft auf http://localhost:${port}`));
server.requestTimeout = 0; // the game ZIP is several GB; Node's default would cut the upload after 5 minutes
