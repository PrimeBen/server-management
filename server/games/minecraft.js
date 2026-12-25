// Minecraft Java with Fabric: server via Fabric's launcher jar, mods from Modrinth.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const store = require('../store');
const { createProc } = require('../proc');
const resources = require('../resources');
const ini = require('../ini');
const files = require('../files');
const { execFile, spawnSync } = require('child_process');

const UA = 'mxb-panel/2.0 (multi-game server panel)';
const FABRIC_API = 'P7dR8mSH';
const PORT = 25565;
// Overridable for tests.
const api = {
  fabric: 'https://meta.fabricmc.net/v2',
  mojang: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  modrinth: 'https://api.modrinth.com/v2',
};

const dir = () => path.join(store.paths.data, 'games', 'minecraft');
const serverDir = () => path.join(dir(), 'server');
const modsDir = () => path.join(serverDir(), 'mods');
const JAR = 'fabric-server-launch.jar';
// The panel's own "list" replies stay out of the console; an exit with code 0 after Minecraft logged
// "Stopping the server" (e.g. /stop by an OP in the game) is a wanted stop, not a crash.
let stopping = false;
const proc = createProc('Minecraft', {
  pidFile: path.join(dir(), 'server.pid'), looksLike: /java/, cwd: serverDir(),
  filter: line => {
    if (/Stopping the server/.test(line)) stopping = true;
    if (!listWaiters.length || !LIST_RE.test(line)) return true;
    const list = parseList(line);
    for (const w of [...listWaiters]) w(list);
    return false;
  },
  wantedExit: code => code === 0 && stopping,
});

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
// mods.json is ours but may be damaged by hand: only entries that are objects with a file name count
function readTracked() {
  const t = readJson(modsFile(), {});
  if (!t || typeof t !== 'object' || Array.isArray(t)) return {};
  return Object.fromEntries(Object.entries(t).filter(([, v]) => v && typeof v === 'object' && typeof v.file === 'string'));
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(file + '.tmp', file);
}
const stateFile = () => path.join(dir(), 'state.json');
const modsFile = () => path.join(dir(), 'mods.json');
const state = () => readJson(stateFile(), {});
const saveState = patch => writeJson(stateFile(), { ...state(), ...patch });

const defaultMemory = () => Math.max(1024, Math.min(4096, Math.floor(os.totalmem() / 1048576 * 0.4)));

// meta: whole answer of an API call; idle: a download without new data for that long counts as hung.
const limits = { meta: 30000, idle: 90000 };
const HUNG = 'Download hängt, bitte noch mal versuchen';

async function getJson(url, body) {
  const host = new URL(url).host;
  const fail = e => (e.name === 'TimeoutError' ? new Error(`${host} antwortet nicht, bitte noch mal versuchen`) : null);
  let res;
  const init = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }; // POST for Modrinth's batch calls
  for (let tries = 0; ; tries++) {
    try { res = await fetch(url, { ...init, headers: { 'User-Agent': UA, ...(init.body && { 'Content-Type': 'application/json' }) }, signal: AbortSignal.timeout(limits.meta) }); }
    catch (e) { throw fail(e) || new Error(`Keine Verbindung zu ${host}: ${e.message}`); }
    if (res.status !== 429 || tries >= 2) break;
    await new Promise(r => setTimeout(r, Math.min(Number(res.headers.get('x-ratelimit-reset')) || 5, 60) * 1000));
  }
  if (!res.ok) throw new Error(`${host} antwortet mit Fehler ${res.status}`);
  try { return await res.json(); } catch (e) { throw fail(e) || new Error(`${host} schickt ungültige Daten`); }
}

// Aborts when no data arrives for limits.idle ms: a connection that hangs without closing would never end.
function idleWatch() {
  const ac = new AbortController();
  let timer;
  const kick = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), limits.idle); };
  kick();
  return { signal: ac.signal, kick, stop: () => clearTimeout(timer) };
}

const MAX_JAR = 512 << 20; // a mod or the Fabric launcher is far smaller; this stops a download that never ends
async function getBuffer(url, onProgress = () => {}, max = MAX_JAR) {
  const w = idleWatch();
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: w.signal });
    if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status}): ${url}`);
    const total = Number(res.headers.get('content-length')) || 0;
    if (total > max) throw new Error('Die Datei ist zu groß für den Download');
    const chunks = [];
    let done = 0;
    for await (const c of res.body) {
      w.kick();
      chunks.push(c);
      done += c.length;
      if (done > max) throw new Error('Die Datei ist zu groß für den Download');
      onProgress(total ? done / total : 0, done);
    }
    return Buffer.concat(chunks.map(c => Buffer.from(c)));
  } catch (e) {
    throw w.signal.aborted ? new Error(HUNG) : e;
  } finally { w.stop(); }
}

const firstStable = list => (list.find(v => v.stable) || {}).version;

// --- Java ---------------------------------------------------------------

// "java -version" prints e.g. openjdk version "21.0.2" or java version "1.8.0_402" (to stderr). 0 = not found.
const parseJavaMajor = text => {
  const m = String(text).match(/version "(\d+)(?:\.(\d+))?/);
  return !m ? 0 : m[1] === '1' ? Number(m[2]) || 0 : Number(m[1]);
};
// `java` on PATH (installed by hand, SDKMAN, ...): its major version, cached for a minute since checks() runs often.
const pathJava = { run: () => spawnSync('java', ['-version'], { encoding: 'utf8', timeout: 5000 }), at: 0, major: 0 };
function pathJavaMajor() {
  if (Date.now() - pathJava.at < 60000) return pathJava.major;
  let r = {};
  try { r = pathJava.run() || {}; } catch {} // no java on PATH
  pathJava.major = parseJavaMajor(`${r.stderr || ''}${r.stdout || ''}`);
  pathJava.at = Date.now();
  return pathJava.major;
}

// Debian/Ubuntu layout: /usr/lib/jvm/java-25-openjdk-amd64 (or -arm64, temurin-25-jre, java-1.21.0-openjdk-amd64, ...).
// Exact major first, else the smallest newer one: Java runs older bytecode, e.g. MC 1.20.1 (Java 17) on Java 21.
// Then `java` on PATH if it is new enough. '' = no suitable Java.
function findJava(major, root = '/usr/lib/jvm') {
  if (process.platform === 'win32' || !major) return 'java';
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch {} // no folder: nothing found
  const found = dirs.map(d => ({ d, v: Number((d.match(/-(?:1\.)?(\d+)(?=[.-]|$)/) || [])[1]) }))
    .filter(x => x.v >= major && fs.existsSync(path.join(root, x.d, 'bin', 'java')))
    .sort((a, b) => a.v - b.v || a.d.localeCompare(b.d));
  if (found.length) return path.join(root, found[0].d, 'bin', 'java');
  return pathJavaMajor() >= major ? 'java' : '';
}
const javaBin = (major, root) => findJava(major, root) || 'java';

async function javaMajorFor(mc) {
  const manifest = await getJson(api.mojang);
  const entry = (manifest.versions || []).find(v => v.id === mc);
  if (!entry) return 0;
  const info = await getJson(entry.url);
  return (info.javaVersion && info.javaVersion.majorVersion) || 0;
}

// --- server.properties --------------------------------------------------

// Java's Properties format: Minecraft writes \: \= \\ and \uXXXX, and reads a raw trailing \ as "continue on the
// next line". Values are written with \\ and \uXXXX for anything non-ASCII (older versions read the file as latin1).
const unescapeProp = v => v.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (m, c) => (c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : { t: '\t', n: '\n', r: '\r', f: '\f' }[c] ?? c));
const escapeProp = v => String(v).replace(/\\/g, '\\\\').replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function parseProps(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*([^#!=\s][^=]*?)\s*=(.*)$/);
    if (m) out[m[1]] = unescapeProp(m[2]);
  }
  return out;
}

// Replaces values in place, appends new keys, keeps comments and unknown keys.
function patchProps(text, values) {
  const left = { ...values };
  const lines = String(text || '').split(/\r?\n/).filter((l, i, a) => l || i < a.length - 1);
  const out = lines.map(line => {
    const m = line.match(/^\s*([^#!=\s][^=]*?)\s*=/);
    if (!m || !(m[1] in left)) return line;
    const v = left[m[1]];
    delete left[m[1]];
    return `${m[1]}=${escapeProp(v)}`;
  });
  for (const [k, v] of Object.entries(left)) out.push(`${k}=${escapeProp(v)}`);
  return out.join('\n') + '\n';
}

const propsFile = () => path.join(serverDir(), 'server.properties');
// while "whitelist on|off" runs, `held` is what the panel wants in the file: the game may overwrite it in between
let held = null;
const diskProps = () => { try { return fs.readFileSync(propsFile(), 'utf8'); } catch { return ''; } };
const readProps = () => held ?? diskProps();
function writeProps(text) {
  ini.replaceFile(propsFile(), text);
  if (held !== null) held = text;
}

const PROP_DEFAULTS = {
  motd: 'Minecraft Server', 'max-players': '10', 'online-mode': 'true', 'white-list': 'false',
  difficulty: 'normal', gamemode: 'survival', 'level-seed': '', 'view-distance': '10',
};

function ensureServerFiles() {
  fs.mkdirSync(modsDir(), { recursive: true });
  fs.writeFileSync(path.join(serverDir(), 'eula.txt'), 'eula=true\n');
  const current = parseProps(readProps());
  const missing = Object.fromEntries(Object.entries(PROP_DEFAULTS).filter(([k]) => !(k in current)));
  writeProps(patchProps(readProps(), { ...missing, 'server-port': PORT }));
}

// --- lifecycle ----------------------------------------------------------

function checks() {
  const s = state();
  const installed = fs.existsSync(path.join(serverDir(), JAR)) && !!s.mcVersion;
  const missing = [];
  if (process.platform !== 'win32' && s.javaMajor && !findJava(s.javaMajor))
    missing.push(`Java ${s.javaMajor} (openjdk-${s.javaMajor}-jre-headless)`);
  return {
    installed, version: installed ? `${s.mcVersion} (Fabric ${s.loaderVersion})` : '', missing,
    mcVersion: s.mcVersion || '', wanted: s.wantedVersion || '', note: installed ? [s.installNote, levelWarning()].filter(Boolean).join(' ') : '',
  };
}

// Hint for newer versions: answered from a cache (6 h, offline retry after 10 min), the lookup runs in the background.
const hint = { at: 0, retry: 0, mc: '', loader: '', games: [] };
async function refreshHint() {
  hint.retry = Date.now() + 10 * 60e3;
  try {
    const [games, loaders] = await Promise.all([getJson(`${api.fabric}/versions/game`), getJson(`${api.fabric}/versions/loader`)]);
    Object.assign(hint, { at: Date.now(), mc: firstStable(games) || '', loader: firstStable(loaders) || '', games });
  } catch {} // offline: the old hint stays, retry in 10 minutes
}
const cmpVer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
function updateHint() {
  if (Date.now() - hint.at > 6 * 3600e3 && Date.now() > hint.retry) refreshHint();
  const s = state();
  const out = { have: s.mcVersion || '', latest: hint.mc, newer: false, note: '' };
  if (!s.mcVersion || !hint.mc) return out;
  const cmp = cmpVer;
  if (/^\d+(\.\d+){1,2}$/.test(s.mcVersion) && cmp(hint.mc, s.mcVersion) > 0) {
    out.newer = true;
    out.note = `Neuere Version verfügbar: ${hint.mc} (installiert: ${s.mcVersion}). Unter „Einstellungen“ → Minecraft-Version wählen und auf „Aktualisieren“ klicken. Dabei sichert das Panel die Welt und installiert die Mods neu.`;
  } else if (hint.loader && s.loaderVersion && cmp(hint.loader, s.loaderVersion) > 0) {
    Object.assign(out, { have: s.loaderVersion, latest: hint.loader, newer: true,
      note: `Neuerer Fabric-Loader verfügbar: ${hint.loader} (installiert: ${s.loaderVersion}). Auf „Aktualisieren“ klicken, die Minecraft-Version bleibt gleich.` });
  }
  return out;
}

let installing = false; // start() must not run while the server files are being replaced
async function install(...args) {
  if (installing) throw new Error('Läuft schon');
  installing = true;
  try { return await queued(() => installFiles(...args)); } finally { installing = false; }
}

const worldExists = () => worldFolders().some(f => fs.existsSync(path.join(serverDir(), f)));

// Jars in mods/ that the panel didn't install (uploads) go to mods-deaktiviert/: built for the old version,
// they would stop the server from starting. Returns the moved names.
function disableUploads(trackedFiles) {
  const off = path.join(serverDir(), 'mods-deaktiviert');
  let names = [];
  try { names = fs.readdirSync(modsDir()).filter(f => f.endsWith('.jar') && !trackedFiles.includes(f)); } catch {} // no mods folder yet
  for (const n of names) {
    fs.mkdirSync(off, { recursive: true });
    let dest = path.join(off, n);
    for (let i = 2; fs.existsSync(dest); i++) dest = path.join(off, n.replace(/\.jar$/, `-${i}.jar`));
    fs.renameSync(path.join(modsDir(), n), dest);
  }
  return names;
}

async function installFiles(onProgress = () => {}, onStep = () => {}) {
  if (proc.status().running) throw new Error('Stoppe zuerst den Minecraft-Server');
  onStep('Suche Minecraft- und Fabric-Versionen …');
  const before = state();
  const wanted = (before.wantedVersion || '').trim();
  const games = await getJson(`${api.fabric}/versions/game`);
  // empty field: keep the installed version (only the Fabric loader is updated); first install: newest stable
  const mc = wanted || before.mcVersion || firstStable(games);
  if (!games.some(g => g.version === mc)) throw new Error(`Minecraft-Version "${mc}" gibt es bei Fabric nicht`);
  const loader = firstStable(await getJson(`${api.fabric}/versions/loader`));
  const installer = firstStable(await getJson(`${api.fabric}/versions/installer`));
  if (!loader || !installer) throw new Error('Keine stabile Fabric-Version gefunden');
  const change = !!before.mcVersion && before.mcVersion !== mc;

  onStep(`Prüfe benötigte Java-Version für ${mc} …`);
  const known = before.mcVersion === mc && before.javaMajor;
  const javaMajor = await javaMajorFor(mc).catch(e => {
    if (known) return known;
    throw new Error(`Die nötige Java-Version für ${mc} konnte nicht geprüft werden (${e.message}). Bitte noch mal versuchen.`);
  }) || known || 21;

  onStep(`Lade Fabric-Server ${mc} (Loader ${loader}) …`);
  const jar = await getBuffer(`${api.fabric}/versions/loader/${encodeURIComponent(mc)}/${loader}/${installer}/server/jar`, onProgress);
  if (before.mcVersion !== mc && levelWarning()) proc.push(`[Panel] ${levelWarning()}`); // no backup before this update
  // the new version converts the world on its first start, and the old one can't open it afterwards
  if (before.mcVersion !== mc && worldExists()) { // also when state.json is damaged and the version unknown
    onStep(`Sichere die Welt vor dem Wechsel auf ${mc} …`);
    await locked(() => createBackupUnlocked('vor-update'));
  }
  fs.mkdirSync(serverDir(), { recursive: true });
  fs.writeFileSync(path.join(serverDir(), JAR + '.tmp'), jar);
  fs.renameSync(path.join(serverDir(), JAR + '.tmp'), path.join(serverDir(), JAR));
  // Fabric caches vanilla server + libraries per version; stale cache breaks a version change.
  if (before.mcVersion !== mc || before.loaderVersion !== loader) fs.rmSync(path.join(serverDir(), '.fabric'), { recursive: true, force: true });
  const notes = [];
  // mods still to be loaded for this version; kept in the state so a failed download can be retried
  let reload = before.pendingMods || [];
  if (change) {
    // Mods are built for one game version: the panel's own ones are loaded again for the new version below.
    const tracked = readTracked();
    reload = [...new Map([...reload, ...Object.entries(tracked).filter(([id, t]) => id !== FABRIC_API && [t.file, t.file + '.disabled'].some(f => fs.existsSync(modPath(f)))).map(([id, t]) => [id, t.title || id])])];
    const off = Object.entries(tracked).filter(([, t]) => t.disabled || fs.existsSync(modPath(t.file + '.disabled'))).map(([id]) => id);
    saveState({ pendingMods: reload, disabledMods: [...new Set([...(before.disabledMods || []), ...off])] }); // before the jars go
    const moved = disableUploads(Object.values(tracked).map(t => t.file));
    if (moved.length) notes.push(`Hochgeladene Mods liegen jetzt in mods-deaktiviert/, weil sie wohl nicht zu ${mc} passen: ${moved.join(', ')}.`);
    for (const f of Object.values(tracked)) for (const n of [f.file, f.file + '.disabled']) fs.rmSync(path.join(modsDir(), n), { force: true });
    fs.rmSync(path.join(serverDir(), 'mods-alt'), { recursive: true, force: true }); // old-version jars are useless now
    writeJson(modsFile(), {});
  }
  saveState({ mcVersion: mc, loaderVersion: loader, installerVersion: installer, javaMajor, installNote: '' });
  ensureServerFiles();

  if (reload.length) onStep(`Lade die Mods für Minecraft ${mc} …`);
  const lost = [], failed = [], pending = [];
  for (const [id, title] of reload) {
    if (readTracked()[id]) continue; // came along as a dependency of another one
    try { await installModNow(id); } catch (e) {
      // "no build for this version" (resolve) vs. Modrinth unreachable, broken download …
      if (/keine (Fabric-)?Version/.test(e.message)) lost.push(title); else { failed.push(`${title} (${e.message})`); pending.push([id, title]); }
    }
  }
  if (lost.length) notes.push(`Für Minecraft ${mc} gibt es keine passende Version von: ${lost.join(', ')}. Diese Mods sind entfernt.`);
  if (failed.length) notes.push(`Konnte nicht geladen werden: ${failed.join(', ')}. Klick unter „Übersicht“ noch mal auf „Aktualisieren“.`);

  onStep('Installiere Fabric API …');
  let apiError = null;
  try { await installModNow(FABRIC_API); } catch (e) { apiError = e; notes.push('Fabric API fehlt. Klick unter „Übersicht“ noch mal auf „Aktualisieren“.'); }
  // switched-off mods stay off; ones still waiting for their download are remembered
  const off = state().disabledMods || [];
  for (const id of off) {
    const t = readTracked()[id];
    if (t && !t.disabled) await setEnabledNow(diskName(t), false);
  }
  saveState({ installNote: notes.join(' '), pendingMods: pending, disabledMods: off.filter(id => pending.some(([p]) => p === id)) });
  for (const n of notes) proc.push(`[Panel] ${n}`);
  if (apiError) throw new Error(`Server installiert, aber Fabric API fehlt (${apiError.message}). Klick noch mal auf „Aktualisieren“.`);
  onProgress(1, jar.length);
  return `${mc} (Fabric ${loader})${notes.length ? `. ${notes.join(' ')}` : ''}`;
}

function start() {
  if (installing) throw new Error('Gerade wird installiert, bitte kurz warten');
  const c = checks();
  if (!c.installed) throw new Error('Minecraft ist noch nicht installiert');
  if (proc.status().running) throw new Error('Minecraft läuft bereits');
  if (restoring) throw new Error('Gerade wird ein Backup wiederhergestellt. Warte kurz.');
  // tar would read a world the server is writing: wait, so autostart and schedule are not lost to the daily backup
  if (backupBusy) {
    const n = stops;
    return backupDone.then(() => {
      if (stops !== n) throw new Error('Start abgebrochen, weil Stopp gedrückt wurde');
      return start();
    });
  }
  if (c.missing.length) throw new Error(`Es fehlt: ${c.missing.join(', ')}`);
  ensureServerFiles();
  const mem = resources.get('minecraft').ramMb || defaultMemory();
  stopping = false;
  proc.push(`[Panel] Starte Minecraft ${state().mcVersion} mit ${mem} MB RAM. Beim ersten Start lädt Fabric den Server nach, das dauert etwas.`);
  proc.start(...resources.wrap('minecraft', javaBin(state().javaMajor), [...jvmArgs(mem, !!resources.get('minecraft').ramMb), '-jar', JAR, 'nogui'], proc.push), { cwd: serverDir() });
}

// Runtime tuning, all in one place: set JVM_TUNING to false to go back to the plain flags (G1 + short pauses).
// G1 is kept: generational ZGC (Java 21+) needs more RAM/CPU headroom and has no clear gain at 2-20 players.
// Only options that exist in Java 17 to 25 (an unknown one would stop the JVM from starting).
const JVM_TUNING = true;
// Aikar's G1 set for heaps under 12 GB (https://docs.papermc.io/paper/aikars-flags); experimental flags need the unlock first.
const JVM_AIKAR = ['-XX:+UnlockExperimentalVMOptions', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20', '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4', '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90', '-XX:G1RSetUpdatingPauseTimePercent=5', '-XX:SurvivorRatio=32', '-XX:MaxTenuringThreshold=1'];

// mem MB; limited: the user set a RAM limit (then the heap is fixed at that size, no resizing while playing).
// Without tuning (or without a limit) -Xms stays 1 GB. -Xmx never goes above total RAM minus 1 GB (room for the OS and Wine/other games).
// AlwaysPreTouch (heap memory is taken at start, no page faults later) only if it is at most half of the free RAM.
function jvmArgs(mem, limited, { total = os.totalmem(), free = os.freemem(), tuning = JVM_TUNING } = {}) {
  mem = Math.max(512, Math.min(mem, Math.floor(total / 1048576) - 1024));
  if (!tuning) return [`-Xms${Math.min(1024, mem)}M`, `-Xmx${mem}M`, ...JVM_FLAGS];
  const pre = mem * 1048576 <= free / 2 ? ['-XX:+AlwaysPreTouch'] : [];
  return [`-Xms${limited ? mem : Math.min(1024, mem)}M`, `-Xmx${mem}M`, ...JVM_FLAGS, ...JVM_AIKAR, ...pre];
}
const JVM_FLAGS = ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+DisableExplicitGC', '-XX:+PerfDisableSharedMem'];

// Saving a big world can take a while; signals only after a minute.
let stops = 0; // a Stop while a start waits for a backup cancels that start
const stop = () => { stops++; return proc.stop({ stopCommand: 'stop', grace: 60000 }); };

async function command(text) { proc.write(String(text).replace(/^\//, '')); }

const LIST_RE = /There are (\d+) of a max(?: of)? (\d+) players online:?\s*(.*)/;
function parseList(line) {
  const m = String(line).match(LIST_RE);
  if (!m) return null;
  return m[3].split(',').map(s => s.trim()).filter(Boolean).map(name => ({ name }));
}

// Waiting players() calls; the reply is taken in the proc filter above.
const listWaiters = [];
function players() {
  if (!proc.status().running) return Promise.resolve([]);
  return new Promise(resolve => {
    const done = list => {
      clearTimeout(timer);
      const i = listWaiters.indexOf(done);
      if (i >= 0) listWaiters.splice(i, 1);
      resolve(list);
    };
    // no reply: all waiters give up together, so the next call sends "list" again
    const timer = setTimeout(() => [...listWaiters].forEach(w => w([])), 2000);
    // one "list" for all who wait: the reply to a second one would find nobody and show in the console
    if (listWaiters.push(done) > 1) return;
    try { proc.write('list', { quiet: true }); } catch { done([]); }
  });
}

// --- settings -----------------------------------------------------------

const BOOL = v => (/^(true|1|on|yes)$/i.test(String(v)) ? 'true' : 'false');

function settingsFields() {
  const p = { ...PROP_DEFAULTS, ...parseProps(readProps()) };
  const s = state();
  return [
    { key: 'motd', label: 'Servername (MOTD)', type: 'text', value: p.motd },
    { key: 'max-players', label: 'Max. Spieler', type: 'number', value: p['max-players'] },
    { key: 'gamemode', label: 'Spielmodus', type: 'select', value: p.gamemode,
      options: [['survival', 'Überleben'], ['creative', 'Kreativ'], ['adventure', 'Abenteuer'], ['spectator', 'Zuschauer']] },
    { key: 'difficulty', label: 'Schwierigkeit', type: 'select', value: p.difficulty,
      options: [['peaceful', 'Friedlich'], ['easy', 'Einfach'], ['normal', 'Normal'], ['hard', 'Schwer']] },
    { key: 'view-distance', label: 'Sichtweite (Chunks)', type: 'number', value: p['view-distance'] },
    { key: 'level-seed', label: 'Welt-Seed', type: 'text', value: p['level-seed'], hint: 'Wirkt nur bei einer neuen Welt' },
    { key: 'online-mode', label: 'Nur echte Minecraft-Accounts', type: 'check', value: p['online-mode'] === 'true' },
    { key: 'white-list', label: 'Whitelist an', type: 'check', value: p['white-list'] === 'true', hint: 'Spieler trägst du unter „Übersicht“ in die Whitelist ein' },
    { key: 'pvp', label: 'Spieler können sich angreifen (PvP)', type: 'check', value: p.pvp !== 'false' },
    { key: 'allow-flight', label: 'Fliegen erlauben (für Mods wie Jetpacks)', type: 'check', value: p['allow-flight'] === 'true' },
    { key: 'hardcore', label: 'Hardcore (ein Leben)', type: 'check', value: p.hardcore === 'true', hint: 'Wirkt nur bei einer neuen Welt' },
    { key: 'enable-command-block', label: 'Befehlsblöcke erlauben', type: 'check', value: p['enable-command-block'] === 'true' },
    { key: 'spawn-protection', label: 'Spawn-Schutz (Blöcke)', type: 'number', value: p['spawn-protection'] ?? '16', hint: '0 = aus' },
    { key: 'simulation-distance', label: 'Simulationsweite (Chunks)', type: 'number', value: p['simulation-distance'] ?? '10' },
    { key: 'mcVersion', label: 'Minecraft-Version', type: 'text', value: s.wantedVersion || '',
      hint: `Leer = installierte Version behalten (beim ersten Installieren die neueste). Installiert: ${s.mcVersion || '–'}. Zum Wechseln den Server stoppen und unter „Übersicht“ auf „Aktualisieren“ klicken. Vorher macht das Panel ein Backup der Welt.` },
  ];
}

function saveSettings(values = {}) {
  const shown = Object.fromEntries(settingsFields().map(f => [f.key, f]));
  const num = (key, min, max) => {
    const n = Number(values[key]);
    // an unchanged value (e.g. set by hand in server.properties) must not block saving the other fields
    if (String(values[key]).trim() === String(shown[key]?.value ?? '')) return String(values[key]).trim();
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${shown[key]?.label || key}: bitte eine Zahl von ${min} bis ${max}`);
    return n;
  };
  const props = {};
  if ('motd' in values) props.motd = String(values.motd).replace(/[\r\n]/g, ' ').slice(0, 150);
  if ('max-players' in values) props['max-players'] = num('max-players', 1, 1000);
  if ('view-distance' in values) props['view-distance'] = num('view-distance', 2, 32);
  if ('gamemode' in values) {
    if (!['survival', 'creative', 'adventure', 'spectator'].includes(values.gamemode)) throw new Error('Unbekannter Spielmodus');
    props.gamemode = values.gamemode;
  }
  if ('difficulty' in values) {
    if (!['peaceful', 'easy', 'normal', 'hard'].includes(values.difficulty)) throw new Error('Unbekannte Schwierigkeit');
    props.difficulty = values.difficulty;
  }
  if ('level-seed' in values) props['level-seed'] = String(values['level-seed']).replace(/[\r\n]/g, '');
  if ('online-mode' in values) props['online-mode'] = BOOL(values['online-mode']);
  if ('white-list' in values) props['white-list'] = BOOL(values['white-list']);
  for (const k of ['pvp', 'allow-flight', 'hardcore', 'enable-command-block']) if (k in values) props[k] = BOOL(values[k]);
  if ('spawn-protection' in values) props['spawn-protection'] = num('spawn-protection', 0, 1000);
  if ('simulation-distance' in values) props['simulation-distance'] = num('simulation-distance', 2, 32);
  const patch = {};
  if ('mcVersion' in values) {
    const v = String(values.mcVersion).trim();
    if (v && !/^[\w.\-]+$/.test(v)) throw new Error('Ungültige Minecraft-Version');
    // shortcut: checked against Fabric's list only while it is cached (offline the shape check above has to do)
    if (v && hint.games.length && !hint.games.some(g => g.version === v)) throw new Error(`Unbekannte Minecraft-Version: ${v}`);
    patch.wantedVersion = v;
  }
  fs.mkdirSync(serverDir(), { recursive: true });
  const current = parseProps(readProps());
  const missing = Object.fromEntries(Object.entries(PROP_DEFAULTS).filter(([k]) => !(k in current)));
  // white-list defaults to true in new versions, so it is always written explicitly
  writeProps(patchProps(readProps(), { ...missing, ...props, 'server-port': PORT }));
  if (Object.keys(patch).length) saveState(patch);
}

// --- networking ---------------------------------------------------------

const tunnels = () => [{ key: 'game', label: 'Minecraft', portType: 'tcp', tunnelType: 'minecraft-java', localPort: PORT }];
const applyPublicPorts = () => {}; // playit forwards to 25565, nothing to change
const usePlayit = () => {};
const routerPorts = () => [{ proto: 'tcp', port: PORT }];
const connectHint = address => address
  ? `In Minecraft (Java, Version ${state().mcVersion || 'passend'}) auf „Mehrspieler“ → „Server hinzufügen“ und ${address} eintragen.`
  : `Im selben Netzwerk: Mehrspieler → Direkt verbinden → IP dieses Servers (Port ${PORT}).`;

// --- mods (Modrinth) ----------------------------------------------------

const q = v => encodeURIComponent(JSON.stringify(v));

const CATEGORIES = ['adventure', 'decoration', 'economy', 'equipment', 'food', 'game-mechanics', 'library', 'magic', 'management', 'minigame', 'mobs', 'optimization', 'social', 'storage', 'technology', 'transportation', 'utility', 'worldgen'];
const SORTS = ['relevance', 'downloads', 'updated', 'newest'];
async function search(query = '', offset = 0, opts = {}) {
  const mc = state().mcVersion;
  const facets = [['project_type:mod'], ['categories:fabric']];
  if (CATEGORIES.includes(opts.category)) facets.push([`categories:${opts.category}`]);
  if (mc) facets.push([`versions:${mc}`]);
  const index = SORTS.includes(opts.sort) ? opts.sort : 'relevance';
  const url = `${api.modrinth}/search?query=${encodeURIComponent(query)}&facets=${q(facets)}&index=${index}&offset=${Number(offset) || 0}&limit=20`;
  const r = await getJson(url);
  const tracked = readTracked();
  return {
    hits: (r.hits || []).filter(h => h.server_side !== 'unsupported').map(h => ({
      id: h.project_id, name: h.title, description: h.description, icon: h.icon_url, downloads: h.downloads, installed: !!tracked[h.project_id] && fs.existsSync(modPath(diskName(tracked[h.project_id]))),
    })),
    total: r.total_hits || 0,
    next: (Number(offset) || 0) + (r.hits || []).length, // offset of the next page, hits without server support are cut after counting
  };
}

const pickVersion = versions => {
  const sorted = [...versions].sort((a, b) => String(b.date_published).localeCompare(String(a.date_published)));
  return sorted.find(v => v.version_type === 'release') || sorted[0];
};

async function newestVersion(projectId, mc) {
  const list = await getJson(`${api.modrinth}/project/${encodeURIComponent(projectId)}/version?loaders=${q(['fabric'])}&game_versions=${q([mc])}`);
  return pickVersion(list);
}

// Walks required dependencies; one version per project, first (requested) wins.
async function resolve(projectId, mc) {
  const picked = new Map();
  const queue = [{ projectId }];
  while (queue.length) {
    const { projectId: pid, versionId } = queue.shift();
    if (pid && picked.has(pid)) continue;
    let v = versionId ? await getJson(`${api.modrinth}/version/${encodeURIComponent(versionId)}`) : await newestVersion(pid, mc);
    // a pinned dependency can be a build for another Minecraft version: the server would not start with it
    if (versionId && v?.game_versions && !v.game_versions.includes(mc)) v = await newestVersion(v.project_id, mc);
    // nor an older build over a newer one that is installed: other mods may need it
    const have = versionId && v && readTracked()[v.project_id];
    if (have?.versionId && have.versionId !== v.id) {
      const cur = await getJson(`${api.modrinth}/version/${encodeURIComponent(have.versionId)}`).catch(() => null);
      if (cur?.game_versions?.includes(mc) && cur.date_published > v.date_published) v = cur;
    }
    if (!v) {
      if (pid === projectId) throw new Error(`Für Minecraft ${mc} gibt es keine Fabric-Version dieses Mods`);
      throw new Error(`Benötigter Mod ${pid} hat keine Version für Minecraft ${mc}`);
    }
    if (picked.has(v.project_id)) continue;
    picked.set(v.project_id, v);
    for (const d of v.dependencies || []) {
      if (d.dependency_type !== 'required' || (!d.project_id && !d.version_id)) continue; // only a file name: nothing to load
      if (d.project_id && picked.has(d.project_id)) continue;
      queue.push({ projectId: d.project_id, versionId: d.version_id });
    }
  }
  return [...picked.values()];
}

// Files come from Modrinth's CDN (the API base itself is allowed too, for tests against a local server).
function downloadAllowed(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' && (u.hostname === 'modrinth.com' || u.hostname.endsWith('.modrinth.com'))) || u.origin === new URL(api.modrinth).origin;
  } catch { return false; }
}

const safeFile = n => path.basename(String(n)).replace(/[^\w.\- +()]/g, '_');

// Mod installs, removals and the server install run one after another: two at once would each write
// their own mods.json, and the first mod would be missing afterwards.
let modQueue = Promise.resolve();
function queued(fn) {
  const run = modQueue.then(fn, fn);
  modQueue = run.catch(() => {});
  return run;
}

async function installMod(projectId, onProgress) {
  if (installing) throw new Error('Gerade wird Minecraft installiert, bitte kurz warten');
  return queued(() => installModNow(projectId, onProgress, true));
}

const sha512 = buf => crypto.createHash('sha512').update(buf).digest('hex');
const modPath = n => path.join(modsDir(), n);
const altDir = () => path.join(serverDir(), 'mods-alt');
// a mod's name on disk: switched-off mods end in .jar.disabled
const diskName = t => (t.disabled ? t.file + '.disabled' : t.file);

async function installModNow(projectId, onProgress = () => {}, enableDeps = false) {
  const mc = state().mcVersion;
  if (!mc) throw new Error('Installiere zuerst den Minecraft-Server');
  const versions = await resolve(projectId, mc);
  fs.mkdirSync(modsDir(), { recursive: true });
  // Download and verify everything first, so a bad file leaves mods/ untouched.
  const got = [], staged = [], names = [];
  let tracked;
  const known = readTracked();
  // every new jar is on disk before an old one is touched (a full disk must cost nothing)
  try {
    for (const [i, v] of versions.entries()) {
      const file = (v.files || []).find(f => f.primary) || (v.files || [])[0];
      if (!file) throw new Error(`Mod ${v.name || v.project_id}: keine Datei`);
      if (!downloadAllowed(file.url)) throw new Error(`Mod ${v.name || v.project_id}: Download-Adresse gehört nicht zu Modrinth`);
      // Modrinth publishes sha512 and sha1 of every file: without one nothing is installed, with one it must match
      const [algo, want] = file.hashes?.sha512 ? ['sha512', file.hashes.sha512] : file.hashes?.sha1 ? ['sha1', file.hashes.sha1] : [];
      if (!want) throw new Error(`Mod ${v.name || v.project_id}: Modrinth nennt keine Prüfsumme, die Datei wird nicht installiert`);
      const old = known[v.project_id];
      // exactly this file is already there (a current dependency): nothing to download
      if (old && algo === 'sha512' && old.hash === String(want).toLowerCase() && fs.existsSync(modPath(diskName(old)))) continue;
      const buf = await getBuffer(file.url, p => onProgress((i + p) / versions.length));
      if (crypto.createHash(algo).update(buf).digest('hex') !== String(want).toLowerCase()) throw new Error(`Prüfsumme von ${file.filename} stimmt nicht, Download beschädigt`);
      // an update keeps title and icon (the update check just refreshed them): one request less per mod, Modrinth limits them
      const info = old?.title ? old : await projectInfo(v);
      // written right away: all jars of a mod with its dependencies would not fit in memory
      const tmp = modPath(`${projectId.replace(/\W/g, '')}~${safeFile(file.filename)}.tmp`); // two updates may share a dependency
      staged.push(tmp);
      fs.mkdirSync(modsDir(), { recursive: true });
      fs.writeFileSync(tmp, buf);
      got.push({ v, file, hash: sha512(buf), info });
    }
    // read again right before writing, without an await in between
    tracked = readTracked();
    // mods/ may have been replaced during the downloads (restore, import): then no old jar is moved away
    if (!staged.every(f => fs.existsSync(f))) throw new Error('Der Mods-Ordner wurde während des Downloads ersetzt. Bitte noch mal installieren.');
    for (const [i, { v, file, hash, info }] of got.entries()) {
      const name = safeFile(file.filename);
      const old = tracked[v.project_id];
      // another update of this batch brought the same file: moving it away as "the old one" would lose the real old one
      if (old?.hash === hash && fs.existsSync(modPath(diskName(old)))) continue;
      let prev = old?.prev;
      if (old && fs.existsSync(modPath(diskName(old)))) {
        // the replaced jar stays once in mods-alt/ for "Zurücksetzen"; the one before it is dropped
        fs.mkdirSync(altDir(), { recursive: true });
        if (prev) fs.rmSync(path.join(altDir(), prev.file), { force: true });
        fs.renameSync(modPath(diskName(old)), path.join(altDir(), old.file));
        prev = { file: old.file, version: old.version, hash: old.hash, versionId: old.versionId };
      }
      const dest = modPath(old?.disabled ? name + '.disabled' : name);
      fs.renameSync(staged[i], dest);
      tracked[v.project_id] = {
        file: name, title: info.title, version: v.version_number || '', versionId: v.id, hash, icon: info.icon || '', description: info.description || '',
        ...(old?.disabled && { disabled: true }), ...(prev && { prev }),
      };
      names.push(info.title);
    }
    writeJson(modsFile(), tracked);
  } finally { for (const f of staged) fs.rmSync(f, { force: true }); }
  // a switched-off dependency would keep the server from starting
  if (enableDeps && !tracked[projectId]?.disabled) for (const v of versions) {
    const t = tracked[v.project_id];
    if (t?.disabled && fs.existsSync(modPath(diskName(t)))) setEnabledNow(diskName(t), true);
  }
  onProgress(1);
  return names;
}

async function projectInfo(v) {
  try {
    const p = await getJson(`${api.modrinth}/project/${encodeURIComponent(v.project_id)}`);
    return { title: p.title || v.name, icon: p.icon_url || '', description: p.description || '' };
  } catch { return { title: v.name || v.project_id, icon: '', description: '' }; }
}

// What is in mods/: .jar and switched-off .jar.disabled files.
function diskMods() {
  let names = [];
  try { names = fs.readdirSync(modsDir()); } catch {} // no mods folder yet
  return names.filter(n => /\.jar(\.disabled)?$/.test(n)).map(n => ({ name: n, file: n.replace(/\.disabled$/, ''), disabled: n.endsWith('.disabled') }));
}

function listMods() {
  const byFile = Object.fromEntries(Object.values(readTracked()).map(t => [t.file, t]));
  return diskMods().map(m => ({ id: m.name, name: byFile[m.file] ? byFile[m.file].title : m.file, detail: m.disabled ? 'deaktiviert' : byFile[m.file] ? byFile[m.file].version : 'hochgeladen' }));
}

const removeMod = id => queued(() => removeModNow(id));
function removeModNow(id) {
  // the exact name from the mods/ listing: safeFile() would turn "a [1].jar" into a file that doesn't exist
  const name = String(id);
  if (name !== path.basename(name) || !diskMods().some(m => m.name === name)) throw new Error('Mod nicht gefunden');
  fs.rmSync(modPath(name), { force: true });
  const base = name.replace(/\.disabled$/, '');
  const tracked = readTracked();
  for (const [k, t] of Object.entries(tracked)) if (t.file === base) { if (t.prev) fs.rmSync(path.join(altDir(), t.prev.file), { force: true }); delete tracked[k]; }
  writeJson(modsFile(), tracked);
}

// --- mod panel: update detection, switch on/off, roll back -----------------

const hashed = new Map(); // file + size + mtime -> sha512, so unchanged jars are read once
const hashKey = (name, st) => `${name}:${st.size}:${st.mtimeMs}`;
function remember(k, buf) {
  if (hashed.size >= 500) hashed.delete(hashed.keys().next().value); // every changed jar adds a key: bounded
  hashed.set(k, sha512(buf));
}
function hashOf(name) {
  const k = hashKey(name, fs.statSync(modPath(name)));
  if (!hashed.has(k)) remember(k, fs.readFileSync(modPath(name)));
  return hashed.get(k);
}
// the same, read in the background: hundreds of jars at once froze the panel
async function warmHash(name) {
  try {
    const k = hashKey(name, await fs.promises.stat(modPath(name)));
    if (!hashed.has(k)) remember(k, await fs.promises.readFile(modPath(name)));
  } catch {} // removed meanwhile
}
const TTL = 5 * 60e3;
const check = { key: '', at: 0, data: null }; // data: base file name -> { from: hash, update, missing }

// One batch call asks Modrinth who our jars are, one what the newest build for this game version is.
// Recognised jars become managed (version, hash, icon filled in), the rest stays "hochgeladen".
async function checkMods(force = false) {
  const mc = state().mcVersion;
  if (!mc) throw new Error('Installiere zuerst den Minecraft-Server');
  for (const m of diskMods()) await warmHash(m.name);
  const mods = diskMods().map(m => ({ ...m, hash: hashOf(m.name) }));
  const key = mc + '|' + mods.map(m => m.hash).sort().join();
  if (force || check.key !== key || Date.now() - check.at > TTL) {
    const body = { hashes: [...new Set(mods.map(m => m.hash))], algorithm: 'sha512' };
    let known = {}, latest = {};
    if (body.hashes.length) {
      [known, latest] = await Promise.all([
        getJson(`${api.modrinth}/version_files`, body),
        getJson(`${api.modrinth}/version_files/update`, { ...body, loaders: ['fabric'], game_versions: [mc] }),
      ]);
    }
    const have = new Set([...Object.keys(readTracked()), ...Object.values(known).map(v => v.project_id)]);
    const missing = {};
    for (const m of mods) {
      const v = known[m.hash];
      if (v) missing[m.file] = [...new Set((v.dependencies || []).filter(d => d.dependency_type === 'required' && d.project_id && !have.has(d.project_id)).map(d => d.project_id))];
    }
    const ids = [...new Set([...Object.values(known).map(v => v.project_id), ...Object.values(missing).flat()])];
    const projects = {};
    if (ids.length) for (const pr of await getJson(`${api.modrinth}/projects?ids=${q(ids)}`)) projects[pr.id] = pr;
    await queued(async () => {
      const tracked = readTracked();
      const now = new Map(diskMods().map(x => [x.file, x]));
      for (const found of mods) {
        const m = now.get(found.file);
        if (!m) continue; // removed meanwhile
        const v = known[found.hash];
        const old = tracked[v?.project_id];
        if (!v || (old && old.file !== m.file && diskMods().some(x => x.file === old.file))) continue; // two jars of one mod: the first stays the managed one
        const pr = projects[v.project_id] || {};
        tracked[v.project_id] = { ...old, file: m.file, title: pr.title || old?.title || v.name || m.file, version: v.version_number || '', versionId: v.id, hash: found.hash,
          icon: pr.icon_url || old?.icon || '', description: pr.description || old?.description || '' };
        if (m.disabled) tracked[v.project_id].disabled = true; else delete tracked[v.project_id].disabled;
      }
      writeJson(modsFile(), tracked);
    });
    const data = {};
    for (const m of mods) {
      const k = known[m.hash], l = latest[m.hash];
      // shortcut: a newer beta is ignored while a release is installed (installs pick releases first), upgrade with a per-project lookup
      const newer = k && l && l.id !== k.id && String(l.date_published) > String(k.date_published) && (l.version_type === 'release' || k.version_type !== 'release');
      data[m.file] = { from: m.hash, update: newer ? { id: l.id, version: l.version_number } : null, missing: (missing[m.file] || []).map(id => ({ id, title: projects[id]?.title || id })) };
    }
    Object.assign(check, { key, at: Date.now(), data });
  }
  return modsView();
}

// Offline: disk + mods.json + the last check (only for jars that did not change since).
function modsView() {
  const byFile = Object.fromEntries(Object.entries(readTracked()).map(([id, t]) => [t.file, { id, ...t }]));
  const mods = diskMods().map(m => {
    const t = byFile[m.file], c = check.data?.[m.file];
    const fresh = !!c && c.from === hashOf(m.name);
    return {
      id: m.name, projectId: t?.id || '', name: t?.title || m.file.replace(/\.jar$/, ''), version: t?.version || '', description: t?.description || '', icon: t?.icon || '',
      status: m.disabled ? 'disabled' : !t ? 'uploaded' : !fresh ? 'unchecked' : c.update ? 'update' : 'current',
      update: fresh && c.update ? c.update.version : '', missing: fresh ? c.missing : [], rollback: t?.prev ? t.prev.version || t.prev.file : '',
    };
  });
  return { mc: state().mcVersion || '', checkedAt: check.at, mods };
}

const AT_ONCE = 6;
async function updateAll(onProgress = () => {}) {
  const tracked = readTracked();
  const ids = Object.keys(tracked).filter(id => check.data?.[tracked[id].file]?.update && !tracked[id].disabled);
  if (!ids.length) throw new Error('Keine Updates gefunden. Klick zuerst auf „Nach Updates suchen“.');
  const failed = [];
  const done = [];
  const part = ids.map(() => 0);
  const step = (i, p) => { part[i] = p; onProgress(part.reduce((a, b) => a + b, 0) / ids.length); };
  for (let at = 0; at < ids.length; at += AT_ONCE) {
    if (installing) throw new Error('Gerade wird Minecraft installiert, bitte kurz warten');
    await queued(() => Promise.all(ids.slice(at, at + AT_ONCE).map(async (id, n) => {
      if (!readTracked()[id]) return; // removed by hand while this runs: installing it again would bring it back
      try { await installModNow(id, p => step(at + n, p), true); done.push(tracked[id].title); } catch (e) { failed.push(`${tracked[id].title}: ${e.message}`); }
      step(at + n, 1);
    })));
  }
  if (failed.length) throw new Error(`${done.length} von ${ids.length} aktualisiert. Fehler: ${failed.join('; ')}`);
  return done;
}

const setEnabled = (id, on) => queued(() => setEnabledNow(id, on));
function setEnabledNow(id, on) {
  const mod = diskMods().find(m => m.name === String(id));
  if (!mod) throw new Error('Mod nicht gefunden');
  if (mod.disabled === !on) return;
  const target = on ? mod.file : mod.file + '.disabled';
  if (fs.existsSync(modPath(target))) throw new Error(`Es gibt schon eine Datei ${target}`);
  fs.renameSync(modPath(mod.name), modPath(target));
  const tracked = readTracked();
  for (const t of Object.values(tracked)) if (t.file === mod.file) { if (on) delete t.disabled; else t.disabled = true; }
  writeJson(modsFile(), tracked);
}

const rollbackMod = projectId => queued(async () => {
  const tracked = readTracked();
  const t = tracked[String(projectId)];
  const alt = t?.prev && path.join(altDir(), t.prev.file);
  if (!alt || !fs.existsSync(alt)) throw new Error('Es ist keine ältere Version gespeichert');
  fs.rmSync(modPath(diskName(t)), { force: true });
  fs.renameSync(alt, modPath(t.prev.file + (t.disabled ? '.disabled' : '')));
  const { prev, ...rest } = t;
  tracked[projectId] = { ...rest, file: prev.file, version: prev.version || '', versionId: prev.versionId, hash: prev.hash };
  writeJson(modsFile(), tracked);
});

// --- upload: one .jar or a .zip with many ----------------------------------

async function upload(filePath, origName, more) { // more: further jars follow, the last one asks Modrinth
  const name = safeFile(origName || filePath).replace(/\.jar$/i, '.jar'); // Fabric and the list only see ".jar"
  const zip = name.toLowerCase().endsWith('.zip');
  if (!zip && !name.toLowerCase().endsWith('.jar')) throw new Error('Bitte eine Fabric-Mod als .jar hochladen, oder eine .zip mit Mods');
  fs.mkdirSync(modsDir(), { recursive: true });
  const before = Object.keys(readTracked()).length;
  let out;
  if (zip) out = await importZip(filePath);
  else {
    const off = fs.existsSync(modPath(name + '.disabled')); // a new copy of a switched-off mod stays off, no twin
    // over a new file, not into the old one: a running server has the old jar open
    const to = modPath(off ? name + '.disabled' : name);
    try {
      fs.copyFileSync(filePath, to + '.tmp');
      fs.renameSync(to + '.tmp', to);
    } catch (e) {
      if (e.code !== 'EPERM') throw e; // Windows keeps a running server's jar locked
      throw new Error(`${name} wird gerade benutzt. Stoppe zuerst den Minecraft-Server.`);
    } finally { fs.rmSync(to + '.tmp', { force: true }); }
    out = [off ? `${name} (bleibt deaktiviert)` : name];
  }
  if (more && !zip) return out;
  // recognise the new jars by hash, so they become managed; offline they simply stay "hochgeladen"
  const known = await checkMods(true).then(() => Object.keys(readTracked()).length - before, () => 0);
  return zip && known > 0 ? [out[0].replace(/ übernommen/, ` übernommen (${known} von Modrinth erkannt)`)] : out;
}

// Unpacks into a temp folder (files.extract refuses links, path tricks and bombs), keeps every .jar at any depth.
async function importZip(filePath) {
  const tmp = fs.mkdtempSync(path.join(store.paths.tmp, 'mods-zip-'));
  try {
    await files.extract(filePath, tmp);
    const jars = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) { if (e.name !== '__MACOSX') walk(path.join(d, e.name)); }
        else if (/\.jar$/i.test(e.name) && !e.name.startsWith('.')) jars.push(path.join(d, e.name));
      }
    })(tmp);
    if (!jars.length) throw new Error('In der ZIP sind keine .jar-Dateien');
    const taken = new Set(), skipped = [];
    let n = 0;
    for (const j of jars.sort()) {
      const name = safeFile(path.basename(j)).replace(/\.jar$/i, '.jar');
      if (taken.has(name)) { skipped.push(`${name}: kommt mehrfach in der ZIP vor`); continue; }
      taken.add(name);
      if (diskMods().some(m => m.file === name)) { skipped.push(`${name}: ist schon auf dem Server`); continue; }
      fs.copyFileSync(j, modPath(name));
      n++;
    }
    return [`${n} Mods übernommen${skipped.length ? `, ${skipped.length} übersprungen (${skipped.join('; ')})` : ''}`];
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// --- Minecraft version picker ----------------------------------------------

// The game versions Fabric offers, newest first (kept with the update hint's cache).
async function versions() {
  if (!hint.games.length || Date.now() - hint.at > 6 * 3600e3) await refreshHint();
  if (!hint.games.length) throw new Error('Die Minecraft-Versionen konnten nicht geladen werden, bitte noch mal versuchen');
  return { installed: state().mcVersion || '', newest: hint.mc, versions: hint.games.map(g => ({ version: g.version, stable: !!g.stable })) };
}

const previews = new Map(); // target + hashes -> { at, found }
// Which of the panel's mods have a build for the target version (one batch call), what a change would do to uploads.
async function preview(target) {
  const have = state().mcVersion;
  if (!have) throw new Error('Installiere zuerst den Minecraft-Server');
  const list = await versions();
  const idx = v => list.versions.findIndex(x => x.version === v);
  target = String(target);
  if (idx(target) < 0) throw new Error(`Minecraft-Version "${target}" gibt es bei Fabric nicht`);
  const tracked = Object.values(readTracked()).filter(t => fs.existsSync(modPath(diskName(t))));
  const withHash = tracked.map(t => ({ name: t.title || t.file, hash: hashOf(diskName(t)) }));
  const key = target + '|' + withHash.map(m => m.hash).sort().join();
  let hit = previews.get(key);
  if (!hit || Date.now() - hit.at > TTL) {
    const body = { hashes: withHash.map(m => m.hash), algorithm: 'sha512', loaders: ['fabric'], game_versions: [target] };
    hit = { at: Date.now(), found: body.hashes.length ? await getJson(`${api.modrinth}/version_files/update`, body) : {} };
    previews.set(key, hit);
    if (previews.size > 20) previews.delete(previews.keys().next().value);
  }
  const trackedFiles = tracked.map(t => t.file);
  return {
    current: have, target, downgrade: idx(have) >= 0 && idx(target) > idx(have), world: worldExists(),
    mods: withHash.map(m => ({ name: m.name, ok: !!hit.found[m.hash] })),
    uploads: diskMods().filter(m => !m.disabled && !trackedFiles.includes(m.file)).map(m => m.file),
  };
}

// --- backups ------------------------------------------------------------

const backupDir = () => path.join(dir(), 'backups');
const KEEP = 10; // automatic backups
const BACKUP_RE = /\.tar\.(gz|zst)$/; // .tar.gz: older backups, and when this tar cannot write zstd
const AUTO_RE = /-auto(-\d+)?\.tar\.(gz|zst)$/;
// When the server last started or stopped: a daily backup without play in between would be the same world again.
proc.events.on('status', () => { try { saveState({ lastRunAt: Date.now() }); } catch {} }); // a read-only folder must not throw out of the process event (it would stop the panel)
let backupBusy = false, backupDone = null;
let restoring = false; // start() must not run while the world folders are being replaced

// level-name as a path below the server folder ("world", "worlds/main"), '' when it points at it or outside:
// restore deletes these folders, so never the server folder or anything above.
function levelPath() {
  const rel = path.relative(serverDir(), path.resolve(serverDir(), parseProps(readProps())['level-name'] || 'world'));
  return path.isAbsolute(rel) || rel.split(path.sep)[0] === '..' ? '' : rel.split(path.sep).join('/');
}

function worldFolders() {
  const level = levelPath() || 'world';
  return [level, `${level}_nether`, `${level}_the_end`];
}

function levelWarning() {
  if (levelPath()) return '';
  return `Achtung: level-name „${parseProps(readProps())['level-name']}“ zeigt nicht in einen Ordner im Server-Ordner, diese Welt sichert das Panel nicht. Verschiebe die Welt in den Server-Ordner und trag in server.properties nur den Ordnernamen ein.`;
}

// The folder of an unpacked backup that holds the world folders: the parent of the shallowest level.dat.
function worldBase(root) {
  for (let level = [root]; level.length;) {
    const next = [];
    for (const d of level) for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const full = path.join(d, e.name);
      if (fs.existsSync(path.join(full, 'level.dat'))) return d;
      next.push(full);
    }
    level = next;
  }
  return root;
}

function listBackups() {
  let names = [];
  try { names = fs.readdirSync(backupDir()).filter(f => BACKUP_RE.test(f)); } catch {} // no backups yet
  return names.map(name => {
    const st = fs.statSync(path.join(backupDir(), name));
    return { name, size: st.size, date: st.mtime.toISOString(), t: st.mtimeMs };
  }).sort((a, b) => b.t - a.t || b.name.localeCompare(a.name)).map(({ t, ...b }) => b);
}

function backupPath(name) {
  const n = String(name || '');
  if (n !== path.basename(n) || !BACKUP_RE.test(n) || !fs.existsSync(path.join(backupDir(), n)))
    throw new Error('Backup nicht gefunden');
  return path.join(backupDir(), n);
}

const tar = args => new Promise((resolve, reject) =>
  execFile(...resources.lowPriority(files.TAR, args), { maxBuffer: 1 << 24 }, err => err ? reject(new Error(`Backup fehlgeschlagen: ${err.message}`)) : resolve()));

// Waits for "Saved the game" after save-all, at most 15 s.
function flushWorld() {
  return new Promise(resolve => {
    const done = saved => { clearTimeout(timer); proc.events.off('log', onLog); resolve(saved === true); };
    const onLog = line => { if (String(line).includes('Saved the game')) done(true); };
    const timer = setTimeout(done, 15000);
    proc.events.on('log', onLog);
    try { proc.write('save-off'); proc.write('save-all flush'); } catch { done(); }
  });
}

async function createBackupUnlocked(reason) {
  const folders = worldFolders().filter(f => fs.existsSync(path.join(serverDir(), f)));
  if (!folders.length) throw new Error('Es gibt noch keine Welt zum Sichern');
  fs.mkdirSync(backupDir(), { recursive: true });
  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  const tag = String(reason || '').replace(/[^\w-]/g, '').slice(0, 30);
  const base = `welt-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${tag ? '-' + tag : ''}`;
  let stem = base;
  for (let i = 2; ['gz', 'zst'].some(e => fs.existsSync(path.join(backupDir(), `${stem}.tar.${e}`))); i++) stem = `${base}-${i}`;
  let name = `${stem}.tar.zst`, file = path.join(backupDir(), name);
  const running = proc.status().running;
  try {
    if (running && !await flushWorld()) proc.push('[Panel] Der Server hat das Speichern nicht bestätigt. Das Backup kann unvollständig sein.');
    const what = ['-C', serverDir(), ...folders.map(f => './' + f)]; // ./: a world name with a leading - is no option
    try {
      await tar(['--zstd', '--options', 'zstd:compression-level=1', '-cHf', file + '.tmp', ...what]); // about ten times faster than gzip
    } catch {
      fs.rmSync(file + '.tmp', { force: true });
      name = `${stem}.tar.gz`; file = path.join(backupDir(), name);
      await tar(['-czHf', file + '.tmp', ...what]);
    }
    fs.renameSync(file + '.tmp', file);
  } catch (e) {
    fs.rmSync(file + '.tmp', { force: true });
    throw e;
  } finally {
    if (running) try { proc.write('save-on'); } catch {} // server already gone
  }
  // only the daily ones are limited: manual, pre-restore and pre-update backups stay until deleted by hand
  for (const b of listBackups().filter(b => AUTO_RE.test(b.name)).slice(KEEP)) fs.rmSync(path.join(backupDir(), b.name), { force: true });
  saveState({ lastBackupDay: d.toDateString(), lastBackupAt: Date.now() });
  return name;
}

async function locked(fn) {
  if (backupBusy) throw new Error('Backup oder Wiederherstellung läuft gerade. Warte kurz.');
  backupBusy = true;
  const run = (async () => { try { return await fn(); } finally { backupBusy = false; } })();
  backupDone = run.catch(() => {});
  return run;
}

// Results go to the shared backup events (Discord channel); the world itself is far too big to attach.
const report = (kind, extra) => require('../backups').emit({ game: 'minecraft', label: 'Minecraft', kind, ...extra });
const createBackup = async reason => {
  try {
    // else an old folder of the same name would pass as the backup; the safety copies (restore, update, import) still run
    if (levelWarning()) throw new Error(levelWarning());
    const name = await locked(() => createBackupUnlocked(reason));
    report('created', { name, size: fs.statSync(path.join(backupDir(), name)).size, reason });
    return name;
  } catch (e) { report('failed', { reason, error: e.message }); throw e; }
};

// Unpacks into a temp folder first: a broken archive or a full disk leaves the current world in place.
const restoreBackup = async name => {
  try { await restoreBackupLocked(name); report('restored', { name }); } catch (e) { report('failed', { reason: `Wiederherstellen ${name}`, error: e.message }); throw e; }
};
const restoreBackupLocked = name => locked(async () => {
  if (proc.status().running) throw new Error('Stoppe zuerst den Minecraft-Server');
  const file = backupPath(name);
  const tmp = path.join(serverDir(), '.wiederherstellung');
  const rm = f => fs.rmSync(f, { recursive: true, force: true });
  let safety = '';
  restoring = true;
  try {
    if (worldFolders().some(f => fs.existsSync(path.join(serverDir(), f)))) safety = await createBackupUnlocked('vor-wiederherstellung');
    rm(tmp);
    try {
      await files.extract(file, tmp, { links: 'inside' }).catch(() => { throw new Error('Das Backup lässt sich nicht entpacken. Es ist beschädigt, oder die Platte ist voll'); });
      // where it was saved from, else (saved under another level-name) next to the first level.dat
      const known = path.join(tmp, levelPath() || 'world');
      const base = fs.existsSync(known) ? path.dirname(known) : worldBase(tmp);
      const entries = fs.readdirSync(base);
      if (!entries.length) throw new Error('Das Backup ist leer');
      // a backup made under another level-name comes back under the current one, else the server makes a new world
      const current = worldFolders();
      const old = [...entries].sort((a, b) => a.length - b.length)[0];
      for (const f of current) rm(path.join(serverDir(), f));
      for (const e of entries) {
        const to = e.startsWith(old) ? current[0] + e.slice(old.length) : e;
        rm(path.join(serverDir(), to));
        fs.mkdirSync(path.dirname(path.join(serverDir(), to)), { recursive: true });
        files.move(path.join(base, e), path.join(serverDir(), to)); // copies when the world folder is on another disk
      }
    } catch (e) {
      throw new Error(`Wiederherstellen fehlgeschlagen: ${e.message}${safety ? `. Die Welt von vorher ist im Backup „${safety}“ gesichert.` : ''}`);
    }
  } finally {
    rm(tmp);
    restoring = false;
  }
});

const removeBackup = name => { fs.rmSync(backupPath(name)); report('removed', { name }); };

// From 4 o'clock, once a day, and only if the server ran since the last backup (or runs now).
const dailyDue = (st, now, running) => now.getHours() >= 4 && st.lastBackupDay !== now.toDateString()
  && (running || !st.lastBackupAt || (st.lastRunAt || 0) >= st.lastBackupAt);

function startDailyBackups() {
  // a backup cut off by a restart or crash would stay on the disk, as big as the world
  try { for (const f of fs.readdirSync(backupDir())) if (/\.tar\.(gz|zst)\.tmp$/.test(f)) fs.rmSync(path.join(backupDir(), f), { force: true }); } catch {} // no backups yet
  const tick = () => {
    if (!dailyDue(state(), new Date(), proc.status().running)) return;
    if (!levelWarning() && !worldFolders().some(f => fs.existsSync(path.join(serverDir(), f)))) return; // the warning is logged below
    if (backupBusy) return; // the next tick tries again
    createBackup('auto').catch(e => {
      proc.push(`[Panel] Automatisches Backup fehlgeschlagen, nächster Versuch morgen: ${e.message}`);
      try { saveState({ lastBackupDay: new Date().toDateString() }); } catch {} // not again every 10 minutes (a full disk may refuse)
    });
  };
  const timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref();
  tick();
  return timer;
}

// --- player management --------------------------------------------------

const namesFrom = file => {
  const list = readJson(path.join(serverDir(), file), []);
  return Array.isArray(list) ? list.map(e => e && e.name).filter(Boolean) : [];
};

const adminLists = () => ({
  whitelist: namesFrom('whitelist.json'),
  ops: namesFrom('ops.json'),
  banned: namesFrom('banned-players.json'),
  whitelistOn: parseProps(readProps())['white-list'] === 'true',
});

const ADMIN_CMDS = {
  'whitelist-add': 'whitelist add', 'whitelist-remove': 'whitelist remove',
  op: 'op', deop: 'deop', kick: 'kick', ban: 'ban', pardon: 'pardon',
};

async function adminAction(act, name) {
  if (!ADMIN_CMDS[act]) throw new Error('Unbekannte Aktion');
  if (!/^[A-Za-z0-9_]{3,16}$/.test(String(name))) throw new Error('Ungültiger Spielername (3–16 Zeichen: Buchstaben, Zahlen, _)');
  if (!proc.status().running) throw new Error('Der Server muss dafür laufen');
  proc.write(`${ADMIN_CMDS[act]} ${name}`);
}

// While running, "whitelist on|off" makes Minecraft write server.properties from its memory, which drops
// what was changed on the page since the start. So the panel puts its file back after that.
let whitelisting = Promise.resolve(); // one switch after the other
function setWhitelist(on) {
  const run = whitelisting.then(() => switchWhitelist(BOOL(on)));
  whitelisting = run.catch(() => {});
  return run;
}
async function switchWhitelist(v) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  fs.mkdirSync(serverDir(), { recursive: true });
  const want = patchProps(readProps(), { 'white-list': v });
  writeProps(want);
  if (!proc.status().running) return;
  held = want;
  try {
    proc.write(`whitelist ${v === 'true' ? 'on' : 'off'}`);
    // shortcut: waits up to 5 s for the server's write; match its reply line if a lagging server takes longer
    for (let i = 0; i < 50 && diskProps() === held; i++) await wait(100);
    if (diskProps() === held) return; // nothing written, e.g. it was already on or off
    await wait(300); // let it finish writing
    writeProps(held); // with whatever was saved on the page meanwhile
  } finally { held = null; }
}

// Welt & Regeln page (own file: server/games/mc-settings.js)
const worldPage = require('./mc-settings').create({ serverDir, readProps, parseProps, patchProps, writeProps, proc, state });

// Import from Exaroton (own file: server/games/mc-import.js). Shares the backup lock: start() refuses while the world is replaced.
const importer = require('./mc-import').create({
  serverDir, state, proc, files, worldFolders,
  // Exaroton's own management server (secret, open to every interface) is not taken over; port and world folder stay the panel's
  props: text => patchProps(String(text).split(/\r?\n/).filter(l => !/^\s*management-server-/.test(l)).join('\n'), { 'server-port': PORT, 'level-name': worldFolders()[0] }),
  lock: fn => locked(async () => { restoring = true; try { return await fn(createBackupUnlocked); } finally { restoring = false; } }),
});

// Dateien page (own file: server/games/mc-files.js)
const fileBrowser = require('./mc-files').create({ serverDir, proc, busy: () => backupBusy || restoring || installing });

module.exports = {
  id: 'minecraft',
  name: 'Minecraft',
  proc,
  checks, updateHint, refreshHint, install, start, stop, command, players,
  settingsFields, saveSettings,
  tunnels, applyPublicPorts, usePlayit, connectHint, routerPorts,
  backups: { list: listBackups, create: createBackup, restore: restoreBackup, file: backupPath, remove: removeBackup },
  startDailyBackups,
  admin: { lists: adminLists, action: adminAction, setWhitelist },
  worldPage,
  importer,
  files: fileBrowser,
  content: { list: listMods, remove: removeMod, search, install: installMod, upload },
  mods: { view: modsView, check: checkMods, updateAll, setEnabled, rollback: rollbackMod },
  version: { list: versions, preview },
  // for tests
  api, limits, _internal: { hint, dailyDue, getJson, getBuffer, parseProps, patchProps, parseList, resolve, firstStable, javaBin, findJava, parseJavaMajor, pathJavaMajor, pathJava, JVM_FLAGS, jvmArgs },
};
