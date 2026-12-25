// Assetto Corsa via AssettoServer (compujuckel). Content (cfg + cars + track) comes as a Content Manager "Pack".
const fs = require('fs');
const path = require('path');
const net = require('net');
const dgram = require('dgram');
const dns = require('dns');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const store = require('../store');
const ini = require('../ini');
const { extract, move } = require('../files');
const { createProc } = require('../proc');
const resources = require('../resources');

const UA = 'mxb-panel/2.0';
const urls = {
  release: 'https://api.github.com/repos/compujuckel/AssettoServer/releases/latest',
  tag: 'https://api.github.com/repos/compujuckel/AssettoServer/releases/tags/',
  list: 'https://api.github.com/repos/compujuckel/AssettoServer/releases?per_page=100',
  asset: 'assetto-server-linux-x64.tar.gz',
};
const GH = { 'User-Agent': UA, Accept: 'application/vnd.github+json' };
// meta: whole answer of an API call; idle: a download without new data for that long counts as hung.
const limits = { meta: 30000, idle: 90000 };

const base = () => path.join(store.paths.data, 'games', 'assetto');
const dir = () => path.join(base(), 'server');
const cfgPath = f => path.join(dir(), 'cfg', f);
const BIN = 'AssettoServer';
const proc = createProc('Assetto Corsa', { pidFile: path.join(base(), 'server.pid'), looksLike: /AssettoServer/, cwd: dir() });

// Lap times: AssettoServer prints "[18:59:33 INF] Lap completed by NAME, N cuts, laptime 01:23.4567" for every finished lap (SessionManager.OnLapCompleted).
// The panel reads them from the console and keeps the last 500 in laps.json (best time per driver is computed on request).
// Anchored on both ends: a chat message or a player name containing this text must not count as a lap.
const LAP_RE = /^\[\d\d:\d\d:\d\d INF\] Lap completed by (.+), (\d+) cuts?, laptime (?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?\s*$/;
const lapsFile = () => path.join(base(), 'laps.json');
const readLaps = () => { try { const l = JSON.parse(fs.readFileSync(lapsFile(), 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } };
function parseLap(line) {
  const m = String(line).match(LAP_RE);
  if (!m) return null;
  const ms = (((Number(m[3] || 0) * 60 + Number(m[4])) * 60 + Number(m[5])) * 1000) + Math.round(Number(`0.${m[6] || 0}`) * 1000);
  return ms > 0 ? { name: m[1].trim().slice(0, 40), cuts: Number(m[2]), ms, at: Date.now() } : null;
}
proc.events.on('log', line => {
  const lap = parseLap(line);
  if (!lap) return;
  try {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(lapsFile(), JSON.stringify([...readLaps(), lap].slice(-500)));
  } catch (e) { console.error(`Rundenzeit nicht gespeichert: ${e.message}`); }
});
const laps = {
  // best valid (no cuts) lap per driver, fastest first, plus the newest laps
  list() {
    const all = readLaps();
    const best = new Map();
    for (const l of all) if (!l.cuts && (!best.has(l.name) || l.ms < best.get(l.name).ms)) best.set(l.name, l);
    return { best: [...best.values()].sort((a, b) => a.ms - b.ms), last: all.slice(-20).reverse() };
  },
  clear() { fs.rmSync(lapsFile(), { force: true }); },
};

// Small panel state: installed version, last public ports, playit flag, lobby value before playit, rcon port.
function state() {
  try { return JSON.parse(fs.readFileSync(path.join(base(), 'assetto.json'), 'utf8')); } catch { return {}; }
}
function saveState(patch) {
  fs.mkdirSync(base(), { recursive: true });
  const file = path.join(base(), 'assetto.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify({ ...state(), ...patch }, null, 2));
  fs.renameSync(file + '.tmp', file);
}

// Version choice: 'latest' (newest release in the list, prereleases included) or a fixed tag. The panel was tested with v0.0.54.
const TESTED = 'v0.0.54';
const TAG_RE = /^v\d+\.\d+\.\d+(-[\w.]+)?$/;
const RELEASES_TTL = 6 * 3600e3;
const releasesFile = () => path.join(base(), 'releases.json');
const cachedReleases = () => { try { return JSON.parse(fs.readFileSync(releasesFile(), 'utf8')); } catch { return null; } };
let nextTry = 0;

// GitHub release list (first page, newest first) -> [{ tag, pre }] with the Linux download only.
async function refreshReleases() {
  nextTry = Date.now() + 10 * 60e3; // offline: don't ask again on every settings load
  const res = await fetch(urls.list, { headers: GH, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`GitHub nicht erreichbar (${res.status})`);
  const list = (await res.json())
    .filter(r => !r.draft && TAG_RE.test(r.tag_name || '') && (r.assets || []).some(a => a.name === urls.asset))
    .map(r => ({ tag: r.tag_name, pre: !!r.prerelease }));
  fs.mkdirSync(base(), { recursive: true });
  fs.writeFileSync(releasesFile() + '.tmp', JSON.stringify({ at: Date.now(), list }));
  fs.renameSync(releasesFile() + '.tmp', releasesFile());
  return list;
}

// Options for the select: "latest" (newest release, prereleases included), that release, then older stables.
function versionOptions() {
  const cache = cachedReleases();
  if ((!cache || Date.now() - cache.at > RELEASES_TTL) && Date.now() > nextTry) refreshReleases().catch(() => {}); // background refresh; offline keeps the cached list
  const list = cache?.list || [];
  const newest = list[0]?.tag;
  const label = tag => {
    const notes = [tag === newest && 'neueste, empfohlen', tag === TESTED && 'stable'].filter(Boolean);
    return notes.length ? `${tag} (${notes.join(', ')})` : tag;
  };
  const opts = [['latest', `Immer die neueste (empfohlen${newest ? `, zurzeit ${newest}` : ''})`],
    ...list.filter((r, i) => i === 0 || !r.pre).map(r => [r.tag, label(r.tag)])];
  for (const tag of [TESTED, state().wantVersion]) if (tag && !opts.some(([v]) => v === tag)) opts.push([tag, label(tag)]);
  return opts;
}

// Tag that "latest" means right now; '' = list unavailable (install then falls back to GitHub's latest stable).
async function newestTag() {
  const cache = cachedReleases();
  if (cache && Date.now() - cache.at <= RELEASES_TTL) return cache.list[0]?.tag || '';
  try { return (await refreshReleases())[0]?.tag || ''; } catch { return cache?.list[0]?.tag || ''; }
}

// Returns the value for state.wantVersion ('' = latest).
function checkVersion(v) {
  v = String(v).trim();
  if (v !== 'latest' && (!TAG_RE.test(v) || !versionOptions().some(([o]) => o === v))) throw new Error('Unbekannte AssettoServer-Version');
  return v === 'latest' ? '' : v;
}

// server_cfg.ini is written by CM as ANSI: read/write latin1 and only touch the keys we change.
const readCfg = () => { try { return fs.readFileSync(cfgPath('server_cfg.ini'), 'latin1'); } catch { return null; } };
const NO_CFG = 'Wähl zuerst unter „Autos & Strecken“ eine Strecke und Autos aus oder lade ein Content-Manager-Paket hoch.';
function patchCfg(changes) { // changes: [[section, key, value]]
  const text = readCfg();
  if (text == null) throw new Error(NO_CFG);
  let out = text;
  for (const [s, k, v] of changes) out = ini.patch(out, s, k, v);
  if (out !== text) fs.writeFileSync(cfgPath('server_cfg.ini'), Buffer.from(out, 'latin1'));
}
const cfgGet = (parsed, s, k) => ini.get(parsed, s, k);
const parsedCfg = () => { const t = readCfg(); return t == null ? null : ini.parse(t); };
const hasSection = (parsed, s) => parsed.some(x => x.name.toLowerCase() === s.toLowerCase());

function ports() {
  const c = parsedCfg() || [];
  const n = (k, d) => Number(cfgGet(c, 'SERVER', k)) || d;
  return { udp: n('UDP_PORT', 9600), tcp: n('TCP_PORT', 9600), http: n('HTTP_PORT', 8081) };
}

// RCON listens on all interfaces; keep it off the game ports.
function rconPort() {
  const p = ports();
  let port = state().rconPort || 9690;
  while ([p.udp, p.tcp, p.http].includes(port)) port++;
  return port;
}

function checks() {
  const installed = fs.existsSync(path.join(dir(), BIN));
  return {
    installed,
    version: installed ? state().version || '' : '',
    wanted: state().wantVersion || 'latest',
    missing: process.platform === 'linux' ? [] : ['Linux (Assetto Corsa läuft im Panel nur auf dem Linux-Server)'],
  };
}

// Hint for newer versions from the cached release list (refreshes in the background, never throws).
function updateHint() {
  const cache = cachedReleases();
  if ((!cache || Date.now() - cache.at > RELEASES_TTL) && Date.now() > nextTry) refreshReleases().catch(() => {}); // background refresh; offline keeps the cached list
  const have = state().version || '';
  const list = cache?.list || [];
  const top = list[0], stable = list.find(r => !r.pre);
  const out = { have, latest: top?.tag || '', newer: false, note: '' };
  const num = t => String(t).replace(/^v/, '').split('-')[0].split('.').map(Number);
  const gt = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  if (!have || !top || !gt(top.tag, have)) return out;
  out.newer = true;
  const how = 'Unter „Einstellungen“ → AssettoServer-Version wählen und auf „Aktualisieren“ klicken.';
  out.note = top.pre
    ? `Neuere Vorabversion verfügbar: ${top.tag} (installiert: ${have}).${stable && stable.tag !== top.tag && gt(stable.tag, have) ? ` Neueste stabile Version: ${stable.tag}.` : ''} ${how}`
    : `Neuere Version verfügbar: ${top.tag} (installiert: ${have}). ${how}`;
  return out;
}

let installing = false; // start() must not run while the server files are being replaced
let uploading = false; // nor while a pack or mod is being unpacked
async function install(...args) {
  if (installing) throw new Error('Läuft schon');
  if (starting) throw new Error('Der Server startet gerade, bitte kurz warten');
  if (uploading) throw new Error('Gerade läuft ein Upload, bitte kurz warten');
  installing = true;
  try { return await installFiles(...args); } finally { installing = false; }
}

async function installFiles(onProgress = () => {}, onStep = () => {}) {
  onStep('Suche AssettoServer-Version …');
  const want = state().wantVersion || await newestTag();
  if (want && !TAG_RE.test(want)) throw new Error('Unbekannte AssettoServer-Version');
  if (!want) {
    onStep('Versionsliste nicht erreichbar, nehme die neueste stabile Version …');
    console.warn('[assetto] Release-Liste nicht erreichbar, Fallback auf releases/latest');
  }
  let rel;
  try {
    const res = await fetch(want ? urls.tag + want : urls.release, { headers: GH, signal: AbortSignal.timeout(limits.meta) });
    if (!res.ok) throw new Error(res.status === 404 ? `AssettoServer ${want} gibt es auf GitHub nicht` : `GitHub nicht erreichbar (${res.status})`);
    rel = await res.json();
  } catch (e) {
    throw e.name === 'TimeoutError' ? new Error('GitHub antwortet nicht, bitte noch mal versuchen') : e;
  }
  const asset = (rel.assets || []).find(a => a.name === urls.asset);
  if (!asset) throw new Error('AssettoServer-Download für Linux nicht gefunden');
  if (rel.tag_name && rel.tag_name === state().version && fs.existsSync(path.join(dir(), BIN))) {
    onProgress(1, 0);
    return rel.tag_name;
  }

  onStep(`Lade AssettoServer ${rel.tag_name} …`);
  fs.mkdirSync(dir(), { recursive: true });
  const archive = path.join(base(), 'assetto-server.tar.gz');
  const tmp = path.join(base(), 'unpack');
  let releaseFiles, done = 0;
  try {
    // a connection that hangs without closing would never end: abort when no data comes for limits.idle ms
    const ac = new AbortController();
    let idle;
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(), limits.idle); };
    kick();
    try {
      if (!downloadAllowed(asset.browser_download_url)) throw new Error('Die Download-Adresse gehört nicht zu GitHub. Das Panel lädt sie nicht.');
      const dl = await fetch(asset.browser_download_url, { headers: { 'User-Agent': UA }, signal: ac.signal });
      if (!dl.ok || !dl.body) throw new Error(`Download fehlgeschlagen (${dl.status})`);
      const total = Number(dl.headers.get('content-length')) || asset.size || 0;
      const body = Readable.fromWeb(dl.body);
      const sum = crypto.createHash('sha256');
      body.on('data', c => { kick(); done += c.length; sum.update(c); onProgress(total ? done / total : 0, done); });
      await pipeline(body, fs.createWriteStream(archive));
      // GitHub shows a SHA-256 for release files (not for every release): when there is one it must match
      const want = /^sha256:([0-9a-f]{64})$/.exec(asset.digest || '')?.[1];
      if (want && want !== sum.digest('hex')) throw new Error('Prüfsumme des Downloads stimmt nicht mit der von GitHub überein. Bitte noch mal versuchen.');
    } catch (e) {
      throw ac.signal.aborted ? new Error('Download hängt, bitte noch mal versuchen') : e;
    } finally { clearTimeout(idle); }
    onStep('Entpacke …');
    fs.rmSync(tmp, { recursive: true, force: true });
    await extract(archive, tmp, { links: 'inside' });
    if (!fs.existsSync(path.join(tmp, BIN))) throw new Error('Im Download fehlt das AssettoServer-Programm');
    // The release has no cfg/ or content/, so the user's pack survives; plugins/ etc. are replaced.
    releaseFiles = fs.readdirSync(tmp).filter(e => !['cfg', 'content'].includes(e.toLowerCase()));
    // Top-level files of the previous release that this one no longer has (only those: the rest may be the pack's).
    for (const old of state().releaseFiles || []) {
      if (!releaseFiles.includes(old) && old === path.basename(old) && !['cfg', 'content', '.', '..'].includes(old.toLowerCase())) {
        fs.rmSync(path.join(dir(), old), { recursive: true, force: true });
      }
    }
    for (const e of releaseFiles) move(path.join(tmp, e), path.join(dir(), e));
    if (process.platform !== 'win32') fs.chmodSync(path.join(dir(), BIN), 0o755);
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  saveState({ version: rel.tag_name || '', releaseFiles });
  onProgress(1, done);
  return rel.tag_name || '';
}

// Release files come from github.com (they are served from its own download hosts); tests use a local server.
function downloadAllowed(url) {
  try {
    const u = new URL(url);
    const ok = h => h === 'github.com' || h.endsWith('.githubusercontent.com');
    return (u.protocol === 'https:' && ok(u.hostname)) || u.origin === new URL(urls.release).origin;
  } catch { return false; }
}

// RconPort lives in cfg/extra_cfg.yml (AssettoServer writes a full default file if it is missing).
const readExtra = () => { try { return fs.readFileSync(cfgPath('extra_cfg.yml'), 'utf8'); } catch { return ''; } }; // no file: empty text
function writeExtra(key, value) {
  const text = readExtra();
  const re = new RegExp(`^${key}:.*$`, 'm');
  const line = `${key}: ${value}`;
  const out = re.test(text) ? text.replace(re, line) : text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n';
  if (out !== text) fs.writeFileSync(cfgPath('extra_cfg.yml'), out);
}

// The playit agent closes a TCP connection after 60 s without data in either direction, without logging it.
// While driving, Assetto uses UDP only, so everybody was dropped at once. Without WeatherFX, AssettoServer sends the
// sun angle over TCP every second, which keeps the connection busy. The old value comes back when playit is off;
// it stands in a comment on the same line ("-": there was no such line), so it travels with config backups.
function keepTcpBusy() {
  const text = readExtra();
  if (state().playit) {
    const cur = text.match(/^EnableWeatherFx:[ \t]*(\w+)/m)?.[1];
    if (cur !== 'false') writeExtra('EnableWeatherFx', `false # Panel, vor playit: ${cur || '-'}`);
    return;
  }
  const out = text.replace(/^EnableWeatherFx: false # Panel, vor playit: (\S+)(\r?\n|$)/m, (m, old, nl) => (old === '-' ? '' : `EnableWeatherFx: ${old}${nl}`));
  if (out !== text) fs.writeFileSync(cfgPath('extra_cfg.yml'), out);
}

// A port that something else already listens on (usually an old AssettoServer that is still running): the server would
// crash with "address already in use" and the panel would only say "beendet". Only EADDRINUSE counts; other errors are left to the server.
const canBind = (port, proto) => new Promise(resolve => {
  const sock = proto === 'udp' ? dgram.createSocket('udp4') : net.createServer();
  sock.once('error', e => resolve(e.code !== 'EADDRINUSE'));
  const done = () => sock.close(() => resolve(true));
  proto === 'udp' ? sock.bind(port, done) : sock.listen(port, done);
});
async function busyPorts(p) {
  const wanted = [['udp', p.udp], ['tcp', p.tcp], ['tcp', p.http]].filter(([proto, port], i, a) => a.findIndex(x => x[0] === proto && x[1] === port) === i);
  return (await Promise.all(wanted.map(async ([proto, port]) => (await canBind(port, proto) ? null : { proto, port })))).filter(Boolean);
}

let starting = false, abortStart = false;
function start() {
  if (installing) throw new Error('Gerade wird installiert, bitte kurz warten');
  if (uploading) throw new Error('Gerade läuft ein Upload, bitte kurz warten');
  if (process.platform !== 'linux') throw new Error('Assetto Corsa läuft im Panel nur auf dem Linux-Server');
  if (!checks().installed) throw new Error('AssettoServer ist noch nicht installiert');
  const c = parsedCfg();
  if (!c || !fs.existsSync(cfgPath('entry_list.ini'))) throw new Error(NO_CFG);
  if (proc.status().running || starting) throw new Error('Assetto Corsa läuft bereits');
  starting = true;
  abortStart = false;
  return busyPorts(ports()).then(async busy => {
    if (busy.length) throw new Error(`${busy.map(b => `Port ${b.port} (${b.proto.toUpperCase()})`).join(' und ')} ${busy.length > 1 ? 'sind' : 'ist'} belegt. Läuft noch ein alter AssettoServer oder ein anderes Programm? Auf dem Server siehst du es mit: sudo ss -tulpn | grep ${busy[0].port}`);
    // RCON is not a game port, but the same crash happens when something else holds it: take the next free one
    let rp = rconPort();
    const p = ports(), game = [p.udp, p.tcp, p.http];
    for (let i = 0; i < 20 && (game.includes(rp) || !(await canBind(rp, 'tcp'))); i++) rp++;
    if (abortStart) throw new Error('Start abgebrochen (Stopp während der Portprüfung)'); // not a silent return: the caller would report a successful start
    if (installing) throw new Error('Gerade wird installiert, bitte kurz warten');
    launch(c, rp);
  }).finally(() => { starting = false; });
}

function launch(c, rp = rconPort()) {
  // RCON authenticates with ADMIN_PASSWORD: an empty one would let anyone in.
  if (!cfgGet(c, 'SERVER', 'ADMIN_PASSWORD')) {
    const pw = crypto.randomBytes(9).toString('base64url');
    patchCfg([['SERVER', 'ADMIN_PASSWORD', pw]]);
    proc.push('[Panel] Admin-Passwort war leer und wurde gesetzt (siehe Einstellungen).'); // never into the log: it goes out through the API and SSE
  }
  saveState({ rconPort: rp });
  writeExtra('RconPort', rp);
  keepTcpBusy();
  const { ramMb } = resources.get('assetto');
  proc.start(...resources.wrap('assetto', path.join(dir(), BIN), [], proc.push), {
    cwd: dir(),
    env: {
      ...DOTNET_TUNING, ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1',
      ...(ramMb ? { DOTNET_GCHeapHardLimit: '0x' + (ramMb * 1048576).toString(16) } : {}),
    },
  });
}

// DOTNET_TUNING ({} turns it off; the panel's own environment wins): workstation GC without the extra background GC
// thread and no PGO instrumentation overhead, for a small server on few cores. Unmeasured, see docs/laufzeit.md.
const DOTNET_TUNING = { DOTNET_gcServer: '0', DOTNET_gcConcurrent: '0', DOTNET_TieredPGO: '0' };

const stop = () => { if (starting) abortStart = true; return proc.stop(); };

// Minimal Source RCON client as AssettoServer speaks it: int32 LE size, int32 id, int32 type, ASCII body, \0\0.
// Successful commands often send no reply, so a quiet server resolves after `wait` ms.
function rcon(port, password, cmd, { wait = 2000, host = '127.0.0.1' } = {}) {
  const packet = (id, type, body) => {
    const b = Buffer.from(body, 'ascii');
    const buf = Buffer.alloc(14 + b.length);
    buf.writeInt32LE(10 + b.length, 0);
    buf.writeInt32LE(id, 4);
    buf.writeInt32LE(type, 8);
    b.copy(buf, 12);
    return buf;
  };
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host);
    let buf = Buffer.alloc(0), authed = false, timer = null;
    const finish = (err, val) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(val); };
    const arm = (ms, fn) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
    arm(5000, () => finish(new Error('RCON antwortet nicht')));
    sock.on('connect', () => sock.write(packet(1, 3, password)));
    sock.on('error', e => finish(new Error(`RCON nicht erreichbar: ${e.message}`)));
    sock.on('close', () => finish(authed ? null : new Error('RCON: Verbindung abgelehnt (Admin-Passwort?)'), ''));
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const size = buf.readInt32LE(0);
        if (size < 10) return finish(new Error('RCON: ungültiges Paket')); // a size below the header would loop forever
        const id = buf.readInt32LE(4), type = buf.readInt32LE(8);
        const body = buf.subarray(12, 4 + size).toString('ascii').replace(/\0+$/, '').trim();
        buf = buf.subarray(4 + size);
        if (!authed) {
          if (type === 0 && !body) continue; // Source RCON sends an empty RESPONSE_VALUE before the auth reply
          if (type !== 2 || id === -1) return finish(new Error('RCON: Admin-Passwort falsch'));
          authed = true;
          sock.write(packet(2, 2, cmd));
          arm(wait, () => finish(null, ''));
        } else if (type === 0) return finish(null, body);
      }
    });
  });
}

async function command(text) {
  if (!proc.status().running) throw new Error('Assetto Corsa läuft nicht');
  const cmd = String(text || '').trim().replace(/^\//, '');
  if (!cmd) return '';
  proc.push(`> /${cmd}`);
  const reply = await rcon(state().rconPort || rconPort(), cfgGet(parsedCfg() || [], 'SERVER', 'ADMIN_PASSWORD') || '', cmd);
  if (reply) reply.split(/\r?\n/).filter(Boolean).forEach(l => proc.push(l));
  return reply;
}

// AssettoServer HttpController: /JSON{guid}, first char dropped; Cars[] with DriverName, Model, IsConnected.
async function fetchPlayers(port, withSlot) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/JSON|0`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return [];
    const data = await res.json();
    const cars = data?.Cars || data?.cars || [];
    return Array.isArray(cars)
      ? cars.map((c, slot) => ({ c, slot })) // the position in the list is the session id that console commands take
        .filter(({ c }) => c && (c.IsConnected ?? c.isConnected) && (c.DriverName ?? c.driverName))
        .map(({ c, slot }) => ({ name: c.DriverName ?? c.driverName, car: c.Model ?? c.model ?? '', ...(withSlot ? { slot } : {}) }))
      : [];
  } catch { return []; }
}

// "whois <id>" answers with the ping, and with the IP, which goes no further (so not command(): that logs the reply).
async function pingsOf(httpPort, ask) {
  const out = [];
  for (const p of await fetchPlayers(httpPort, true)) {
    const ms = String(await ask(`whois ${p.slot}`).catch(() => '')).match(/^Ping: (\d+)ms/m)?.[1];
    out.push({ name: p.name, ms: ms ? Number(ms) : null });
  }
  return out;
}
const pings = () => !proc.status().running ? Promise.resolve([])
  : pingsOf(ports().http, cmd => rcon(state().rconPort || rconPort(), cfgGet(parsedCfg() || [], 'SERVER', 'ADMIN_PASSWORD') || '', cmd));

async function players() {
  if (!proc.status().running) return [];
  return fetchPlayers(ports().http);
}

function entryCars() {
  try {
    const e = ini.parse(fs.readFileSync(cfgPath('entry_list.ini'), 'latin1'));
    return e.filter(s => /^CAR_\d+$/i.test(s.name)).map(s => ini.get([s], s.name, 'MODEL')).filter(Boolean);
  } catch { return []; }
}

const SESSIONS = [['PRACTICE', 'Training'], ['QUALIFY', 'Qualifying'], ['RACE', 'Rennen']];

function versionField() {
  const { version, wanted } = checks();
  const target = wanted === 'latest' ? cachedReleases()?.list[0]?.tag : wanted;
  const differs = !!target && target !== version;
  return { key: 'version', label: 'AssettoServer-Version', type: 'select', value: wanted, options: versionOptions(),
    hint: `Installiert: ${version || '–'}.${differs ? ' Zum Wechseln den Server stoppen und unter „Übersicht“ auf „Aktualisieren“ klicken.' : ''}` };
}

function settingsFields() {
  const c = parsedCfg();
  if (!c) return [versionField()];
  const g = k => cfgGet(c, 'SERVER', k) ?? '';
  const cars = entryCars();
  const layout = g('CONFIG_TRACK');
  const fields = [
    versionField(),
    { key: 'name', label: 'Servername', type: 'text', value: g('NAME') },
    { key: 'password', label: 'Passwort zum Beitreten', type: 'text', value: g('PASSWORD'), hint: 'Leer = offen für alle' },
    { key: 'adminPassword', label: 'Admin-Passwort', type: 'text', value: g('ADMIN_PASSWORD'), hint: 'Im Spiel: /admin <Passwort>. Das Panel braucht es auch (RCON). Leer = wird beim Start erzeugt. Keine Umlaute oder Akzente' },
    { key: 'maxClients', label: 'Max. Spieler', type: 'number', value: g('MAX_CLIENTS'),
      hint: `Die Plätze bestimmt die entry_list.ini (${cars.length} Autos). Strecke: ${g('TRACK')}${layout ? ` (${layout})` : ''}. Autos: ${[...new Set(cars)].join(', ') || '–'}` },
  ];
  for (const [sec, label] of SESSIONS.slice(0, 2)) {
    if (hasSection(c, sec)) fields.push({ key: `${sec.toLowerCase()}Time`, label: `${label} (Minuten)`, type: 'number', value: cfgGet(c, sec, 'TIME') ?? '' });
  }
  if (hasSection(c, 'RACE')) {
    const timed = Number(cfgGet(c, 'RACE', 'LAPS') || 0) === 0 && Number(cfgGet(c, 'RACE', 'TIME') || 0) > 0;
    fields.push(timed
      ? { key: 'raceTime', label: 'Rennen (Minuten)', type: 'number', value: cfgGet(c, 'RACE', 'TIME') }
      : { key: 'raceLaps', label: 'Rennen (Runden)', type: 'number', value: cfgGet(c, 'RACE', 'LAPS') ?? '' });
  }
  const opts = (...o) => o.map((label, i) => [String(i), label]);
  fields.push(
    { key: 'abs', label: 'ABS', type: 'select', value: g('ABS_ALLOWED'), options: opts('Aus', 'Wie im echten Auto', 'Bei allen Autos') },
    { key: 'tc', label: 'Traktionskontrolle', type: 'select', value: g('TC_ALLOWED'), options: opts('Aus', 'Wie im echten Auto', 'Bei allen Autos') },
    { key: 'stability', label: 'Stabilitätskontrolle erlauben', type: 'check', value: g('STABILITY_ALLOWED') === '1' },
    { key: 'autoclutch', label: 'Automatische Kupplung erlauben', type: 'check', value: g('AUTOCLUTCH_ALLOWED') === '1' },
    { key: 'damage', label: 'Schaden (%)', type: 'number', value: g('DAMAGE_MULTIPLIER'), hint: '0 = kein Schaden' },
    { key: 'fuel', label: 'Spritverbrauch (%)', type: 'number', value: g('FUEL_RATE'), hint: '0 = kein Verbrauch' },
    { key: 'tyres', label: 'Reifenabnutzung (%)', type: 'number', value: g('TYRE_WEAR_RATE') },
  );
  if (hasSection(c, 'WEATHER_0')) {
    fields.push(
      { key: 'weather', label: 'Wetter', type: 'select', value: weatherNow(c), options: weatherOptions(c) },
      { key: 'ambient', label: 'Lufttemperatur (°C)', type: 'number', value: cfgGet(c, 'WEATHER_0', 'BASE_TEMPERATURE_AMBIENT') ?? '' },
    );
  }
  return fields;
}

// Kunos weather presets (folder names under content/weather)
const WEATHER = [['3_clear', 'Klar'], ['4_mid_clear', 'Leicht bewölkt'], ['5_light_clouds', 'Wolken'], ['6_mid_clouds', 'Bewölkt'], ['7_heavy_clouds', 'Stark bewölkt'], ['1_heavy_fog', 'Nebel']];

const weatherNow = c => cfgGet(c, 'WEATHER_0', 'GRAPHICS') ?? '';
// A pack's own weather (e.g. from CSP) stays selectable, so saving the form doesn't replace it.
const weatherOptions = c => (WEATHER.some(([v]) => v === weatherNow(c)) ? WEATHER : [[weatherNow(c), weatherNow(c)], ...WEATHER]);

function saveSettings(values = {}) {
  if (uploading) throw new Error('Gerade läuft ein Upload, bitte kurz warten'); // it copies cfg/ in the background
  // saved only after every other field passed, so a rejected form changes nothing
  const want = values.version !== undefined ? checkVersion(values.version) : undefined;
  const saveVersion = () => { if (want !== undefined) saveState({ wantVersion: want }); };
  const c = parsedCfg();
  if (!c && Object.keys(values).every(k => k === 'version')) return saveVersion();
  if (!c) throw new Error(NO_CFG);
  const changes = [];
  // AssettoServer reads server_cfg.ini as ASCII (ini-parser default), so anything else would arrive as "?".
  const UML = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };
  const text = (key, iniKey, label, required) => {
    if (values[key] === undefined) return;
    let v = String(values[key]).trim();
    if (/[\r\n]/.test(v)) throw new Error('Zeilenumbrüche sind nicht erlaubt');
    if (key === 'name') v = v.replace(/[äöüÄÖÜß]/g, ch => UML[ch]);
    if (/[^\x20-\x7e]/.test(v)) throw new Error(`${label}: nur einfache Zeichen ohne Umlaute/Akzente erlaubt`);
    if (required && !v) throw new Error(`${label} darf nicht leer sein`);
    if (key === 'name' && /x:\w+$/.test(v)) throw new Error('Der Servername darf nicht auf „x:…“ enden');
    changes.push(['SERVER', iniKey, v]);
  };
  const num = (key, sec, iniKey, label, min, max) => {
    if (values[key] === undefined || values[key] === '') return;
    if (String(values[key]).trim() === (cfgGet(c, sec, iniKey) ?? '')) return; // unchanged: don't re-validate the pack's own value
    const n = Number(values[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label}: ${min}–${max} erlaubt`);
    if (sec !== 'SERVER' && !hasSection(c, sec)) return; // ini.patch would add the session
    changes.push([sec, iniKey, n]);
  };
  text('name', 'NAME', 'Servername', true);
  text('password', 'PASSWORD', 'Passwort');
  text('adminPassword', 'ADMIN_PASSWORD', 'Admin-Passwort');
  const slots = entryCars().length;
  num('maxClients', 'SERVER', 'MAX_CLIENTS', 'Max. Spieler', 1, slots || 128);
  num('practiceTime', 'PRACTICE', 'TIME', 'Training (Minuten)', 1, 1440);
  num('qualifyTime', 'QUALIFY', 'TIME', 'Qualifying (Minuten)', 1, 1440);
  num('raceLaps', 'RACE', 'LAPS', 'Rennen (Runden)', 1, 999);
  num('raceTime', 'RACE', 'TIME', 'Rennen (Minuten)', 1, 1440);
  num('abs', 'SERVER', 'ABS_ALLOWED', 'ABS', 0, 2);
  num('tc', 'SERVER', 'TC_ALLOWED', 'Traktionskontrolle', 0, 2);
  for (const [key, iniKey] of [['stability', 'STABILITY_ALLOWED'], ['autoclutch', 'AUTOCLUTCH_ALLOWED']]) {
    if (values[key] !== undefined) changes.push(['SERVER', iniKey, /^(true|1|on)$/i.test(String(values[key])) ? 1 : 0]);
  }
  num('damage', 'SERVER', 'DAMAGE_MULTIPLIER', 'Schaden', 0, 100);
  num('fuel', 'SERVER', 'FUEL_RATE', 'Spritverbrauch', 0, 500);
  num('tyres', 'SERVER', 'TYRE_WEAR_RATE', 'Reifenabnutzung', 0, 500);
  num('ambient', 'WEATHER_0', 'BASE_TEMPERATURE_AMBIENT', 'Lufttemperatur', -10, 45);
  if (values.weather !== undefined && hasSection(c, 'WEATHER_0')) {
    if (!weatherOptions(c).some(([v]) => v === values.weather)) throw new Error('Unbekanntes Wetter');
    changes.push(['WEATHER_0', 'GRAPHICS', values.weather]);
  }
  patchCfg(changes);
  saveVersion();
}

// One tunnel with two ports: game = port, HTTP (Content Manager) = port + 1. Two tunnels get different IPs, and the join link has only one.
const tunnels = () => [
  { key: 'game', label: 'Spiel (UDP+TCP) und HTTP (Content Manager)', portType: 'both', portCount: 2, extra: { http: 1 }, tunnelType: null, localPort: null, premium: true },
];

const validPort = p => Number.isInteger(Number(p)) && Number(p) > 0 && Number(p) < 65536;

// The cfg's own ports, written back when playit is switched off (router mode, playit reset).
const DEFAULT_PORTS = { udp: 9600, tcp: 9600, http: 8081 };

function applyPublicPorts(p = {}) {
  const st = state();
  // remember the cfg's own ports once; a stale publicPorts from an older panel means the cfg already holds playit's
  if (!st.ownPorts) saveState({ ownPorts: st.publicPorts ? DEFAULT_PORTS : ports() });
  const changes = [];
  if (p.game != null) {
    if (!validPort(p.game)) throw new Error('Ungültiger Port');
    changes.push(['SERVER', 'UDP_PORT', Number(p.game)], ['SERVER', 'TCP_PORT', Number(p.game)]);
  }
  if (p.http != null) {
    if (!validPort(p.http)) throw new Error('Ungültiger Port');
    changes.push(['SERVER', 'HTTP_PORT', Number(p.http)]);
  }
  saveState({ publicPorts: { ...state().publicPorts, ...p } });
  // every port playit ever gave out: a backup that holds one was made with playit on
  if (p.game != null) saveState({ playitPorts: [...new Set([...(state().playitPorts || []), Number(p.game)])] });
  if (readCfg() != null) patchCfg(changes);
}

// Lobby registration would announce the server's own (unreachable) IP, so it is off while playit is used.
// Off: the server's own ports come back and playit's are forgotten, so a new pack doesn't get them again.
function usePlayit(on) {
  const st = state();
  saveState(on ? { playit: true } : { playit: false, publicPorts: undefined, ownPorts: undefined });
  const c = parsedCfg();
  if (!c) return;
  if (on) {
    const cur = cfgGet(c, 'SERVER', 'REGISTER_TO_LOBBY');
    if (!st.playit && cur != null) saveState({ lobbyBefore: cur });
    patchCfg([['SERVER', 'REGISTER_TO_LOBBY', 0]]);
    return;
  }
  const changes = [];
  if (st.playit) changes.push(['SERVER', 'REGISTER_TO_LOBBY', st.lobbyBefore ?? 1]);
  const own = st.ownPorts || (st.publicPorts && DEFAULT_PORTS);
  if (own) changes.push(['SERVER', 'UDP_PORT', own.udp], ['SERVER', 'TCP_PORT', own.tcp], ['SERVER', 'HTTP_PORT', own.http]);
  if (changes.length) patchCfg(changes);
}

function routerPorts() {
  const p = ports();
  return [{ proto: 'udp', port: p.udp }, { proto: 'tcp', port: p.tcp }, { proto: 'tcp', port: p.http }];
}

const splitHost = address => String(address).replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
const shareLink = (ip, http) => `https://acstuff.club/s/q:race/online/join?ip=${ip}&httpPort=${http}`;

// Sync one-liner; the share link needs a numeric IP, so for host names it is left to joinLink().
function connectHint(address) {
  if (!address) return 'Noch keine öffentliche Adresse: richte den Tunnel ein oder gib die Ports im Router frei.';
  const host = splitHost(address);
  const http = ports().http;
  const link = net.isIPv4(host) ? ` Oder per Link: ${shareLink(host, http)}` : '';
  return `In Content Manager unter Online → „Server hinzufügen“ ${host}:${http} eingeben (HTTP-Port ${http}).${link}`;
}

// Async: resolves a host name to an IPv4 address for the acstuff.club join link; '' if not possible.
async function joinLink(address) {
  if (!address) return '';
  let host = splitHost(address);
  try { if (!net.isIPv4(host)) host = (await dns.promises.lookup(host, { family: 4 })).address; } catch { return ''; }
  return shareLink(host, ports().http);
}

// ---- content: Content Manager pack ----

const safeId = name => {
  if (!name || name !== path.basename(name) || name.startsWith('.')) throw new Error('Ungültiger Name');
  return name;
};

const subdirs = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('__MACOSX')).map(e => e.name).sort(); } catch { return []; } };
const contentDir = (sub, id = '') => path.join(dir(), 'content', sub, id);
const ls = sub => subdirs(contentDir(sub));

// ui_car.json / ui_track.json are often sloppy JSON (trailing commas, raw tabs/newlines in strings).
const names = new Map(); // file -> { key, name }: every page asks for all of them, parse each only once per change
function uiName(file) {
  let key;
  try { const s = fs.statSync(file); key = `${s.mtimeMs}/${s.size}`; } catch { return ''; }
  if (names.get(file)?.key !== key) names.set(file, { key, name: readName(file) });
  return names.get(file).name;
}
function readName(file) {
  let t;
  try { t = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; }
  try { return String(JSON.parse(t.replace(/[\r\n\t]+/g, ' ').replace(/,\s*([}\]])/g, '$1')).name || '').trim(); } catch {} // not readable: no name
  return (t.match(/"name"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] || '').trim();
}
const carName = id => uiName(path.join(contentDir('cars', id), 'ui', 'ui_car.json')) || id;
// Tracks with layouts only have ui/<layout>/ui_track.json: take the first one, minus the layout part.
const trackName = id => {
  const ui = path.join(contentDir('tracks', id), 'ui');
  const own = uiName(path.join(ui, 'ui_track.json'));
  if (own) return own;
  const first = subdirs(ui).map(l => uiName(path.join(ui, l, 'ui_track.json'))).find(Boolean);
  return first ? first.replace(/\s+(GP|Sprint|Nordschleife|Layout.*|Full|Short|Long)$/i, '') : id;
};

// Pit boxes of a track (layout), 0 if unknown. A slot beyond the last box has no spawn point: that driver falls through the map.
const pitboxes = (id, layout) => {
  try { return Number(fs.readFileSync(path.join(contentDir('tracks', id), 'ui', layout, 'ui_track.json'), 'utf8').match(/"pitboxes"\s*:\s*"?\s*(\d+)/)?.[1] || 0); } catch { return 0; }
};

// Content Manager packs for CSP write TRACK=csp/<version>/../<track>: the folder is the part after the last "../".
const trackId = t => String(t || '').split('../').pop();
const activeTrack = () => trackId(cfgGet(parsedCfg() || [], 'SERVER', 'TRACK'));

function list() {
  const used = new Set(entryCars().map(m => m.toLowerCase()));
  const track = activeTrack().toLowerCase();
  return [
    ...ls('tracks').map(n => ({ id: `track:${n}`, name: trackName(n), detail: n.toLowerCase() === track ? 'Strecke · aktiv' : 'Strecke' })),
    ...ls('cars').map(n => ({ id: `car:${n}`, name: carName(n), detail: used.has(n.toLowerCase()) ? 'Auto · in der Startliste' : 'Auto' })),
  ];
}

function remove(id) {
  const m = String(id).match(/^(car|track):(.+)$/);
  if (!m) throw new Error('Ungültiger Name');
  if (m[1] === 'track' && m[2].toLowerCase() === activeTrack().toLowerCase()) {
    throw new Error('Auf dieser Strecke fährt gerade das Rennen. Wähl unter „Rennen“ erst eine andere Strecke, dann kannst du sie löschen.');
  }
  if (m[1] === 'car' && entryCars().some(c => c.toLowerCase() === m[2].toLowerCase())) {
    throw new Error('Dieses Auto steht in der Startliste. Nimm es unter „Rennen“ erst heraus, dann kannst du es löschen.');
  }
  if (proc.status().running) throw new Error('Stopp erst den Server, dann kannst du Inhalte löschen.');
  fs.rmSync(path.join(dir(), 'content', m[1] === 'car' ? 'cars' : 'tracks', safeId(m[2])), { recursive: true, force: true });
}

// The folder holding cfg/server_cfg.ini, at most two levels below root (packs sometimes have a wrapper folder).
function findPackRoot(root, depth = 0) {
  if (fs.existsSync(path.join(root, 'cfg', 'server_cfg.ini'))) return root;
  if (depth >= 2) return null;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('__MACOSX')) continue;
    const r = findPackRoot(path.join(root, e.name), depth + 1);
    if (r) return r;
  }
  return null;
}

const PACK_HELP = 'So packst du es in Content Manager: Server-Preset → „Pack“, Ziel „Linux 64-bit“, „Include executable“ aus, bei den Server-Details nicht „Via ID in name“.';

// The pack (or a new default config) brings its own ports and lobby flag: put back what the panel set.
function reapplyPanel() {
  const st = state();
  if (st.playit && st.publicPorts) {
    const p = ports(); // the new cfg's ports are the ones to come back to later, unless they are playit's already
    if (p.tcp !== Number(st.publicPorts.game)) saveState({ ownPorts: p });
    applyPublicPorts(st.publicPorts);
  }
  if (st.playit) { saveState({ playit: false }); usePlayit(true); }
}

// ---- single mods (e.g. from assettoworld.com) ----
// Original Kunos cars/tracks are no downloadable mods: they reach the server only via a CM pack (their data.acd).

// Graphics, sounds and videos are client-only; the server needs data.acd / data/, ui json and skin names.
const SKIPPED = ['kn5', 'dds', 'png', 'jpg', 'jpeg', 'bank', 'wav', 'ogg', 'mp4', 'bmp', 'tga', 'psd', 'ksanim', 'fbx', 'knh', 'gif', 'webm'];
const SKIP = new RegExp(`\\.(${SKIPPED.join('|')})$`, 'i');
// what installMods would throw away is not even unpacked; a whole server pack is copied as it is, so it stays complete
const unpackSkip = names => (names.some(n => /(^|[\\/])cfg[\\/]entry_list\.ini$/i.test(n)) ? [] : SKIPPED.map(e => `*.${e}`));
const has = (d, ...p) => fs.existsSync(path.join(d, ...p));
const hasSurfaces = d => has(d, 'data', 'surfaces.ini');
const isCar = d => has(d, 'data.acd') || has(d, 'data', 'car.ini');
const isTrack = d => has(d, 'ui', 'ui_track.json') || hasSurfaces(d)
  || fs.readdirSync(d).some(f => /^models(_.*)?\.ini$/i.test(f))
  // layouts only with the track's ui folder or inside "tracks"; else d is just a folder around one or more tracks
  || ((has(d, 'ui') || /^tracks$/i.test(path.basename(path.dirname(d)))) && subdirs(d).some(n => hasSurfaces(path.join(d, n))));

async function installMods(root) {
  const found = [];
  (function walk(d, depth) {
    for (const n of subdirs(d)) {
      const full = path.join(d, n);
      if (isCar(full)) found.push(['cars', n, full]);
      else if (isTrack(full)) found.push(['tracks', n, full]); // layouts stay inside the track
      else if (depth < 5) walk(full, depth + 1);
    }
  })(root, 1);
  if (!found.length) throw new Error('Kein Auto und keine Strecke im Archiv gefunden. Erwartet wird z. B. ein Ordner mit data.acd (Auto) oder data/surfaces.ini (Strecke), oder ein Content-Manager-Paket.');
  // A whole AC install often has a folder or two with odd names: skip those instead of failing.
  const bad = found.filter(([, id]) => !/^[\w.\-]+$/.test(id) || id.startsWith('.'));
  const ok = found.filter(f => !bad.includes(f));
  if (!ok.length) throw new Error(`Ungültiger Ordnername im Archiv: ${bad[0][1]}`);
  const done = [];
  for (const [sub, id, src] of ok) {
    const dest = contentDir(sub, id);
    // a car is replaced (no old data/ next to a new data.acd); a track is merged, so a layout add-on keeps the base track
    // the new car is complete before the old one goes (a full disk must not cost it)
    const stage = sub === 'cars' ? fs.mkdtempSync(path.join(store.paths.tmp, 'ac-')) : '';
    const to = stage ? path.join(stage, id) : dest;
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      await fs.promises.cp(src, to, { recursive: true, filter: s => !SKIP.test(s) || fs.statSync(s).isDirectory() });
      if (stage) move(to, dest);
    } finally { if (stage) await fs.promises.rm(stage, { recursive: true, force: true }); }
    done.push(`${sub === 'cars' ? 'Auto' : 'Strecke'}: ${id}`);
  }
  return done.concat(bad.map(([, id]) => `Übersprungen: ${id}`));
}

// For the one-button setup: if nothing is chosen yet, race on the first track with the first car.
function autoLineup() {
  const l = lineup();
  if (l.slots && l.tracks.some(x => x.id === l.track)) return ''; // a deleted track counts as not chosen
  if (!l.tracks.length || !l.cars.length) throw new Error('Noch keine Autos und Strecken auf dem Server. Lade unter „Autos & Strecken“ das PC-Programm herunter, starte es und lade die ZIP hoch.');
  const t = l.tracks.find(x => x.id === l.track) || l.tracks[0];
  const car = l.cars[0];
  const layout = t.layouts[0]?.id || '';
  setLineup({ track: t.id, layout, cars: { [car.id]: Math.min(10, pitboxes(t.id, layout) || 10) } });
  return `Rennen festgelegt: ${t.name} mit ${car.name}. Ändern kannst du das unter „Autos & Strecken“.`;
}

// ---- race lineup (track + cars) without Content Manager ----

const layoutsOf = id => {
  const d = contentDir('tracks', id);
  return subdirs(d).filter(n => hasSurfaces(path.join(d, n)))
    .map(n => ({ id: n, name: uiName(path.join(d, 'ui', n, 'ui_track.json')) || n }));
};
const skinsOf = id => subdirs(path.join(contentDir('cars', id), 'skins')).filter(iniSafe); // names go into entry_list.ini

// what the guide on the overview needs, without reading every name, layout and skin
function summary() {
  const c = parsedCfg() || [];
  const track = trackId(cfgGet(c, 'SERVER', 'TRACK'));
  const tracks = ls('tracks');
  return { tracks: tracks.length, cars: ls('cars').length, slots: entryCars().length, track: tracks.includes(track) ? trackName(track) : '' };
}

function lineup() {
  const c = parsedCfg() || [];
  const models = entryCars();
  const count = id => models.filter(m => m.toLowerCase() === id.toLowerCase()).length;
  return {
    track: trackId(cfgGet(c, 'SERVER', 'TRACK')),
    layout: cfgGet(c, 'SERVER', 'CONFIG_TRACK') || '',
    // hasDefault: the track folder itself is a layout too ("Standard")
    tracks: ls('tracks').map(id => ({ id, name: trackName(id), layouts: layoutsOf(id), hasDefault: hasSurfaces(contentDir('tracks', id)) })),
    cars: ls('cars').map(id => ({ id, name: carName(id), skins: skinsOf(id), slots: count(id) })),
    slots: models.length,
  };
}

const DEFAULT_CFG = {
  SERVER: 'NAME=AC Server|CARS=|CONFIG_TRACK=|TRACK=|SUN_ANGLE=16|MAX_CLIENTS=1|RACE_OVER_TIME=180|ALLOWED_TYRES_OUT=2|UDP_PORT=9600|TCP_PORT=9600|HTTP_PORT=8081'
    + '|PASSWORD=|LOOP_MODE=1|REGISTER_TO_LOBBY=1|PICKUP_MODE_ENABLED=1|SLEEP_TIME=1|VOTING_QUORUM=80|VOTE_DURATION=20|BLACKLIST_MODE=1'
    + '|TC_ALLOWED=1|ABS_ALLOWED=1|STABILITY_ALLOWED=0|AUTOCLUTCH_ALLOWED=1|DAMAGE_MULTIPLIER=50|FUEL_RATE=100|TYRE_WEAR_RATE=100'
    + '|CLIENT_SEND_INTERVAL_HZ=18|TYRE_BLANKETS_ALLOWED=1|ADMIN_PASSWORD=|QUALIFY_MAX_WAIT_PERC=120|WELCOME_MESSAGE=|START_RULE=2'
    + '|NUM_THREADS=2|FORCE_VIRTUAL_MIRROR=1|LEGAL_TYRES=|MAX_BALLAST_KG=150|UDP_PLUGIN_LOCAL_PORT=0|UDP_PLUGIN_ADDRESS=|AUTH_PLUGIN_ADDRESS='
    + '|RACE_GAS_PENALTY_DISABLED=0|RESULT_SCREEN_TIME=60|RACE_EXTRA_LAP=0|LOCKED_ENTRY_LIST=0|RACE_PIT_WINDOW_START=0|RACE_PIT_WINDOW_END=0'
    + '|REVERSED_GRID_RACE_POSITIONS=0|TIME_OF_DAY_MULT=1|KICK_QUORUM=85|MAX_CONTACTS_PER_KM=-1',
  PRACTICE: 'NAME=Practice|TIME=10|IS_OPEN=1',
  QUALIFY: 'NAME=Qualify|TIME=10|IS_OPEN=1',
  RACE: 'NAME=Race|LAPS=5|WAIT_TIME=60|IS_OPEN=1',
  DYNAMIC_TRACK: 'SESSION_START=95|RANDOMNESS=2|SESSION_TRANSFER=90|LAP_GAIN=10',
  WEATHER_0: 'GRAPHICS=3_clear|BASE_TEMPERATURE_AMBIENT=20|BASE_TEMPERATURE_ROAD=7|VARIATION_AMBIENT=2|VARIATION_ROAD=2'
    + '|WIND_BASE_SPEED_MIN=3|WIND_BASE_SPEED_MAX=15|WIND_BASE_DIRECTION=30|WIND_VARIATION_DIRECTION=15',
};
const crlf = lines => Buffer.from(lines.join('\r\n') + '\r\n', 'latin1'); // as the Windows tools write it

// Folder names land in ini lines: no line breaks, and no ";" (CARS separator).
const iniSafe = v => !/[^\x20-\x7e]|[;\[\]]/.test(v); // printable ASCII: the file is latin1, other letters would turn into "?" and no longer match the folder

function setLineup({ track, layout = '', cars = {} } = {}) {
  if (uploading) throw new Error('Gerade läuft ein Upload, bitte kurz warten'); // it copies cfg/ in the background
  if (!track || !iniSafe(track) || !iniSafe(String(layout || ''))) throw new Error('Ungültiger Name');
  if (!track || !ls('tracks').includes(track)) throw new Error('Diese Strecke ist nicht installiert');
  layout = String(layout || '');
  const layouts = layoutsOf(track).map(l => l.id);
  if (layout && !layouts.includes(layout)) throw new Error('Dieses Layout gibt es bei der Strecke nicht');
  if (!layout && layouts.length && !hasSurfaces(contentDir('tracks', track))) throw new Error('Die Strecke hat mehrere Layouts. Wähl eins aus.');
  const have = ls('cars');
  const pick = [];
  for (const [id, n] of Object.entries(cars || {})) {
    if (!Number.isInteger(n) || n < 0) throw new Error(`Ungültige Anzahl Plätze für ${id}`);
    if (!n) continue;
    if (!have.includes(id) || !iniSafe(id)) throw new Error(`Auto nicht installiert: ${id}`);
    pick.push([id, n]);
  }
  const total = pick.reduce((a, [, n]) => a + n, 0);
  if (!total) throw new Error('Mindestens ein Auto mit Plätzen auswählen');
  if (total > 64) throw new Error('Höchstens 64 Plätze insgesamt');
  const boxes = pitboxes(track, layout);
  if (boxes && total > boxes) throw new Error(`Die Strecke hat nur ${boxes} Boxen, gewählt sind ${total} Plätze. Wer keine Box hat, fällt durch die Map.`);

  // Saving the form must not wipe what was set by hand: slots of a car that stays keep GUID, ballast, team and name.
  const old = {};
  try {
    for (const s of ini.parse(fs.readFileSync(cfgPath('entry_list.ini'), 'latin1'))) {
      const m = ini.get([s], s.name, 'MODEL');
      if (/^CAR_\d+$/i.test(s.name) && m) (old[m.toLowerCase()] ??= []).push(s);
    }
  } catch {} // no list yet
  const entries = [];
  let car = 0;
  for (const [id, n] of pick) {
    const skins = skinsOf(id);
    for (let k = 0; k < n; k++) {
      const was = old[id.toLowerCase()]?.[k];
      const keep = (key, d) => { const v = was && ini.get([was], was.name, key); return v == null ? d : v; };
      const byHand = (was?.entries || []).filter(([k, v]) => v !== null && !/^(MODEL|SKIN|SPECTATOR_MODE|DRIVERNAME|TEAM|GUID|BALLAST|RESTRICTOR)$/i.test(k)); // e.g. AI=fixed
      const skin = keep('SKIN', '');
      entries.push(`[CAR_${car++}]`, `MODEL=${id}`, `SKIN=${skin && skins.includes(skin) ? skin : skins.length ? skins[k % skins.length] : ''}`,
        `SPECTATOR_MODE=${keep('SPECTATOR_MODE', '0')}`, `DRIVERNAME=${keep('DRIVERNAME', '')}`, `TEAM=${keep('TEAM', '')}`,
        `GUID=${keep('GUID', '')}`, `BALLAST=${keep('BALLAST', '0')}`, `RESTRICTOR=${keep('RESTRICTOR', '0')}`, ...byHand.map(([k, v]) => `${k}=${v}`), '');
    }
  }
  fs.mkdirSync(cfgPath(''), { recursive: true });
  fs.writeFileSync(cfgPath('entry_list.ini'), crlf(entries));

  const cur = String(cfgGet(parsedCfg() || [], 'SERVER', 'TRACK') || '');
  const prefix = cur.slice(0, cur.length - trackId(cur).length); // keep a CSP prefix ("csp/2144/../")
  const values = { CARS: pick.map(([id]) => id).join(';'), TRACK: prefix + track, CONFIG_TRACK: layout, MAX_CLIENTS: total };
  if (readCfg() == null) {
    const lines = [];
    for (const [sec, body] of Object.entries(DEFAULT_CFG)) {
      const kvs = body.split('|').map(kv => kv.split('='));
      lines.push(`[${sec}]`, ...kvs.map(([k, v]) => `${k}=${sec === 'SERVER' && k in values ? values[k] : v}`), '');
    }
    fs.writeFileSync(cfgPath('server_cfg.ini'), crlf(lines));
    reapplyPanel();
  } else patchCfg(Object.entries(values).map(([k, v]) => ['SERVER', k, v]));
  return lineup();
}

async function upload(filePath, origName = '') {
  if (!/\.(tar\.gz|tgz|tar|zip|7z|rar)$/i.test(origName || filePath)) throw new Error(`Bitte eine .zip, .7z, .rar oder .tar.gz hochladen. ${PACK_HELP}`);
  if (proc.status().running) throw new Error('Stopp erst den Server, dann lädst du Inhalte hoch.');
  if (starting) throw new Error('Der Server startet gerade, bitte kurz warten');
  if (uploading || installing) throw new Error('Es läuft gerade schon ein Upload oder eine Installation. Bitte kurz warten.');
  uploading = true;
  fs.mkdirSync(store.paths.tmp, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(store.paths.tmp, 'ac-'));
  try {
    let listed = [];
    await extract(filePath, tmp, { exclude: names => unpackSkip(listed = names) });
    // a skin folder with pictures only would be gone, and its name is what counts
    if (unpackSkip(listed).length) for (const n of listed) if (SKIP.test(n) && /(^|[\\/])skins[\\/]/i.test(n)) fs.mkdirSync(path.join(tmp, path.dirname(n)), { recursive: true });
    if (proc.status().running) throw new Error('Stopp erst den Server, dann lädst du Inhalte hoch.');
    const root = findPackRoot(tmp);
    if (!root) return await installMods(tmp);
    if (!fs.existsSync(path.join(root, 'cfg', 'entry_list.ini'))) {
      throw new Error(`Im Archiv fehlen cfg/server_cfg.ini und cfg/entry_list.ini. ${PACK_HELP}`);
    }
    const name = ini.get(ini.parse(fs.readFileSync(path.join(root, 'cfg', 'server_cfg.ini'), 'latin1')), 'SERVER', 'NAME') || '';
    if (/x:\w+$/.test(name)) throw new Error(`Der Servername endet auf „x:…“ (Server-Details „Via ID in name“). AssettoServer startet so nicht. ${PACK_HELP}`);
    fs.mkdirSync(dir(), { recursive: true });
    // only the content: a pack from someone else must not replace the server program or add plugins
    for (const e of ['cfg', 'content', 'system']) {
      if (fs.existsSync(path.join(root, e))) await fs.promises.cp(path.join(root, e), path.join(dir(), e), { recursive: true, force: true }); // not cpSync: a big pack would freeze the panel
    }

    reapplyPanel();

    const c = parsedCfg();
    const cars = [...new Set(entryCars())];
    return [`Strecke: ${trackId(cfgGet(c, 'SERVER', 'TRACK')) || '?'}`, ...cars.map(m => `Auto: ${m}`)];
  } finally {
    try {
      await fs.promises.rm(tmp, { recursive: true, force: true });
      fs.rmSync(filePath, { force: true });
    } finally { uploading = false; } // a failed delete must not block every later upload
  }
}

// Config backups: the files in cfg/ (server_cfg.ini, entry_list.ini, ...). Kept in base(), outside server/, so a reinstall of the server program leaves them alone.
const CFG_RE = /^[\w][\w .-]{0,60}\.(ini|json|ya?ml|txt)$/i;
const backups = require('../backups').createBackups({
  id: 'assetto', label: 'Assetto Corsa', dir: () => path.join(base(), 'backups'), running: () => proc.status().running,
  targets: () => {
    const out = {};
    try { for (const f of fs.readdirSync(cfgPath(''))) if (CFG_RE.test(f) && fs.statSync(cfgPath(f)).isFile() && fs.statSync(cfgPath(f)).size < 1e6) out[`cfg/${f}`] = cfgPath(f); } catch {} // no server yet
    return out;
  },
  resolve: n => /^cfg\/[^/]+$/.test(n) && CFG_RE.test(n.slice(4)) ? cfgPath(n.slice(4)) : null,
  // Ports and lobby flag as they are now. They stay while playit is used, and when the backup was made with playit on
  // (it holds one of playit's ports); else the restored values count.
  beforeRestore: () => {
    if (uploading) throw new Error('Gerade läuft ein Upload, bitte kurz warten');
    return parsedCfg() && ['UDP_PORT', 'TCP_PORT', 'HTTP_PORT', 'REGISTER_TO_LOBBY']
      .map(k => ['SERVER', k, cfgGet(parsedCfg(), 'SERVER', k)]).filter(([, , v]) => v != null);
  },
  restored: before => {
    if (!before) return reapplyPanel();
    if (state().playit || (state().playitPorts || []).includes(ports().tcp)) patchCfg(before);
  },
});

module.exports = {
  id: 'assetto',
  name: 'Assetto Corsa',
  proc,
  backups,
  laps,
  checks,
  updateHint,
  install,
  start,
  stop,
  command,
  players,
  pings,
  settingsFields,
  saveSettings,
  tunnels,
  applyPublicPorts,
  usePlayit,
  connectHint,
  joinLink,
  routerPorts,
  lineup, summary,
  setLineup,
  autoLineup,
  content: { list, remove, upload },
  _test: { parseLap, busyPorts, urls, limits, rcon, keepTcpBusy, fetchPlayers, pingsOf, dir, uiName, refreshReleases, versionOptions },
};
