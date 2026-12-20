const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const express = require('express');
const store = require('./store');
const ini = require('./ini');
const game = require('./game');
const files = require('./files');
const mxb = require('./mxbmods');
const { download, safeName } = require('./download');
const schedule = require('./schedule');
const { installGame } = require('./gameinstall');
const upnp = require('./upnp');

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
const sessions = require('./sessions')();
const cookie = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith('mxbp='))?.slice(5);
const authed = req => sessions.has(cookie(req));
const setCookie = (res, token) => res.setHeader('Set-Cookie', `mxbp=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);

// Leftovers of uploads, downloads and unpacking cut off by a crash or restart.
for (const f of fs.readdirSync(store.paths.tmp)) {
  if (/^(up|dl|x)-/.test(f)) fs.rmSync(path.join(store.paths.tmp, f), { recursive: true, force: true });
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

// app.js, style.css and index.html gzipped once per file change (~4x smaller); everything else via express.static.
const PUBLIC = path.join(__dirname, '..', 'public');
const gzFiles = new Map(); // file -> { mtimeMs, gz }
app.use(async (req, res, next) => {
  const name = req.path === '/' ? 'index.html' : req.path.slice(1);
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !/^[\w-]+\.(js|css|html)$/.test(name) || !acceptsGzip(req)) return next();
  const file = path.join(PUBLIC, name);
  try {
    const st = await fs.promises.stat(file);
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-gz"`;
    res.set({ ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'public, max-age=0', 'Last-Modified': st.mtime.toUTCString() });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    let c = gzFiles.get(file);
    if (c?.mtimeMs !== st.mtimeMs) gzFiles.set(file, c = { mtimeMs: st.mtimeMs, gz: await gzip(await fs.promises.readFile(file)) });
    res.type(path.extname(name)).set({ 'Content-Encoding': 'gzip', 'Content-Length': c.gz.length });
    res.end(req.method === 'HEAD' ? undefined : c.gz);
  } catch { next(); }
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC));

// Per IP, not per account: with one shared password a global lockout would let anyone lock you out.
const MAX_FAILS = 5, LOCK_MS = 15 * 60e3;
const fails = new Map(); // ip -> { count, until, at }
app.post('/api/login', async (req, res) => {
  const { passwordHash } = store.get();
  if (!passwordHash) return res.status(400).json({ error: 'Noch kein Passwort gesetzt. Auf dem Server ausführen: npm run set-password -- <passwort>' });
  const now = Date.now();
  for (const [k, v] of fails) if (Math.max(v.until, v.at + LOCK_MS) < now) fails.delete(k); // old entries would pile up forever
  const ip = req.socket.remoteAddress;
  const f = fails.get(ip);
  if (f?.until > Date.now()) {
    return res.status(429).json({ error: `Zu viele Fehlversuche. Bitte in ${Math.ceil((f.until - Date.now()) / 60e3)} Minuten noch mal versuchen.` });
  }
  if (!await verify(String(req.body?.password || ''), passwordHash)) {
    const count = (f?.until ? 0 : f?.count || 0) + 1; // after a lockout the count starts over
    fails.set(ip, { count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0, at: Date.now() });
    await new Promise(r => setTimeout(r, 1000)); // slows down guessing
    const left = MAX_FAILS - count;
    return res.status(401).json({ error: left > 0 ? `Falsches Passwort (noch ${left} ${left === 1 ? "Versuch" : "Versuche"})` : 'Falsches Passwort. Login für 15 Minuten gesperrt.' });
  }
  fails.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.add(token);
  setCookie(res, token);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => { sessions.delete(cookie(req)); res.json({ ok: true }); });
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
const clients = new Set();
const sendAll = msg => {
  for (const c of clients) {
    // A stalled tab (sleeping laptop) would buffer without end; drop it, EventSource reconnects and gets a fresh init.
    if (c.writableLength > 1 << 20) { clients.delete(c); c.destroy(); } else c.write(msg);
  }
};
const broadcast = (type, data) => { if (clients.size) sendAll(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); };
setInterval(() => sendAll(': ping\n\n'), 25000).unref();
game.events.on('log', l => broadcast('log', l));
game.events.on('status', s => broadcast('status', s));
// Live timing can send many packets per second; the browser gets at most one update per second.
let liveTimer = null;
game.events.on('live', () => {
  liveTimer ??= setTimeout(() => { liveTimer = null; broadcast('live', game.liveState()); }, 1000);
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`event: init\ndata: ${JSON.stringify({ log: game.log, status: game.status(), jobs: [...jobs.values()], live: game.liveState() })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

// ---------- Setup ----------
app.get('/api/setup', wrap(() => game.checks()));
app.post('/api/setup/wine', wrap(() => game.prepareWine()));

// Streams the uploaded body straight to disk (no size limit in memory). An aborted upload leaves nothing behind.
async function receive(req, name) {
  const dir = fs.mkdtempSync(path.join(store.paths.tmp, 'up-'));
  const file = path.join(dir, safeName(name));
  try { await pipeline(req, fs.createWriteStream(file)); }
  catch { fs.rmSync(dir, { recursive: true, force: true }); throw new Error('Upload abgebrochen'); }
  return file;
}

function findExe(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'mxbikes.exe'))) return dir;
  if (depth > 3) return '';
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { const f = findExe(path.join(dir, e.name), depth + 1); if (f) return f; }
  }
  return '';
}

let gameBusy = false;
async function withGameLock(fn) {
  if (game.status().running) throw new Error('Erst den Server stoppen');
  if (gameBusy) throw new Error('Die Spieldateien werden gerade schon geladen');
  gameBusy = true;
  game.setBusy('Die Spieldateien werden gerade ersetzt');
  try { return await fn(); }
  finally { gameBusy = false; game.setBusy(''); }
}

app.put('/api/upload/game', wrap(req => withGameLock(async () => {
  const zip = await receive(req, req.query.name || 'game.zip');
  try { return await installGameFolder(dest => files.extract(zip, dest)); }
  finally { fs.rmSync(path.dirname(zip), { recursive: true, force: true }); }
})));

// fill(dest) puts the game into a fresh folder; it only replaces the current one if mxbikes.exe is in it.
async function installGameFolder(fill) {
  const fresh = store.paths.defaultGameDir + '-neu';
  fs.rmSync(fresh, { recursive: true, force: true });
  try { await fill(fresh); } catch (e) { fs.rmSync(fresh, { recursive: true, force: true }); throw e; }
  const exeDir = findExe(fresh);
  if (!exeDir) { fs.rmSync(fresh, { recursive: true, force: true }); throw new Error('Keine mxbikes.exe gefunden. Bitte den ganzen MX-Bikes-Ordner zippen.'); }
  // Keep mods and server config from an earlier upload.
  const old = store.get().gameDir;
  if (old && fs.existsSync(old)) {
    for (const keep of ['mods', store.get().configFile]) {
      const src = path.join(old, keep);
      if (fs.existsSync(src)) files.move(src, path.join(exeDir, keep));
    }
  }
  const rel = path.relative(fresh, exeDir);
  fs.rmSync(store.paths.defaultGameDir, { recursive: true, force: true });
  fs.renameSync(fresh, store.paths.defaultGameDir);
  store.save({ gameDir: path.join(store.paths.defaultGameDir, rel) });
  fs.mkdirSync(store.paths.modsDir(), { recursive: true });
  game.linkDocumentsMods();
  game.configureGame();
  return { gameDir: store.get().gameDir };
}

// ---------- Server config ----------
function readConfig() {
  const p = store.paths.configPath();
  if (!p) throw new Error('Erst die Spieldateien hochladen');
  return fs.existsSync(p) ? ini.readFile(p) : ini.defaultConfig();
}
const writeConfig = cfg => ini.writeFile(store.paths.configPath(), cfg);

app.get('/api/config', wrap(() => {
  const cfg = readConfig();
  return { sections: cfg, raw: ini.serialize(cfg), gamePort: store.get().gamePort };
}));

// body: { values: { "section.key": value }, gamePort? } or { raw: "..." }
app.post('/api/config', wrap(req => {
  const { values, raw, gamePort } = req.body || {};
  let cfg;
  if (typeof raw === 'string') cfg = ini.parse(raw);
  else {
    cfg = readConfig();
    for (const [k, v] of Object.entries(values || {})) {
      const [section, key] = k.split('.');
      if (section && key) ini.set(cfg, section, key, String(v).replace(/[\r\n]/g, ' '));
    }
  }
  if (gamePort !== undefined) {
    const port = Number(gamePort);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port muss zwischen 1024 und 65535 liegen');
    store.save({ gamePort: port });
  }
  writeConfig(cfg);
}));

// ---------- Server control ----------
app.post('/api/server/start', wrap(() => game.start()));
app.post('/api/server/stop', wrap(() => game.stop()));
app.post('/api/server/command', wrap(req => game.command(String(req.body?.text || '').replace(/[\r\n]/g, ' ').slice(0, 200))));

// Admin buttons, mapped to the documented chat commands.
const SESSIONS = ['practice', 'pre-qualify', 'qualifypractice', 'qualify', 'warmup', 'race1', 'race2'];
app.post('/api/admin', wrap(async req => {
  const { action, rider, session, text } = req.body || {};
  const target = /^\d{1,4}$/.test(String(rider)) ? `#${rider}` : null;
  const cmd = {
    restart: '!restart',
    trackreset: '!track reset',
    kick: target && `!kick ${target}`,
    ban: target && `!eject ${target}`,
    session: SESSIONS.includes(session) && `!start ${session}`,
    message: typeof text === 'string' && text.trim() && text.replace(/[\r\n]/g, ' ').slice(0, 120),
  }[action];
  if (action === 'message' && cmd && cmd.trim().startsWith('!')) throw new Error('Befehle mit „!“ bitte in der Konsole unter „Server“ eingeben');
  if (!cmd) throw new Error(action === 'message' ? 'Bitte eine Nachricht eingeben' : 'Unbekannte Aktion');
  return { via: await game.command(cmd) };
}));

// ---------- Server load ----------
function cpuTimes() {
  return os.cpus().reduce((a, c) => {
    const t = c.times;
    a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq;
    return a;
  }, { idle: 0, total: 0 });
}
let lastCpu = cpuTimes();
app.get('/api/system', wrap(() => {
  const now = cpuTimes();
  const cpu = now.total > lastCpu.total ? 1 - (now.idle - lastCpu.idle) / (now.total - lastCpu.total) : 0;
  lastCpu = now;
  let disk = null;
  try { const st = fs.statfsSync(store.paths.data); disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize }; } catch {}
  return { cpu, memTotal: os.totalmem(), memFree: os.freemem(), disk, uptime: os.uptime() };
}));

// ---------- Profiles (saved copies of the server config) ----------
const profilesDir = path.join(store.paths.data, 'profiles');
fs.mkdirSync(profilesDir, { recursive: true });
const profilePath = name => {
  const n = String(name || '').trim();
  if (!/^[\w äöüÄÖÜß.-]{1,40}$/.test(n) || n.startsWith('.')) throw new Error('Name: 1–40 Zeichen, nur Buchstaben, Zahlen, Leerzeichen, Punkt und Bindestrich');
  return path.join(profilesDir, n + '.ini');
};
app.get('/api/profiles', wrap(() => fs.readdirSync(profilesDir).filter(f => f.endsWith('.ini')).map(f => f.slice(0, -4)).sort()));
app.post('/api/profiles', wrap(req => ini.writeFile(profilePath(req.body?.name), readConfig())));
app.post('/api/profiles/load', wrap(req => {
  const p = profilePath(req.body?.name);
  if (!fs.existsSync(p)) throw new Error('Profil nicht gefunden');
  writeConfig(ini.readFile(p));
}));
app.delete('/api/profiles', wrap(req => fs.rmSync(profilePath(req.query.name), { force: true })));

// ---------- Schedule ----------
app.get('/api/schedule', wrap(() => ({ entries: store.get().schedule || [], serverTime: new Date().toTimeString().slice(0, 5) })));
app.post('/api/schedule', wrap(req => { store.save({ schedule: schedule.validate(req.body?.entries, Object.keys(servers)) }); }));

// ---------- Results (HTML files the server exports after a race) ----------
const resultsDir = () => store.get().gameDir && path.join(store.get().gameDir, game.RESULTS_DIR);
app.get('/api/results', wrap(() => {
  const dir = resultsDir();
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => /\.html?$/i.test(f))
    .map(f => ({ name: f, time: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.time - a.time).slice(0, 200);
}));
app.get('/api/results/file', (req, res) => {
  const name = String(req.query.name || '');
  const dir = resultsDir();
  if (!dir || name !== path.basename(name) || !/\.html?$/i.test(name) || !fs.existsSync(path.join(dir, name))) return res.status(404).end();
  res.setHeader('Content-Security-Policy', 'sandbox'); // the file comes from the game server, so no scripts
  res.sendFile(path.join(dir, name));
});

// ---------- Installed mods, rotation, allowed bikes ----------
const modsDir = () => {
  const d = store.paths.modsDir();
  if (!d) throw new Error('Erst die Spieldateien hochladen');
  return d;
};

// Which mxb-mods page each installed file came from, so players can get the same mod.
const sourcesFile = path.join(store.paths.data, 'sources.json');
const readSources = () => { try { return JSON.parse(fs.readFileSync(sourcesFile, 'utf8')); } catch { return {}; } };

app.get('/api/installed', wrap(() => {
  const cfg = readConfig();
  const allowed = (ini.get(cfg, 'event', 'allowed_bikes') || '').split('/').filter(Boolean);
  const src = readSources();
  const { tracks, bikes } = files.listInstalled(modsDir());
  // Update check against the cached mxb-mods list; refresh it in the background when stale.
  const posts = {};
  for (const kind of ['track', 'bike']) {
    for (const p of mxb.cached(kind, store.paths.cache)) posts[p.link] = p;
    mxb.list(kind, store.paths.cache).catch(() => {});
  }
  for (const m of [...tracks, ...bikes]) {
    const s = src[m.file] || {};
    const post = posts[s.link];
    Object.assign(m, {
      link: s.link || '',
      title: s.title || '',
      image: s.image || post?.image || '',
      update: !!(post?.modified && s.installedAt && new Date(post.modified + 'Z') > new Date(s.installedAt)),
      post: post || null,
    });
  }
  return { tracks, bikes, rotation: ini.getRotation(cfg), allowedBikes: allowed, category: ini.get(cfg, 'event', 'category') || '' };
}));

app.post('/api/rotation', wrap(req => {
  const tracks = (req.body?.tracks || []).map(String);
  const cfg = readConfig();
  ini.setRotation(cfg, tracks);
  writeConfig(cfg);
}));

app.post('/api/bikes/allowed', wrap(req => {
  const cfg = readConfig();
  ini.set(cfg, 'event', 'allowed_bikes', (req.body?.bikes || []).map(String).join('/'));
  if (req.body?.category !== undefined) ini.set(cfg, 'event', 'category', String(req.body.category));
  writeConfig(cfg);
}));

app.delete('/api/mods/:kind', wrap(req => {
  files.removeMod(modsDir(), req.params.kind, req.query.category, req.query.file);
  if (req.params.kind === 'track') dropFromRotation(String(req.query.file || '').replace(/\.pkz$/i, ''));
}));

// A deleted or replaced track must not stay in the rotation (the server would fail to load it).
function dropFromRotation(name, replacement) {
  const cfg = readConfig();
  const rot = ini.getRotation(cfg);
  if (!rot.includes(name)) return;
  ini.setRotation(cfg, replacement ? rot.map(t => (t === name ? replacement : t)) : rot.filter(t => t !== name));
  writeConfig(cfg);
}

app.put('/api/upload/mod', wrap(async req => {
  const kind = req.query.kind === 'bike' ? 'bike' : 'track';
  const file = await receive(req, req.query.name);
  try { return { placed: (await files.installFile(file, kind, req.query.category, modsDir(), store.paths.tmp)).map(p => path.basename(p)) }; }
  finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
}));

// ---------- mxb-mods browser ----------
// The list is the same object until the cache file changes, so it is stringified and gzipped once (~550 KB -> ~70 KB).
app.get('/api/mxb/:kind', async (req, res) => {
  try { await sendJson(req, res, await mxb.list(req.params.kind === 'bike' ? 'bike' : 'track', store.paths.cache), true); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/mxb-details', wrap(req => mxb.details(String(req.query.url || ''))));

// After an update with a new file name: delete the old file of the same mod and keep its rotation slot.
function replaceOldVersions(src, postUrl, placed, kind) {
  const installed = files.listInstalled(modsDir());
  const pool = kind === 'track' ? installed.tracks : installed.bikes;
  for (const [file, s] of Object.entries(src)) {
    if (s.link !== postUrl || placed.includes(file)) continue;
    const old = pool.find(m => m.file === file);
    delete src[file];
    if (!old) continue;
    files.removeMod(modsDir(), kind, old.category, file);
    if (kind === 'track') dropFromRotation(old.name, placed[0]?.replace(/\.pkz$/i, ''));
  }
}

const { jobs, job } = require('./jobs')(broadcast);

app.post('/api/mxb-install', wrap(async req => {
  const { postUrl, url, kind: k, title, image } = req.body || {};
  const types = Array.isArray(req.body?.types) ? req.body.types.map(String) : [];
  const kind = k === 'bike' ? 'bike' : 'track';
  const { links } = await mxb.details(String(postUrl || ''));
  const link = links.find(l => l.url === url);
  if (!link) throw new Error('Link gehört nicht zu dieser Mod-Seite');
  const id = crypto.randomUUID();
  job(id, { id, title: String(title || ''), state: 'lädt', progress: 0 });
  installMod({ postUrl, link, kind, title, image, types }, patch => job(id, patch))
    .then(placed => job(id, { state: 'fertig', placed }))
    .catch(e => job(id, { state: 'fehler', error: e.message }));
  return { id };
}));

// Downloads one mod link, sorts it into mods/ and remembers where it came from. Returns the placed file names.
async function installMod({ postUrl, link, kind, title, image, types }, report = () => {}) {
  let file;
  try {
    let last = 0;
    let lastBytes = 0;
    file = await download(link, store.paths.tmp, (p, bytes = 0) => {
      // Without a known size (no Content-Length) only the byte count moves.
      if (p - last >= 0.02 || p === 1 || bytes - lastBytes >= 2 ** 21) { last = p; lastBytes = bytes; report({ progress: p, bytes }); }
    });
    report({ state: 'entpackt', progress: 1 });
    const placed = (await files.installFile(file, kind, mxb.trackCategory(types), modsDir(), store.paths.tmp)).map(p => path.basename(p));
    const src = readSources();
    replaceOldVersions(src, postUrl, placed, kind);
    for (const f of placed) src[f] = { title: String(title || ''), link: postUrl, image: String(image || ''), installedAt: new Date().toISOString() };
    fs.writeFileSync(sourcesFile, JSON.stringify(src, null, 2));
    return placed;
  } finally {
    if (file) fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
}

// For the one-click setup: the newest motocross track whose server version the panel can download itself.
async function installStarterTrack(onNote) {
  const list = (await mxb.list('track', store.paths.cache)).filter(t => t.types.includes('motocross'));
  for (const t of list.slice(0, 25)) {
    let links;
    try { ({ links } = await mxb.details(t.link)); } catch { continue; }
    const auto = links.filter(l => l.host !== 'other');
    const link = auto.find(l => l.server) || auto[0];
    if (!link) continue;
    onNote(`lädt „${t.title}“ …`);
    try {
      const placed = await installMod({ postUrl: t.link, link, kind: 'track', title: t.title, image: t.image, types: t.types });
      const pkz = placed.find(p => /\.pkz$/i.test(p)) || placed[0];
      if (pkz) return { title: t.title, name: pkz.replace(/\.pkz$/i, '') };
    } catch {} // dead link: try the next track
  }
  throw new Error('Keine Strecke gefunden, die das Panel selbst laden kann. Bitte unter „Mods finden“ eine aussuchen.');
}

const NEEDED_BYTES = 6e9; // unpacked game ~2.4 GB, next to an old copy, plus headroom
app.post('/api/setup/auto', wrap(req => {
  if (jobs.get('setup')?.state === 'lädt') throw new Error('Die Einrichtung läuft schon');
  const name = String(req.body?.name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 40);
  const password = String(req.body?.password ?? '').replace(/[\r\n]/g, ' ').slice(0, 40);
  if (!name) throw new Error('Bitte einen Servernamen eingeben');
  const steps = [
    { key: 'system', name: 'Programme prüfen' },
    { key: 'game', name: 'MX Bikes laden und entpacken' },
    { key: 'wine', name: 'Wine einrichten' },
    { key: 'config', name: 'Einstellungen und Mod-Ordner' },
    { key: 'track', name: 'Erste Strecke installieren' },
    { key: 'port', name: 'Port freigeben' },
    { key: 'start', name: 'Server starten' },
  ];
  const update = patch => job('setup', { id: 'setup', title: 'Einrichtung', steps, ...patch });
  const step = (key, state, note = '') => { Object.assign(steps.find(x => x.key === key), { state, note }); update({}); };
  update({ state: 'lädt', progress: 0, error: '', result: null });

  (async () => {
    const linux = process.platform !== 'win32';
    step('system', 'run');
    const c = game.checks();
    const missing = [['Wine', c.wine], ['Xvfb', c.xvfb], ['bsdtar', c.bsdtar]].filter(([, ok]) => !ok).map(([n]) => n);
    if (missing.length) throw Object.assign(new Error(`Es fehlt: ${missing.join(', ')}. Auf dem Server im Panel-Ordner ausführen: sudo bash install.sh`), { step: 'system' });
    step('system', 'ok');

    step('game', 'run');
    if (c.game) step('game', 'skip', 'schon vorhanden');
    else {
      // leftovers of an install that was cut off (panel restart) would eat the free space checked below
      fs.rmSync(store.paths.defaultGameDir + '-neu', { recursive: true, force: true });
      fs.rmSync(store.paths.defaultGameDir + '-neu.zip', { force: true });
      let free = Infinity;
      try { const st = fs.statfsSync(store.paths.data); free = st.bavail * st.bsize; } catch {}
      if (free < NEEDED_BYTES) throw Object.assign(new Error(`Zu wenig Speicher: ${(free / 1e9).toFixed(1)} GB frei, nötig sind etwa 6 GB`), { step: 'game' });
      let last = 0;
      const version = await withGameLock(async () => {
        let v;
        await installGameFolder(async dest => {
          v = await installGame(dest, (p, bytes) => {
            if (p - last >= 0.01 || p === 1) { last = p; job('setup', { progress: p, bytes }); }
          }, undefined, () => step('game', 'run', 'wird entpackt …'));
        });
        return v;
      }).catch(e => { throw Object.assign(e, { step: 'game' }); });
      store.save({ gameVersion: version });
      step('game', 'ok', version.replace(/^mxbikes-|\.exe$/g, ''));
    }

    step('wine', 'run');
    if (!linux) step('wine', 'skip', 'unter Windows nicht nötig');
    else if (game.checks().winePrefix) step('wine', 'skip', 'schon eingerichtet');
    else { await game.prepareWine().catch(e => { throw Object.assign(e, { step: 'wine' }); }); step('wine', 'ok'); }

    step('config', 'run');
    const cfg = readConfig();
    ini.set(cfg, 'connection', 'name', name);
    ini.set(cfg, 'connection', 'password', password);
    writeConfig(cfg);
    game.configureGame();
    step('config', 'ok');

    step('track', 'run');
    if (ini.getRotation(readConfig()).length) step('track', 'skip', 'schon eine Strecke ausgewählt');
    else {
      try {
        const t = await installStarterTrack(note => step('track', 'run', note));
        const c = readConfig();
        ini.setRotation(c, [t.name]);
        writeConfig(c);
        step('track', 'ok', `„${t.title}“, weitere unter „Mods finden“`);
      } catch (e) { step('track', 'fail', e.message); } // not fatal: the rest still works
    }

    step('port', 'run');
    const port = store.get().gamePort;
    let result = { port, ips: game.checks().ips };
    // The panel targets the Linux server; a Windows PC is only a preview and must not open ports on its router.
    const viaPlayit = require('./playit').gameInfo('mxbikes');
    if (viaPlayit.on) { result = { ...result, upnp: true, external: viaPlayit.ports?.game?.address }; step('port', 'skip', 'läuft über playit.gg'); }
    else if (!linux) step('port', 'skip', 'nur auf dem Linux-Server');
    else try {
      const r = await upnp.openPort(port);
      store.save({ upnp: true });
      result = { ...result, upnp: true, external: r.external, cgnat: r.cgnat };
      step('port', r.cgnat ? 'fail' : 'ok', r.cgnat
        ? `Freigegeben, aber der Anschluss hat keine eigene öffentliche IPv4-Adresse (${r.external}). Von außen kommt so niemand drauf.`
        : `Port ${port} ist freigegeben`);
    } catch (e) {
      step('port', 'fail', e.message);
      result.upnp = false;
    }

    step('start', 'run');
    if (!linux) step('start', 'skip', 'nur auf dem Linux-Server');
    else if (game.status().running) step('start', 'skip', 'läuft schon');
    else if (!ini.getRotation(readConfig()).length) step('start', 'skip', 'erst eine Strecke auswählen');
    else { try { game.start(); step('start', 'ok'); } catch (e) { step('start', 'fail', e.message); } }
    update({ state: 'fertig', progress: 1, result });
  })().catch(e => {
    const s = steps.find(x => x.key === e.step) || steps.find(x => x.state === 'run');
    if (s) { s.state = 'fail'; s.note = e.message; }
    update({ state: 'fehler', error: e.message });
  });
  return { id: 'setup' };
}));

const { GAMES, startGame, reach } = require('./games-routes')(app, { wrap, broadcast, job, jobs, receive });
const playit = require('./playit');
const supervisor = require('./supervisor');
const net = require('net');

// One table of all servers, for crash restarts, autostart and the schedule.
const servers = {
  mxbikes: { name: 'MX Bikes', status: game.status, start: game.start, stop: game.stop, wasStopped: game.wasStopped, events: game.events, push: game.push },
};
for (const g of Object.values(GAMES)) {
  servers[g.id] = { name: g.name, status: g.proc.status, start: () => startGame(g.id), stop: g.stop, wasStopped: g.proc.wasStopped, events: g.proc.events, push: g.proc.push };
}
supervisor.watch(servers);
const known = id => { if (!Object.hasOwn(servers, id)) throw new Error('Unbekanntes Spiel'); return id; };
// ---------- General settings (gear, bottom right) ----------
app.post('/api/settings/password', wrap(async req => {
  const { current = '', next = '' } = req.body || {};
  if (!await verify(String(current), store.get().passwordHash)) throw new Error('Das aktuelle Passwort stimmt nicht');
  if (String(next).length < 6) throw new Error('Das neue Passwort braucht mindestens 6 Zeichen');
  store.save({ passwordHash: hash(String(next)) });
  sessions.keepOnly(cookie(req)); // everyone else logs in again
}));
app.post('/api/settings/logout-others', wrap(req => sessions.keepOnly(cookie(req))));
const resources = require('./resources');
app.get('/api/settings', wrap(() => ({
  cpus: resources.cpus(), totalMb: resources.totalMb(),
  games: Object.entries(servers).map(([id, x]) => ({ id, name: x.name, ...resources.get(id), ram: id !== 'mxbikes' })),
})));
app.post('/api/settings/resources', wrap(req => resources.set(known(String(req.body?.id || '')), req.body || {})));

app.get('/api/g/:id/autostart', wrap(req => supervisor.get(known(req.params.id))));
app.post('/api/g/:id/autostart', wrap(req => supervisor.set(known(req.params.id), req.body || {})));

// ---------- One button per game: install, make reachable, start ----------
app.post('/api/g/:id/auto', wrap(req => {
  const g = GAMES[known(req.params.id)];
  if (!g) throw new Error('Unbekanntes Spiel');
  const id = `auto-${g.id}`;
  if (jobs.get(id)?.state === 'lädt' || jobs.get(`install-${g.id}`)?.state === 'lädt') throw new Error('Läuft schon');
  const steps = [
    { key: 'install', name: `${g.name} installieren` },
    { key: 'reach', name: 'Erreichbar machen' },
    { key: 'start', name: 'Server starten' },
  ];
  const update = patch => job(id, { id, title: `${g.name} einrichten`, steps, ...patch });
  const step = (key, state, note = '') => { Object.assign(steps.find(x => x.key === key), { state, note }); update({}); };
  update({ state: 'lädt', progress: 0, error: '' });
  (async () => {
    const tag = key => e => { throw Object.assign(e, { step: key }); };
    step('install', 'run');
    if (g.checks().missing?.length) throw Object.assign(new Error(`Es fehlt: ${g.checks().missing.join(', ')}`), { step: 'install' });
    if (g.checks().installed) step('install', 'skip', 'schon installiert');
    else {
      // progress only, so jobs.js can throttle the per-chunk ticks (the job already holds id, title, steps)
      const v = await g.install(p => job(id, { progress: p }), t => step('install', 'run', t)).catch(tag('install'));
      step('install', 'ok', v);
    }

    step('reach', 'run');
    let address = '';
    if (process.platform === 'win32') step('reach', 'skip', 'nur auf dem Linux-Server');
    else if (playit.status().linked) {
      try { address = (await reach(g.id, 'playit')).address; step('reach', 'ok', `über playit.gg: ${address}`); }
      catch (e) {
        // e.g. Assetto Corsa without playit Premium: fall back to the router
        const r = await reach(g.id, 'router').catch(() => null);
        step('reach', r ? 'ok' : 'fail', `${e.message}${r ? ' Stattdessen: Router-Freigabe.' : ''}`);
      }
    } else {
      const r = await reach(g.id, 'router').catch(e => ({ error: e.message }));
      step('reach', r.error ? 'fail' : 'ok', r.error ? `${r.error}. Unter „Erreichbarkeit“ playit.gg verbinden oder den Port im Router freigeben.` : 'Port im Router freigegeben');
    }

    step('start', 'run');
    let note = '';
    if (g.autoLineup) { try { note = g.autoLineup(); } catch (e) { tag('start')(e); } }
    if (g.proc.status().running) step('start', 'skip', 'läuft schon');
    else { await startGame(g.id).catch(tag('start')); step('start', 'ok', note); }
    update({ state: 'fertig', progress: 1, address });
  })().catch(e => {
    const st = steps.find(x => x.key === e.step) || steps.find(x => x.state === 'run');
    if (st) { st.state = 'fail'; st.note = e.message; }
    update({ state: 'fehler', error: e.message });
  });
  return { id };
}));

// ---------- Connection check and text to share with friends ----------
const tcpOpen = port => new Promise(resolve => {
  const sock = net.connect({ host: '127.0.0.1', port, timeout: 1500 });
  const done = ok => { sock.destroy(); resolve(ok); };
  sock.on('connect', () => done(true));
  sock.on('error', () => done(false));
  sock.on('timeout', () => done(false));
});

app.get('/api/g/:id/check', wrap(async req => {
  const id = known(req.params.id);
  const checks = [];
  const add = (name, ok, note = '') => checks.push({ name, ok, note });
  const running = servers[id].status().running;
  add('Server läuft', running, running ? '' : 'Erst starten.');

  const info = playit.gameInfo(id);
  let address = '', password = '', hint = '', join = '', needs = '';
  if (id === 'mxbikes') {
    const live = game.liveState();
    if (running) add('Server antwortet', !!live?.connected, live?.connected ? '' : 'Das Live-Timing antwortet nicht. Startet er noch?');
    try { password = ini.get(readConfig(), 'connection', 'password') || ''; } catch {}
    address = info.on ? info.ports?.game?.address : '';
    hint = 'MX Bikes → Multiplayer → Direkt verbinden (oder im Serverbrowser nach dem Namen suchen).';
  } else {
    const g = GAMES[id];
    for (const p of g.routerPorts().filter(p => p.proto === 'tcp')) {
      if (running) add(`Port ${p.port} (TCP) offen`, await tcpOpen(p.port), 'Der Server nimmt auf diesem Port noch keine Verbindungen an.');
    }
    password = String(g.settingsFields().find(x => x.key === 'password')?.value || '');
    address = info.on ? Object.values(info.ports || {})[0]?.address : '';
    hint = g.connectHint(address || null);
    if (g.joinLink && address) join = await g.joinLink(address).catch(() => '');
    if (g.lineup) {
      const l = g.lineup();
      const t = l.tracks.find(x => x.id === l.track);
      const cars = l.cars.filter(c => c.slots).map(c => c.name);
      if (t) needs = `Benötigt werden: Strecke „${t.name}“, Autos: ${cars.join(', ')}`;
    }
  }

  if (info.on) {
    const agentOk = playit.status().agent.running;
    add('playit-Agent läuft', agentOk, agentOk ? '' : 'Den Server einmal stoppen und starten.');
    try {
      const run = await playit.api('/v1/agents/rundata');
      const mine = run.tunnels.filter(t => t.name.startsWith(`panel-${id}-`));
      const off = mine.find(t => t.disabled_reason);
      add('Tunnel bei playit.gg aktiv', mine.length > 0 && !off, off ? `Abgeschaltet: ${off.disabled_reason}` : mine.length ? '' : 'Kein Tunnel gefunden. Unter „Erreichbarkeit“ neu anlegen.');
    } catch (e) { add('Tunnel bei playit.gg aktiv', false, e.message); }
  } else if (process.platform !== 'win32') {
    // Without playit: ask the router for the public address; a private one means CGNAT.
    try {
      const port = id === 'mxbikes' ? store.get().gamePort : GAMES[id].routerPorts()[0].port;
      const r = await upnp.openPort(port, undefined, id === 'minecraft' ? ['TCP'] : ['UDP', 'TCP']);
      add('Portfreigabe im Router', !r.cgnat, r.cgnat ? 'Keine eigene öffentliche IPv4 (CGNAT). Nutzt playit.gg.' : '');
      if (r.external && !r.cgnat) address = `${r.external}:${port}`;
    } catch (e) { add('Portfreigabe im Router', false, `${e.message}. Ist der Port von Hand freigegeben, kann es trotzdem gehen.`); }
  }

  const share = [
    `${servers[id].name}-Server`,
    address ? `Adresse: ${address}` : 'Adresse: (noch keine öffentliche Adresse)',
    password ? `Passwort: ${password}` : '',
    join ? `Beitreten mit Content Manager: ${join}` : '',
    hint,
    needs,
  ].filter(Boolean).join('\n');
  return { checks, share, address, join };
}));

// Game servers run detached; without this a panel restart (systemctl restart) would leave them running orphaned.
let quitting = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (quitting) return;
    quitting = true;
    game.stop();
    for (const g of Object.values(GAMES)) g.stop();
    require('./playit').agent.stop();
    setTimeout(() => process.exit(0), 8000).unref();
    const check = setInterval(() => {
      if (!game.status().running && Object.values(GAMES).every(g => !g.proc.status().running)) process.exit(0);
    }, 300);
    check.unref();
  });
}

const port = Number(process.env.PORT) || store.get().panelPort;
const server = app.listen(port, () => console.log(`Server Management läuft auf http://localhost:${port}`));
schedule.run(servers);
server.requestTimeout = 0; // the game ZIP is several GB; Node's default would cut the upload after 5 minutes
