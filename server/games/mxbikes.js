// Starts/stops mxbikes.exe -dedicated (under Wine + Xvfb on Linux) and keeps its console output.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const dns = require('dns').promises;
const netIsIP = require('net').isIPv4;
const store = require('../store');
const ini = require('../ini');
const files = require('../files');
const resources = require('../resources');
const { LiveTiming, RemoteAdmin } = require('../live');
const { createProc, readLines, killOrphan } = require('../proc');

// Server left running by a panel that was killed (no systemd, e.g. npm start + kill -9): it would block the port.
// (Checked here and not by createProc, which would need the pid file's program pattern and word the message differently.)
const PID_FILE = path.join(store.paths.data, 'mxbikes.pid');
const proc = createProc('Server', { pidFile: PID_FILE });
const { events, push } = proc;
if (killOrphan(PID_FILE, /xvfb-run|wine|mxbikes/i, store.get().gameDir)) push('[Panel] Alter MX-Bikes-Server von vor dem Panel-Neustart wurde beendet.');
let busy = ''; // set while the game folder is being replaced; blocks start()
const setBusy = reason => { busy = reason; };

// PATH lookup without spawning a shell (checks() runs this on every page load).
const which = bin => (bin.startsWith('/') ? [bin] : (process.env.PATH || '').split(':').filter(Boolean).map(d => path.join(d, bin)))
  .find(f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } }) || '';
// Ubuntu: /usr/bin/wine comes from the "wine" package (alternatives); wine64 alone only has /usr/lib/wine/wine64.
const wineBin = () => ['wine', 'wine-stable', 'wine64', 'wine64-stable', '/usr/lib/wine/wine64'].map(which).find(Boolean) || '';
const wineserverBin = () => ['wineserver', 'wineserver-stable', '/usr/lib/wine/wineserver64', '/usr/lib/wine/wineserver'].map(which).find(Boolean) || '';

// WINEDEBUG=-all: Wine's debug output would otherwise flood the console and cost CPU.
// winemenubuilder off: no desktop/menu entries for a headless server.
// WINE_TUNING: set to {} to turn off. esync/fsync replace wineserver round trips for locks (used only if the
// kernel/Wine supports them, otherwise ignored); a value already in the panel's environment wins.
const WINE_TUNING = { WINEESYNC: '1', WINEFSYNC: '1' };
function wineEnv() {
  return { ...WINE_TUNING, ...process.env, WINEPREFIX: store.paths.winePrefix, WINEDEBUG: '-all', WINEDLLOVERRIDES: 'mscoree,mshtml=;winemenubuilder.exe=d' };
}

// The game reads mods either next to the exe or from Documents\PiBoSo\MX Bikes; point the second to the first.
function linkDocumentsMods() {
  const modsDir = store.paths.modsDir();
  if (process.platform === 'win32' || !modsDir) return;
  const docs = path.join(store.paths.winePrefix, 'drive_c', 'users', os.userInfo().username, 'Documents');
  if (!fs.existsSync(docs)) return;
  const link = path.join(docs, 'PiBoSo', 'MX Bikes', 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  try {
    const st = fs.lstatSync(link);
    if (st.isSymbolicLink()) {
      if (fs.readlinkSync(link) === modsDir) return;
      fs.unlinkSync(link); // points to an older game folder (re-upload with different nesting)
    } else {
      if (fs.readdirSync(link).length) return; // real folder with content: leave it alone
      fs.rmdirSync(link);
    }
  } catch {} // no link yet: it is created below
  fs.symlinkSync(modsDir, link);
}

// The game has no "mods on" switch: mxbikes.ini only names the mods folder (empty = Documents\PiBoSo\MX Bikes\mods).
// Point it at our folder. Runs before every start, because a new upload brings a fresh mxbikes.ini.
function configureGame() {
  const s = store.get();
  const file = path.join(s.gameDir || '', 'mxbikes.ini');
  if (!s.gameDir || !fs.existsSync(file)) return;
  const dir = store.paths.modsDir();
  fs.mkdirSync(dir, { recursive: true });
  const winPath = process.platform === 'win32' ? dir : 'Z:' + dir.replace(/\//g, '\\'); // Wine maps Z: to /
  const text = fs.readFileSync(file, 'latin1');
  const next = ini.patch(text, 'mods', 'folder', winPath);
  if (next !== text) fs.writeFileSync(file, next, 'latin1');
}

// One wineboot at a time: a second call (button and one-click setup) waits for the running one.
let wineRun = null;
function prepareWine() {
  wineRun ??= runWineboot().finally(() => { wineRun = null; });
  return wineRun;
}
function runWineboot() {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') return resolve('Windows: Wine nicht nötig');
    const wine = wineBin();
    if (!wine) return reject(new Error('Wine ist nicht installiert'));
    push('[Panel] Wine wird eingerichtet, das dauert beim ersten Mal ein bis zwei Minuten …');
    const p = spawn('xvfb-run', ['-a', wine, 'wineboot', '-i'], { env: wineEnv(), detached: true });
    readLines(p, push);
    // a hanging first-time setup must not block the setup forever
    const timer = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, 5 * 60e3); // process already gone
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('exit', (code, sig) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(sig === 'SIGKILL' ? 'wineboot hängt (nach 5 Minuten abgebrochen)' : `wineboot endete mit Code ${code}`));
      linkDocumentsMods();
      push('[Panel] Wine ist bereit.');
      resolve('ok');
    });
  });
}

// (Router forwarding and playit agent are handled by the shared start in games-routes.js.)
// Linux: xvfb-run ends before Wine does, stop() kills the rest after 5 s. A start before that would find the game port taken.
let stoppedAt = 0, stops = 0;
function start() {
  const wait = process.platform === 'win32' ? 0 : stoppedAt + 5500 - Date.now();
  if (wait > 0) {
    const n = stops;
    return new Promise(r => setTimeout(r, wait)).then(() => {
      if (stops !== n) throw new Error('Start abgebrochen, weil Stopp gedrückt wurde');
      return start();
    });
  }
  if (proc.status().running) throw new Error('Server läuft bereits');
  if (busy) throw new Error(`Start nicht möglich: ${busy}`);
  const s = store.get();
  const exe = path.join(s.gameDir || '', 'mxbikes.exe');
  if (!s.gameDir || !fs.existsSync(exe)) throw new Error('mxbikes.exe nicht gefunden. Erst die Spieldateien hochladen.');
  if (!fs.existsSync(store.paths.configPath())) throw new Error(`${s.configFile} fehlt. Erst die Grundeinstellungen speichern.`);
  if (!ini.get(ini.readFile(store.paths.configPath()), 'event', 'track')) throw new Error('Erst unter „Auf dem Server“ mindestens eine Strecke anhaken und speichern.');
  if (process.platform !== 'win32') { // before anything is changed (a failed start must leave everything as it was)
    if (!wineBin()) throw new Error('Wine ist nicht installiert');
    if (!which('xvfb-run')) throw new Error('xvfb-run ist nicht installiert (Paket xvfb). Führe im Panel-Ordner „sudo bash install.sh“ aus.');
  }
  prepareConfig();
  configureGame();
  const args = ['-dedicated', String(s.gamePort), '-set', 'params', s.configFile];
  let cmd = [exe, args], env;
  if (process.platform !== 'win32') {
    const wine = wineBin();
    linkDocumentsMods();
    cmd = resources.wrap('mxbikes', 'xvfb-run', ['-a', wine, 'mxbikes.exe', ...args], push);
    env = wineEnv();
  }
  push(`[Panel] Server startet auf Port ${s.gamePort} …`);
  proc.start(...cmd, { cwd: s.gameDir, env }); // own process group on Linux: stop() ends wine and its children too
  openClients();
}
// After start(): true once live timing answers, false if it is still quiet after `ms`, an error if the
// server ends before (e.g. Wine crashes a second after the start).
function waitReady(ms = 20000) {
  const gone = () => new Error('Der Server hat sich gleich nach dem Start wieder beendet. Den Grund siehst du in der Konsole unter „Server“.');
  return new Promise((resolve, reject) => {
    if (!proc.status().running) return reject(gone());
    if (live?.connected) return resolve(true);
    const done = (fn, v) => { clearTimeout(timer); events.off('live', onLive); events.off('status', onStatus); fn(v); };
    const onLive = () => { if (live?.connected) done(resolve, true); };
    const onStatus = st => { if (!st.running) done(reject, gone()); };
    const timer = setTimeout(() => done(resolve, false), ms);
    events.on('live', onLive);
    events.on('status', onStatus);
  });
}
// live timing and remote admin only while the server runs
events.on('status', st => { if (!st.running) closeClients(); });

// Turns on live timing, remote admin and result export with panel-owned passwords before each start.
const LIVE_PORT = 54220, ADMIN_PORT = 54230, RESULTS_DIR = 'results';
function prepareConfig() {
  let s = store.get();
  if (!s.livePassword) s = store.save({ livePassword: crypto.randomBytes(9).toString('hex'), adminRemotePassword: crypto.randomBytes(9).toString('hex') });
  const cfg = ini.readFile(store.paths.configPath());
  ini.set(cfg, 'live', 'enable', '1');
  ini.set(cfg, 'live', 'port', String(LIVE_PORT));
  ini.set(cfg, 'live', 'password', s.livePassword);
  ini.set(cfg, 'remote_admin', 'enable', '1');
  ini.set(cfg, 'remote_admin', 'port', String(ADMIN_PORT));
  ini.set(cfg, 'remote_admin', 'password', s.adminRemotePassword);
  if (!ini.get(cfg, 'export', 'results')) ini.set(cfg, 'export', 'results', 'html');
  ini.set(cfg, 'export', 'directory', RESULTS_DIR);
  fs.mkdirSync(path.join(s.gameDir, RESULTS_DIR), { recursive: true });
  ini.writeFile(store.paths.configPath(), cfg);
}

let live = null, admin = null;
function openClients() {
  closeClients(); // a start between process end and its status event must not leave timers behind
  const s = store.get();
  live = new LiveTiming(LIVE_PORT, s.livePassword);
  live.on('update', st => events.emit('live', st));
  live.on('connected', () => events.emit('live'));
  // the server knows "!admin" by name or number only, so the panel remembers the GUID and grants it again on every join
  live.on('join', r => {
    if (Object.hasOwn(store.get().mxAdmins || {}, r.guid) && /^\d{1,4}$/.test(r.num)) command(`!admin #${r.num}`).catch(e => push(`[Panel] Admin für ${r.name} nicht vergeben: ${e.message}`));
  });
  live.on('sessionEnd', r => events.emit('result', r)); // the Discord bot posts it
  live.on('refused', why => push(`[Panel] Live-Timing abgelehnt: ${why}`));
  admin = new RemoteAdmin(ADMIN_PORT, s.adminRemotePassword);
  admin.on('refused', why => push(`[Panel] Remote-Admin abgelehnt: ${why}`));
  events.emit('live');
}
function closeClients() {
  live?.finish(); // the server stops: report what was ridden
  live?.close(); admin?.close();
  live = admin = null;
  events.emit('live', null);
}
const liveState = () => (live ? { connected: live.connected, ...live.state } : null);

// SIGTERM, after 5 s SIGKILL and wineserver -k for what Wine left behind (the panel itself exits 8 s after SIGTERM).
function stop() {
  stops++;
  if (proc.status().running) stoppedAt = Date.now();
  proc.stop({
    killAfter: 5000,
    killAlways: true,
    onKill: () => {
      const ws = process.platform !== 'win32' && wineserverBin();
      if (ws) spawn(ws, ['-k'], { env: wineEnv(), stdio: 'ignore' }).on('error', () => {});
    },
  });
}

// Chat text or "!" commands. Remote admin is the documented way; console input is the fallback.
async function command(text) {
  if (!proc.status().running) throw new Error('Server läuft nicht');
  push(`> ${text}`);
  if (admin?.connected) {
    // No console fallback after a timeout: the ACK may only be late, and the text would show up twice.
    try { await admin.say(text); return 'admin'; }
    catch {
      push('[Panel] Remote-Admin hat den Befehl nicht bestätigt.');
      throw new Error('Der Server hat den Befehl nicht bestätigt. Vielleicht ist er trotzdem angekommen, prüf das im Spiel, bevor du ihn noch mal schickst.');
    }
  }
  proc.write(text + '\r', { quiet: true }); // fallback (CRLF); under Wine it may not reach the game
  return 'console';
}

function checks() {
  const s = store.get();
  const linux = process.platform !== 'win32';
  const exeOk = !!s.gameDir && fs.existsSync(path.join(s.gameDir, 'mxbikes.exe'));
  return {
    platform: process.platform,
    wine: linux ? wineBin() : 'nicht nötig',
    xvfb: linux ? which('xvfb-run') : 'nicht nötig',
    bsdtar: linux ? which('bsdtar') : 'tar.exe',
    winePrefix: !linux || fs.existsSync(path.join(store.paths.winePrefix, 'drive_c')),
    game: exeOk ? s.gameDir : '',
    config: exeOk && fs.existsSync(store.paths.configPath()),
    gamePort: s.gamePort,
    ips: Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address),
  };
}

// --- networking: same shape as the other game modules (see games-routes.js) ---
// One UDP port; the router gets UDP and TCP on it, as UPnP did from the start.
const tunnels = () => [{ key: 'game', label: 'MX Bikes', portType: 'udp', tunnelType: null, localPort: null }];
const routerPorts = () => [{ proto: 'udp', port: store.get().gamePort }, { proto: 'tcp', port: store.get().gamePort }];
// playit hands out its own public port; the game then listens on that one. The own port from before
// (router forward, firewall) is kept in routerPort and comes back when playit is switched off or reset.
function applyPublicPorts(p = {}) {
  if (p.game == null) return;
  const s = store.get();
  if (s.routerPort == null) store.save({ routerPort: s.gamePort });
  store.save({ gamePort: Number(p.game) });
}
function usePlayit(on) {
  const s = store.get();
  if (!on && s.routerPort != null) store.save({ gamePort: s.routerPort, routerPort: null });
}
const password = () => { try { return ini.get(ini.readFile(store.paths.configPath()), 'connection', 'password') || ''; } catch { return ''; } };
// MX Bikes has no "join by address" button: the game takes -directconnect <IP>:<port> as a Steam launch option, and only an IP,
// not a name (it closes at once otherwise). It cannot send a password. The server list shows the game's own address, which is not reachable behind playit.
const connectHint = address => {
  const m = String(address || '').match(/^(.+):(\d+)$/);
  const how = 'In Steam: MX Bikes → Eigenschaften → Startoptionen';
  if (m && netIsIP(m[1])) return `${how}: -directconnect ${m[1]}:${m[2]}. Das geht nur ohne Beitrittspasswort.`; // router: an IP already, nothing to look up
  return m
    ? `${how}: -directconnect IP:${m[2]}. Die IP (kein Name) von ${m[1]} zeigt die Eingabeaufforderung mit: nslookup ${m[1]}. Das geht nur ohne Beitrittspasswort. Die Serverliste im Spiel zeigt hinter playit eine Adresse, die nicht erreichbar ist.`
    : `${how}: -directconnect IP:Port (die Adresse des Servers, als IP und nicht als Name). Das geht nur ohne Beitrittspasswort.`;
};

// Beitreten.bat for friends: starts MX Bikes through Steam with -directconnect (steam://run/<app>//<options>/). Batch files need % doubled.
// The game takes an IP, not a name, and cannot send a password, so the name is looked up here and a server password is refused.
async function joinUrl(address) {
  const m = String(address || '').match(/^([\w.-]+):(\d{1,5})$/);
  if (!m) throw new Error('Es gibt noch keine öffentliche Adresse. Verbinde den Server zuerst mit playit.gg (Erreichbarkeit).');
  if (password()) throw new Error('Der Server hat ein Beitrittspasswort, und „-directconnect“ kann keins senden. Entferne das Passwort unter „Server“, dann geht die Datei.');
  const ip = netIsIP(m[1]) ? m[1] : (await dns.resolve4(m[1]).catch(() => []))[0];
  if (!ip) throw new Error(`Die IP von ${m[1]} lässt sich gerade nicht nachschlagen. Versuch es gleich noch einmal.`);
  return `steam://run/655500//-directconnect%20${ip}:${m[2]}/`;
}
// Many browsers refuse a .bat from a page without https: the same link is shown as text too.
const joinFile = async address => ['@echo off', 'rem MX Bikes beenden, dann diese Datei starten. Verbindet mit dem Server.',
  `start "" "${(await joinUrl(address)).replace('%20', '%%20')}"`, ''].join('\r\n');

// For the Discord bot: the tracks the server can load, and "Jetzt fahren" (public/app.js): the track moves to the start of the rotation.
function trackList() {
  if (!store.get().gameDir) throw new Error('Erst die Spieldateien hochladen');
  const stock = files.stockTracks(store.get().gameDir).map(t => t.name);
  const names = [...files.listInstalled(store.paths.modsDir()).tracks.map(t => t.name), ...(stock.length ? stock : files.STOCK_FALLBACK)];
  const rot = ini.getRotation(ini.readFile(store.paths.configPath()));
  // with several tracks the server may be on a later one by now: then none counts as the chosen one
  return { value: rot.length === 1 ? rot[0] : null, options: [...new Set(names)].sort((a, b) => a.localeCompare(b)).map(n => [n, n]) };
}
function setTrack(name) { // returns the track that no longer fits into the rotation, or undefined
  const cfg = ini.readFile(store.paths.configPath());
  const rot = ini.getRotation(cfg), at = rot.indexOf(name);
  ini.setRotation(cfg, at < 0 ? [name, ...rot].slice(0, 10) : [...rot.slice(at), ...rot.slice(0, at)]);
  ini.writeFile(store.paths.configPath(), cfg);
  return at < 0 ? rot[9] : undefined;
}

// Config backups: dedicated.ini and the saved profiles (profiles/NAME.ini). Not mods, results or the game folder; panel.json holds the secrets and is never included.
const profilesDir = () => path.join(store.paths.data, 'profiles');
const PROFILE_RE = /^profiles\/(?!\.)([\w äöüÄÖÜß.-]{1,60})\.ini$/; // same characters as profile names (mxbikes-routes.js)
const backups = require('../backups').createBackups({
  id: 'mxbikes', label: 'MX Bikes', dir: () => path.join(store.paths.data, 'backups', 'mxbikes'), running: () => proc.status().running,
  targets: () => {
    const out = {}, cfg = store.paths.configPath();
    if (cfg && fs.existsSync(cfg)) out['dedicated.ini'] = cfg;
    try { for (const f of fs.readdirSync(profilesDir())) if (PROFILE_RE.test(`profiles/${f}`) && fs.statSync(path.join(profilesDir(), f)).size < 1e6) out[`profiles/${f}`] = path.join(profilesDir(), f); } catch {} // no profiles yet; a file over 1 MB is not a profile
    return out;
  },
  resolve: n => n === 'dedicated.ini' ? store.paths.configPath() || null : PROFILE_RE.test(n) ? path.join(profilesDir(), n.slice(9)) : null,
});

module.exports = {
  id: 'mxbikes',
  name: 'MX Bikes',
  proc, backups,
  start, stop, command, checks, waitReady,
  tunnels, routerPorts, applyPublicPorts, usePlayit, connectHint, joinFile, joinUrl,
  // MX-only, used by mxbikes-routes.js and the connection check
  trackList, setTrack, password, prepareWine, linkDocumentsMods, configureGame, liveState, setBusy, RESULTS_DIR, LIVE_PORT, ADMIN_PORT,
};
