// Starts/stops mxbikes.exe -dedicated (under Wine + Xvfb on Linux) and keeps its console output.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const EventEmitter = require('events');
const crypto = require('crypto');
const store = require('../store');
const ini = require('../ini');
const resources = require('../resources');
const { LiveTiming, RemoteAdmin } = require('../live');
const upnp = require('../upnp');
const { readLines, killOrphan } = require('../proc');

const events = new EventEmitter();
const log = [];
let proc = null;
let startedAt = 0;
let stopRequested = false; // tells a crash apart from a wanted stop
let busy = ''; // set while the game folder is being replaced; blocks start()
const setBusy = reason => { busy = reason; };

function push(line) {
  log.push(line);
  if (log.length > 1000) log.shift();
  events.emit('log', line);
}

// PATH lookup without spawning a shell (checks() runs this on every page load).
const which = bin => (bin.startsWith('/') ? [bin] : (process.env.PATH || '').split(':').filter(Boolean).map(d => path.join(d, bin)))
  .find(f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } }) || '';
// Ubuntu: /usr/bin/wine comes from the "wine" package (alternatives); wine64 alone only has /usr/lib/wine/wine64.
const wineBin = () => ['wine', 'wine-stable', 'wine64', 'wine64-stable', '/usr/lib/wine/wine64'].map(which).find(Boolean) || '';
const wineserverBin = () => ['wineserver', 'wineserver-stable', '/usr/lib/wine/wineserver64', '/usr/lib/wine/wineserver'].map(which).find(Boolean) || '';

// WINEDEBUG=-all: Wine's debug output would otherwise flood the console and cost CPU.
// winemenubuilder off: no desktop/menu entries for a headless server.
function wineEnv() {
  return { ...process.env, WINEPREFIX: store.paths.winePrefix, WINEDEBUG: '-all', WINEDLLOVERRIDES: 'mscoree,mshtml=;winemenubuilder.exe=d' };
}

// Server left running by a panel that was killed (no systemd, e.g. npm start + kill -9): it would block the port.
const PID_FILE = path.join(store.paths.data, 'mxbikes.pid');
if (killOrphan(PID_FILE, /xvfb-run|wine|mxbikes/i, store.get().gameDir)) push('[Panel] Alter MX-Bikes-Server von vor dem Panel-Neustart wurde beendet.');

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
  } catch {}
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

// Forwards the game port on the router if that worked during setup. Leases can expire, so renew on every start.
// (With playit the agent is started by the shared start in games-routes.js.)
function renewPortForward() {
  const s = store.get();
  if (require('../playit').gameInfo('mxbikes').on || !s.upnp) return;
  upnp.openPort(s.gamePort).then(
    r => push(`[Panel] Port ${s.gamePort} im Router freigegeben (UPnP, ${r.client}).`),
    e => push(`[Panel] Portfreigabe per UPnP fehlgeschlagen: ${e.message}`));
}

function prepareWine() {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') return resolve('Windows: Wine nicht nötig');
    const wine = wineBin();
    if (!wine) return reject(new Error('Wine ist nicht installiert'));
    push('[Panel] Wine wird eingerichtet, das dauert beim ersten Mal ein bis zwei Minuten …');
    const p = spawn('xvfb-run', ['-a', wine, 'wineboot', '-i'], { env: wineEnv(), detached: true });
    readLines(p, push);
    // a hanging first-time setup must not block the setup forever
    const timer = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, 5 * 60e3);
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

function start() {
  if (proc) throw new Error('Server läuft bereits');
  if (busy) throw new Error(`Start nicht möglich: ${busy}`);
  const s = store.get();
  const exe = path.join(s.gameDir || '', 'mxbikes.exe');
  if (!s.gameDir || !fs.existsSync(exe)) throw new Error('mxbikes.exe nicht gefunden. Erst die Spieldateien hochladen.');
  if (!fs.existsSync(store.paths.configPath())) throw new Error(`${s.configFile} fehlt. Erst die Grundeinstellungen speichern.`);
  if (!ini.get(ini.readFile(store.paths.configPath()), 'event', 'track')) throw new Error('Erst unter „Auf dem Server“ mindestens eine Strecke anhaken und speichern.');
  stopRequested = false;
  prepareConfig();
  configureGame();
  renewPortForward();
  const args = ['-dedicated', String(s.gamePort), '-set', 'params', s.configFile];
  if (process.platform === 'win32') {
    proc = spawn(exe, args, { cwd: s.gameDir });
  } else {
    const wine = wineBin();
    if (!wine) throw new Error('Wine ist nicht installiert');
    linkDocumentsMods();
    // detached: own process group, so stop() can end wine and all its children together
    proc = spawn(...resources.wrap('mxbikes', 'xvfb-run', ['-a', wine, 'mxbikes.exe', ...args], push), { cwd: s.gameDir, env: wineEnv(), detached: true });
    if (proc.pid) try { fs.writeFileSync(PID_FILE, String(proc.pid)); } catch {}
  }
  proc.stdin.on('error', () => {}); // EPIPE when Wine closes stdin must not crash the panel
  startedAt = Date.now();
  push(`[Panel] Server startet auf Port ${s.gamePort} …`);
  readLines(proc, push);
  const p = proc;
  const ended = msg => {
    if (proc !== p) return; // already handled ('error' and 'exit' can both fire)
    try { fs.rmSync(PID_FILE, { force: true }); } catch {}
    push(msg);
    proc = null;
    closeClients();
    events.emit('status', status());
  };
  p.on('error', e => ended(`[Panel] Fehler beim Start: ${e.message}`));
  // 'exit', not 'close': wineserver can keep the output pipe open after the game has ended
  p.on('exit', code => ended(`[Panel] Server beendet (Code ${code ?? '–'}).`));
  openClients();
  events.emit('status', status());
}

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
  const s = store.get();
  live = new LiveTiming(LIVE_PORT, s.livePassword);
  live.on('update', st => events.emit('live', st));
  live.on('connected', () => events.emit('live'));
  live.on('refused', why => push(`[Panel] Live-Timing abgelehnt: ${why}`));
  admin = new RemoteAdmin(ADMIN_PORT, s.adminRemotePassword);
  admin.on('refused', why => push(`[Panel] Remote-Admin abgelehnt: ${why}`));
  events.emit('live');
}
function closeClients() {
  live?.close(); admin?.close();
  live = admin = null;
  events.emit('live', null);
}
const liveState = () => (live ? { connected: live.connected, ...live.state } : null);

function stop() {
  stopRequested = true; // also when not running: a crash restart may be waiting (supervisor.js)
  if (!proc) return;
  push('[Panel] Server wird gestoppt …');
  const p = proc;
  try { process.platform === 'win32' ? p.kill() : process.kill(-p.pid, 'SIGTERM'); } catch {}
  if (process.platform !== 'win32') {
    // Only force-kill if this same process is still running; otherwise a quick Stop+Start would kill the new server.
    setTimeout(() => {
      if (proc !== p) return;
      try { process.kill(-p.pid, 'SIGKILL'); } catch {}
      const ws = wineserverBin();
      if (ws) spawn(ws, ['-k'], { env: wineEnv(), stdio: 'ignore' }).on('error', () => {});
    }, 5000);
  }
}

// Chat text or "!" commands. Remote admin is the documented way; console input is the fallback.
async function command(text) {
  if (!proc) throw new Error('Server läuft nicht');
  push(`> ${text}`);
  if (admin?.connected) {
    try { await admin.say(text); return 'admin'; }
    catch (e) { push(`[Panel] ${e.message}, versuche es über die Konsole.`); }
  }
  proc.stdin.write(text + '\r\n'); // fallback; under Wine it may not reach the game
  return 'console';
}

const status = () => ({ running: !!proc, since: proc ? startedAt : 0 });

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
// playit hands out its own public port; the game then listens on that one.
const applyPublicPorts = (p = {}) => { if (p.game != null) store.save({ gamePort: Number(p.game) }); };
const usePlayit = () => {};
const password = () => { try { return ini.get(ini.readFile(store.paths.configPath()), 'connection', 'password') || ''; } catch { return ''; } };
const connectHint = () => 'MX Bikes → Multiplayer → Direkt verbinden (oder im Serverbrowser nach dem Namen suchen).';

module.exports = {
  id: 'mxbikes',
  name: 'MX Bikes',
  proc: { events, log, push, status, wasStopped: () => stopRequested },
  start, stop, command, checks,
  tunnels, routerPorts, applyPublicPorts, usePlayit, connectHint,
  // MX-only, used by mxbikes-routes.js and the connection check
  password, prepareWine, linkDocumentsMods, configureGame, liveState, setBusy, RESULTS_DIR,
};
