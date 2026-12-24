const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const express = require('express');
const logs = require('./logs'); // before the other modules: it records what they print
const store = require('./store');
const { safeName } = require('./download');
const security = require('./security');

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

// Reads a line without echo (TTY only). Synchronous: the rest of this file must not run meanwhile.
function askHidden(prompt) {
  process.stderr.write(prompt);
  process.stdin.setRawMode(true);
  const buf = Buffer.alloc(1);
  const bytes = []; // decoded at the end: an umlaut is two bytes
  try {
    for (;;) {
      let got;
      try { got = fs.readSync(0, buf, 0, 1, null); } catch (e) {
        if (e.code !== 'EAGAIN') throw e; // a non-blocking terminal: nothing typed yet
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        continue;
      }
      if (!got) break;
      const c = buf[0];
      if (c === 13 || c === 10) break;
      if (c === 3) { process.stderr.write('\n'); process.exit(1); }
      if (c === 127 || c === 8) { while ((bytes.pop() & 0xc0) === 0x80); } else bytes.push(c); // backspace removes a whole character
    }
  } finally { process.stdin.setRawMode(false); process.stderr.write('\n'); }
  return Buffer.from(bytes).toString('utf8');
}
// Password: from the environment (PANEL_PASSWORD), asked for on a terminal, or as an argument (which every user of
// the machine sees in the process list while it runs: only for scripts that cannot do better).
if (process.argv.includes('--set-password')) {
  let pw = process.argv[process.argv.indexOf('--set-password') + 1] || process.env.PANEL_PASSWORD;
  if (!pw && process.stdin.isTTY) {
    pw = askHidden('Neues Passwort (mindestens 8 Zeichen): ');
    if (pw !== askHidden('Noch einmal: ')) { console.error('Die Passwörter sind nicht gleich.'); process.exit(1); }
  }
  if (!pw || pw.length < 8) { console.error('Passwort mit mindestens 8 Zeichen nötig. Aufruf: npm run set-password (fragt nach)'); process.exit(1); }
  store.save({ passwordHash: hash(pw) });
  // run with sudo: give the files back to the folder's owner, or the panel may not read them any more
  if (process.getuid?.() === 0) {
    const { uid, gid } = fs.statSync(store.paths.data);
    for (const n of ['panel.json', 'panel.json.bak']) try { fs.chownSync(path.join(store.paths.data, n), uid, gid); } catch {} // no .bak yet
  }
  console.log('Passwort gespeichert. Läuft das Panel gerade, gilt es erst nach einem Neustart (sudo systemctl restart mxb-panel, das stoppt auch die Spielserver).');
  process.exit(0);
}
// One panel per data folder, also on another port. Linux only, and the pid must be running exactly this index.js:
// a lock left by a crash or reboot (even with the pid reused) never blocks the start.
const lockFile = path.join(store.paths.data, 'panel.pid');
if (process.platform === 'linux') {
  let other = false;
  try {
    const pid = Number(fs.readFileSync(lockFile, 'utf8')), proc = f => fs.readFileSync(`/proc/${pid}/${f}`, 'utf8');
    const args = proc('cmdline').split('\0'), cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    other = pid !== process.pid && Number(/^Tgid:\s*(\d+)/m.exec(proc('status'))?.[1]) === pid // not one of our own threads
      && !args.includes('--set-password') && args.slice(1).some(a => a && path.resolve(cwd, a) === __filename);
  } catch {} // no lock, or no such process
  if (other) { console.error('Das Panel läuft schon. Kein zweiter Start.'); process.exit(1); }
  try { fs.writeFileSync(lockFile, String(process.pid)); } catch {} // only a guard, never a reason not to start
}
// only here: loading a game module stops servers an earlier panel left behind, set-password must not do that
const mx = require('./games/mxbikes');

const app = express();
app.disable('x-powered-by');
const sec = security.middleware({ settings: () => store.get() });
app.use(sec.headers, sec.host, sec.smallLogin, sec.deadline, sec.csrf);
const sessions = require('./sessions')({ file: path.join(store.paths.data, 'sessions.json'), password: store.get().passwordHash });
const cookie = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith('mxbp='))?.slice(5);
const authed = req => sessions.has(cookie(req));
// Secure only on https (or behind a proxy we were told to trust): over plain http the browser would drop the cookie.
const viaHttps = req => !!req.socket.encrypted || (process.env.MXB_TRUST_PROXY === '1' && req.headers['x-forwarded-proto'] === 'https');
const setCookie = (req, res, token) => res.setHeader('Set-Cookie', `mxbp=${token}; HttpOnly; SameSite=Strict; Path=/${store.get().loginEveryTime ? '' : '; Max-Age=2592000'}${viaHttps(req) ? '; Secure' : ''}`);
const newToken = () => crypto.randomBytes(32).toString('hex');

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

// Uploads stream to disk themselves and are never parsed here. Without a login they are refused at once and the
// connection is closed: a trickling body would hold it open.
const jsonBody = express.json({ limit: '1mb' });
app.use((req, res, next) => {
  if (!security.isUpload(req)) return jsonBody(req, res, next);
  if (authed(req)) return next();
  res.set('Connection', 'close').status(401).json({ error: 'Bitte anmelden' });
});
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
    return res.status(429).json({ error: `Zu viele Fehlversuche. Versuch es in ${Math.ceil(lockedMs / 60e3)} ${Math.ceil(lockedMs / 60e3) === 1 ? 'Minute' : 'Minuten'} noch mal.` });
  }
  const given = typeof req.body?.password === 'string' ? req.body.password : '';
  if (given.length > 1000 || !await verify(given, passwordHash)) {
    await new Promise(r => setTimeout(r, 1000)); // slows down guessing
    return res.status(401).json({ error: left > 0 ? `Falsches Passwort (noch ${left} ${left === 1 ? "Versuch" : "Versuche"})` : 'Falsches Passwort. Anmeldung für 15 Minuten gesperrt.' });
  }
  lockout.success(ip);
  const token = newToken();
  sessions.add(token);
  setCookie(req, res, token);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => { sessions.delete(cookie(req)); closeStale(); res.json({ ok: true }); });
// The page asks this on every load: renew the cookie so a panel in regular use never logs out (sliding 30 days).
app.get('/api/me', (req, res) => {
  const ok = authed(req);
  if (ok) setCookie(req, res, cookie(req));
  res.json({ authed: ok, every: ok && !!store.get().loginEveryTime, boot: performance.timeOrigin }); // boot: tells the update page a new process answers
});

app.use('/api', (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Bitte anmelden' })));

const wrap = fn => async (req, res) => {
  let out;
  try { out = (await fn(req, res)) ?? { ok: true }; }
  catch (e) { return res.status(e.status || 400).json({ error: security.publicMessage(e) }); }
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
const { jobs, job, remove: removeJob, removeFinished } = require('./jobs')(broadcast);
app.delete('/api/jobs/:id', wrap(req => {
  const r = removeJob(req.params.id); // 'gone' counts as done: another tab was faster
  if (r === 'running') throw Object.assign(new Error('Die Aufgabe läuft noch und lässt sich erst danach entfernen'), { status: 409 });
}));
app.delete('/api/jobs', wrap(() => { removeFinished(); }));

const MAX_EVENT_CLIENTS = 20;
app.get('/api/events', (req, res) => {
  if (clients.size >= MAX_EVENT_CLIENTS) return res.status(429).json({ error: 'Zu viele offene Panel-Fenster. Schließ ein paar Tabs.' });
  // X-Accel-Buffering: nginx in front would otherwise hold the events back
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.socket?.setNoDelay(true); // small SSE writes go out at once
  // games: status of every game, so a reconnect also corrects Minecraft and Assetto Corsa
  const games = Object.fromEntries(Object.values(GAMES).map(g => [g.id, g.proc.status()]));
  flushPending(); // lines still waiting are already in the log below: the new client must not get them twice
  res.write(`event: init\ndata: ${JSON.stringify({ log: mx.proc.log, status: mx.proc.status(), games, jobs: [...jobs.values()], live: mx.liveState() })}\n\n`);
  res.token = cookie(req);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

// Streams the uploaded body straight to disk (never into memory), at most `max` bytes and only if the disk has room
// for it. An aborted or too big upload leaves nothing behind.
const tooBig = max => Object.assign(new Error(`Die Datei ist größer als ${(max / 1e9).toFixed(1)} GB. Das erlaubt das Panel nicht.`), { status: 413 });
async function receive(req, name, max = 4e9) {
  const declared = Number(req.headers['content-length']) || 0;
  if (declared > max) throw tooBig(max);
  try {
    const st = fs.statfsSync(store.paths.tmp);
    if (declared && declared > st.bavail * st.bsize - 512e6) throw Object.assign(new Error('Nicht genug Speicherplatz auf dem Server für diese Datei. Lösch alte Dateien oder Backups und versuch es noch einmal.'), { status: 413 });
  } catch (e) { if (e.status) throw e; }
  const dir = fs.mkdtempSync(path.join(store.paths.tmp, 'up-'));
  const file = path.join(dir, safeName(name));
  let got = 0;
  const count = new Transform({ transform(c, _e, cb) { got += c.length; cb(got > max ? tooBig(max) : null, c); } });
  try { await pipeline(req, count, fs.createWriteStream(file, { mode: 0o600 })); }
  catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    if (e.status) throw e;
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
app.get('/api/system', wrap(async () => {
  // CPU/RAM of each running game server (null where /proc is missing); the page polls this anyway
  const games = {};
  for (const [id, g] of Object.entries(GAMES)) { const u = g.proc.status().running && require('./procstat').usage(g.proc.pid()); if (u) games[id] = u; }
  let disk = null;
  try { const st = fs.statfsSync(store.paths.data); disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize }; } catch {} // disk info is optional
  return { games, cpu, memTotal: os.totalmem(), memFree: os.freemem(), disk, temps: await require('./sensors').read(), uptime: os.uptime(), problems: store.problems.map(p => p.msg) };
}));

const { GAMES, startGame, makeReachable } = require('./games-routes')(app, { wrap, broadcast, job, jobs, receive });
app.get('/api/logs', (req, res) => {
  const name = `panel-logs-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`;
  res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' })
    .send(logs.report({ version: require('../package.json').version, games: GAMES }));
});

// Discord bot: always wired, but it connects only when it is switched on in the settings and has a token (docs/discord-bot.md).
// MXB_DISCORD_BOT=0 removes it completely (no routes, no timers).
const discordBot = process.env.MXB_DISCORD_BOT !== '0' ? require('./discord-bot').wire(app, { wrap, GAMES, startGame }) : null;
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
require('./playit-routes')(app, { wrap });

// ---------- General settings (gear, bottom right) ----------
app.post('/api/settings/password', wrap(async (req, res) => {
  const { current = '', next = '' } = req.body || {};
  if (!await verify(String(current), store.get().passwordHash)) throw new Error('Das aktuelle Passwort stimmt nicht');
  if (String(next).length < 8 || String(next).length > 1000) throw new Error('Das neue Passwort muss 8 bis 1000 Zeichen lang sein');
  const salt = crypto.randomBytes(16).toString('hex');
  store.save({ passwordHash: `${salt}:${(await scrypt(String(next), salt, 32)).toString('hex')}` });
  // a fresh login token for this browser too: the old one may be known to whoever the change protects against
  const token = newToken();
  sessions.add(token);
  sessions.keepOnly(token); // everyone else logs in again
  sessions.setPassword(store.get().passwordHash);
  setCookie(req, res, token);
  closeStale();
}));
// "Ask for the password every time the panel is opened": the page asks again in every new tab, and the cookie dies with the browser.
app.post('/api/settings/login-every-time', wrap((req, res) => { store.save({ loginEveryTime: req.body?.on === true }); setCookie(req, res, cookie(req)); }));
app.post('/api/settings/logout-others', wrap(req => { sessions.keepOnly(cookie(req)); closeStale(); }));

// Game servers run detached; without this a panel restart (systemctl restart) would leave them running orphaned.
// The update exits with code 1 so systemd (Restart=on-failure) starts the new version.
let quitting = false, byeDone = false;
function shutdown(code = 0) {
  if (quitting) return;
  quitting = true;
  history.flush();
  const bye = Promise.race([discordBot?.shutdown?.() ?? null, new Promise(r => setTimeout(r, 4000))]).catch(() => {}).finally(() => { byeDone = true; }); // "Panel aus" in Discord before the process ends
  for (const g of Object.values(GAMES)) g.stop();
  require('./playit').agent.stop();
  setTimeout(() => process.exit(code), 8000).unref();
  const check = setInterval(() => {
    if (byeDone && Object.values(GAMES).every(g => !g.proc.status().running)) process.exit(code);
  }, 300);
  check.unref();
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(0));

// ---------- Panel update from GitHub (gear) ----------
const update = require('./update');
update.routes(app, wrap, update.createUpdater(), shutdown);
app.use(sec.error);

// Safety net: one stray error (a bad event listener, a rejected promise nobody awaits) must not stop the panel, because systemd then also stops every game server (KillMode=control-group). It is logged and visible in "Logs herunterladen".
for (const k of ['uncaughtException', 'unhandledRejection']) process.on(k, e => console.error(`[Panel] Unbehandelter Fehler (${k}): ${e?.stack || e}`));

const port = Number(process.env.PORT) || store.get().panelPort;
const server = app.listen(port, () => {
  // Leftovers of uploads, downloads and unpacking cut off by a crash or restart. Only once the port is ours:
  // a second panel started by mistake must not delete the first one's files.
  for (const f of fs.readdirSync(store.paths.tmp)) {
    if (/^(up|dl|x|ac|mods-zip)-/.test(f)) fs.rmSync(path.join(store.paths.tmp, f), { recursive: true, force: true });
  }
  console.log(`Server Management läuft auf http://localhost:${port}`);
});
// port taken: end at once, before autostart or the schedule start a second game server
server.on('error', e => {
  if (server.listening) return console.error(`[Panel] Verbindungsfehler: ${e.message}`); // running panel: stay up
  console.error(`[Panel] Start nicht möglich (läuft das Panel schon?): ${e.message}`);
  process.exit(1);
});
security.limitConnections(server);
server.requestTimeout = 0; // the game ZIP is several GB; Node's default would cut the upload after 5 minutes
