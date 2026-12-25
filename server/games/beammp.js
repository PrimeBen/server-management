// BeamNG.drive via BeamMP-Server. One program file from GitHub, settings in our own settings.json; ServerConfig.toml is
// written from it on every start. Client mods are plain ZIPs in Resources/Client, players download them when joining.
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pipeline } = require('stream/promises');
const store = require('../store');
const { TAR, move } = require('../files');
const { idleFetch, germanError } = require('../net');
const { limit } = require('../safeget');
const beamng = require('../beamng');
const { createProc } = require('../proc');
const resources = require('../resources');

const urls = {
  release: 'https://api.github.com/repos/BeamMP/BeamMP-Server/releases/latest',
  download: 'https://github.com/BeamMP/BeamMP-Server/releases/download/',
};
const ARCH = { x64: 'x86_64', arm64: 'arm64' }[process.arch];
const PORT = 30814; // UDP and TCP
const MAX_BIN = 200e6;

const base = () => path.join(store.paths.data, 'games', 'beammp');
const dir = () => path.join(base(), 'server');
const binFile = () => path.join(dir(), 'BeamMP-Server');
const modDir = () => path.join(dir(), 'Resources', 'Client');
const proc = createProc('BeamMP', { pidFile: path.join(base(), 'server.pid'), looksLike: /BeamMP-Server/, cwd: dir() });

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 }); // settings.json holds the AuthKey
  fs.renameSync(file + '.tmp', file);
}
const stateFile = () => path.join(base(), 'beammp.json'); // { version, playit, maps: { 'mod.zip': ['level'] }, repo: { 'mod.zip': id on beamng.com } }
const state = () => readJson(stateFile());
const saveState = patch => writeJson(stateFile(), { ...state(), ...patch });

const levelPath = id => `/levels/${id}/info.json`;
const DEFAULTS = { authKey: '', name: 'BeamMP Server', description: '', map: levelPath('gridmap_v2'), maxPlayers: 8, maxCars: 1, guests: true, listed: false, modQueue: false, logChat: true, debug: false };
const settingsFile = () => path.join(base(), 'settings.json');
const settings = () => ({ ...DEFAULTS, ...readJson(settingsFile()) });

function checks() {
  const installed = fs.existsSync(binFile());
  const missing = process.platform !== 'linux' ? ['Linux (BeamMP läuft im Panel nur auf dem Linux-Server)']
    : ARCH ? [] : [`ein 64-Bit-Prozessor (${process.arch} wird von BeamMP nicht unterstützt)`];
  return { installed, version: installed ? state().version || '' : '', missing };
}

async function latest() {
  const r = await idleFetch(urls.release, { idleMs: 30e3 });
  if (!r.res.ok) { r.stop(); throw new Error(`GitHub nicht erreichbar (${r.res.status})`); }
  return r.json();
}

// The players' BeamMP updates itself, so an old server locks them out sooner or later. Asked in the background, never throws.
let newest = '', nextLook = 0;
function updateHint() {
  const have = checks().version;
  if (have && Date.now() > nextLook) {
    nextLook = Date.now() + 6 * 3600e3;
    latest().then(r => { newest = String(r.tag_name || ''); }).catch(() => { nextLook = Date.now() + 10 * 60e3; }); // offline: later again
  }
  const newer = !!have && !!newest && newest !== have;
  return { have, latest: newest, newer, note: newer ? `Neuere Version verfügbar: ${newest} (installiert: ${have}). Server stoppen und auf „Aktualisieren“ klicken.` : '' };
}

let installing = false; // start() must not run while the program is being replaced
async function install(onProgress = () => {}, onStep = () => {}) {
  if (installing) throw new Error('Läuft schon');
  installing = true;
  const tmp = binFile() + '.tmp';
  try {
    onStep('Suche BeamMP-Version …');
    const rel = await latest();
    // The build for the oldest Ubuntu also runs on newer ones and on other distributions (it only needs glibc and libstdc++).
    const re = new RegExp(`^BeamMP-Server\\.ubuntu\\.[\\d.]+\\.${ARCH}$`);
    const asset = (rel.assets || []).filter(a => re.test(a.name)).sort((a, b) => a.name.localeCompare(b.name))[0];
    if (!asset) throw new Error('BeamMP-Download für Linux nicht gefunden');
    if (!String(asset.browser_download_url).startsWith(urls.download)) throw new Error('Die Download-Adresse gehört nicht zu BeamMP auf GitHub. Das Panel lädt sie nicht.');
    const want = /^sha256:([0-9a-f]{64})$/.exec(asset.digest || '')?.[1];
    if (!want) throw new Error('GitHub nennt für diesen Download keine Prüfsumme. Das Panel lädt ihn nicht.');
    if (rel.tag_name === state().version && fs.existsSync(binFile())) { onProgress(1, 0); return rel.tag_name; }

    onStep(`Lade BeamMP-Server ${rel.tag_name} …`);
    fs.mkdirSync(dir(), { recursive: true });
    const dl = await idleFetch(asset.browser_download_url);
    if (!dl.res.ok || !dl.res.body) { dl.stop(); throw new Error(`Download fehlgeschlagen (${dl.res.status})`); }
    const sum = crypto.createHash('sha256');
    let done = 0;
    const body = dl.stream();
    body.on('data', c => { done += c.length; sum.update(c); onProgress(asset.size ? done / asset.size : 0, done); });
    await pipeline(body, limit(MAX_BIN), fs.createWriteStream(tmp, { mode: 0o755 }));
    if (sum.digest('hex') !== want) throw new Error('Prüfsumme des Downloads stimmt nicht mit der von GitHub überein. Bitte noch mal versuchen.');
    fs.renameSync(tmp, binFile());
    saveState({ version: rel.tag_name });
    newest = rel.tag_name;
    onProgress(1, done);
    return rel.tag_name;
  } catch (e) { throw germanError(e); }
  finally { installing = false; fs.rmSync(tmp, { force: true }); }
}

// panelkick: BeamMP's own "kick" takes the first player whose name starts alike ("Ben" also hits "Benny"), this one the exact name.
// No keepalive for playit's 60 s TCP limit: BeamMP answers the players' ping with a TCP packet every second once they have loaded.
const PLUGIN = `-- Written by the panel on every start
function panelConsole(cmd)
  local name = cmd:match("^panelkick (.+)$")
  if not name then return end
  local id = MP.GetPlayerIDByName(name)
  if id < 0 then return "Kein Spieler mit dem Namen " .. name end
  MP.DropPlayer(id, "Vom Admin gekickt")
  return name .. " wurde gekickt"
end
MP.RegisterEvent("onConsoleInput", "panelConsole")
`;

// BeamMP sends mods as fast as the line allows, which makes everybody who is driving lag. With this only one new player loads at a
// time while somebody drives. MP.IsPlayerConnected is true from the end of the loading screen on, so not during a download.
const QUEUE = `
local loading = {}
function panelLoads(id) loading[id] = true end
function panelLoaded(id) loading[id] = nil end
function panelAuth(name)
  local driving = false
  for id in pairs(MP.GetPlayers()) do driving = driving or MP.IsPlayerConnected(id) end
  for id in pairs(loading) do
    local other = MP.GetPlayerName(id)
    if other == "" then loading[id] = nil
    elseif driving and other ~= name then return "Gerade laedt " .. other .. " die Mods. Bitte in ein paar Minuten noch mal beitreten." end
  end
end
MP.RegisterEvent("onPlayerConnecting", "panelLoads")
MP.RegisterEvent("onPlayerJoining", "panelLoaded")
MP.RegisterEvent("onPlayerDisconnect", "panelLoaded")
MP.RegisterEvent("onPlayerAuth", "panelAuth")
`;

function writeConfig() {
  const s = settings();
  const general = {
    AuthKey: s.authKey, Name: s.name, Description: s.description, Tags: 'Freeroam', Map: s.map, Port: PORT, IP: '::',
    MaxPlayers: s.maxPlayers, MaxCars: s.maxCars, AllowGuests: s.guests,
    Private: !s.listed || !!state().playit, // the public list would announce the server's own IP, which is unreachable behind playit
    LogChat: s.logChat, Debug: s.debug, InformationPacket: true, ResourceFolder: 'Resources',
  };
  const misc = { ImScaredOfUpdates: true, UpdateReminderTime: '30s' };
  const lines = o => Object.entries(o).map(([k, v]) => `${k} = ${JSON.stringify(v)}\n`).join(''); // JSON strings, numbers and booleans are valid TOML
  fs.mkdirSync(modDir(), { recursive: true });
  fs.writeFileSync(path.join(dir(), 'ServerConfig.toml'), `[General]\n${lines(general)}\n[Misc]\n${lines(misc)}`, { mode: 0o600 });
  const plugin = path.join(dir(), 'Resources', 'Server', 'PanelHelper');
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(path.join(plugin, 'main.lua'), PLUGIN + (s.modQueue && mods().length ? QUEUE : ''));
}

function start() {
  if (installing) throw new Error('Gerade wird installiert, bitte kurz warten');
  if (process.platform !== 'linux') throw new Error('BeamMP läuft im Panel nur auf dem Linux-Server');
  if (!checks().installed) throw new Error('BeamMP ist noch nicht installiert');
  if (!settings().authKey) throw new Error('Der AuthKey fehlt. Hol ihn kostenlos auf keymaster.beammp.com (Keys → +) und trag ihn hier unter „Einstellungen“ ein.');
  if (proc.status().running) throw new Error('BeamMP läuft bereits');
  writeConfig();
  proc.start(...resources.wrap('beammp', binFile(), [], proc.push), { cwd: dir() });
}
const stop = () => proc.stop(); // SIGTERM: BeamMP says goodbye to the players and exits

function command(text) {
  const cmd = String(text || '').trim();
  if (!cmd) return;
  if (cmd === 'exit') return stop(); // else it would count as a crash and be restarted
  proc.write(cmd);
}

// BeamMP's information packet: send "I", get int32 LE length + JSON; playerslist is "Anna;Ben;".
function info(port = PORT) {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    const sock = net.connect({ port, host: '127.0.0.1' }, () => sock.write('I'));
    const timer = setTimeout(() => sock.destroy(), 2000);
    sock.on('data', c => { chunks.push(c); size += c.length; if (size > 1e6) sock.destroy(); });
    sock.on('error', () => {}); // 'close' follows
    sock.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(Buffer.concat(chunks).subarray(4).toString('utf8'))); } catch { resolve(null); }
    });
  });
}
const playerList = i => String(i?.playerslist || '').split(';').filter(Boolean).map(name => ({ name }));
const players = async () => (proc.status().running ? playerList(await info()) : []);

const admin = {
  async action(act, name) {
    if (act !== 'kick') throw new Error('Unbekannte Aktion');
    if (!(await players()).some(p => p.name === name)) throw new Error('Dieser Spieler ist nicht online');
    proc.write(`panelkick ${name}`);
  },
};

// The way to a running server, shown on the overview.
const guide = () => [
  ...(mods().length ? [{ name: `Mods: ${mods().length} (${mb(mods().reduce((n, f) => n + modSize(f), 0))})`, ok: true, note: 'lädt jeder neue Spieler beim ersten Beitritt, am besten schon vor der gemeinsamen Runde' }] : []),
  { name: 'Server-Programm installiert', ok: checks().installed },
  { name: 'AuthKey eingetragen', ok: !!settings().authKey, note: settings().authKey ? '' : 'kostenlos von keymaster.beammp.com', href: '#g/beammp/settings' },
  { name: 'Server läuft', ok: proc.status().running },
];

// ---- settings ----

// from docs.beammp.com (server maintenance)
const MAPS = [['gridmap_v2', 'Grid Map V2'], ['automation_test_track', 'Automation Test Track'], ['derby', 'Derby'], ['driver_training', 'Driver Training'],
  ['east_coast_usa', 'East Coast USA'], ['hirochi_raceway', 'Hirochi Raceway'], ['industrial', 'Industrial Site'], ['italy', 'Italy'],
  ['johnson_valley', 'Johnson Valley'], ['jungle_rock_island', 'Jungle Rock Island'], ['small_island', 'Small Island'], ['smallgrid', 'Small Grid'],
  ['snowy_mountain', 'Snowy Mountain'], ['utah', 'Utah'], ['west_coast_usa', 'West Coast USA']];
function mapOptions() {
  const opts = [...MAPS, ...Object.values(state().maps || {}).flat().map(id => [id, `${id} (Mod)`])].map(([id, n]) => [levelPath(id), n]);
  const cur = settings().map;
  return opts.some(([v]) => v === cur) ? opts : [[cur, cur], ...opts];
}

// Estimate from docs/beammp-leistung.md: every car is sent to every other player.
function uploadHint({ maxPlayers: n, maxCars: c }) {
  const [low, high] = [0.09, 0.17].map(f => Math.ceil(n * (n - 1) * c * f));
  return `Bei vollem Server mit ${n} Spielern und ${c} ${c === 1 ? 'Auto' : 'Autos'} pro Spieler braucht dein Internet etwa ${low}–${high} Mbit/s Upload (Schätzung). Reicht das nicht, ruckelt es: dann hier oder bei den Autos weniger einstellen.`;
}

function settingsFields() {
  const s = settings();
  return [
    { key: 'authKey', label: 'AuthKey', type: 'text', value: '', hint: `${s.authKey ? `Gesetzt (endet auf ${s.authKey.slice(-4)}). Leer lassen = behalten.` : 'Fehlt noch, ohne ihn startet der Server nicht.'} Kostenlos auf keymaster.beammp.com: mit Discord anmelden, „Keys“, „+“. Behandle ihn wie ein Passwort, ein Key gilt für einen Server.` },
    { key: 'name', label: 'Servername', type: 'text', value: s.name },
    { key: 'description', label: 'Beschreibung', type: 'text', value: s.description },
    { key: 'map', label: 'Karte', type: 'select', value: s.map, options: mapOptions(), hint: 'Eigene Karten lädst du unter „Mods“ hoch, danach stehen sie hier.' },
    { key: 'maxPlayers', label: 'Max. Spieler', type: 'number', value: s.maxPlayers, hint: uploadHint(s) },
    { key: 'maxCars', label: 'Autos pro Spieler', type: 'number', value: s.maxCars, hint: 'Am flüssigsten läuft es mit 1. Auch geparkte Autos kosten Upload.' },
    { key: 'guests', label: 'Gäste ohne BeamMP-Konto erlauben', type: 'check', value: s.guests },
    { key: 'listed', label: 'In der öffentlichen Serverliste zeigen', type: 'check', value: s.listed, hint: 'Nur ohne playit.gg. Hinter playit zeigt die Liste eine Adresse, die nicht erreichbar ist, deshalb bleibt der Server dort privat.' },
    { key: 'modQueue', label: 'Mod-Downloads bremsen, solange jemand fährt', type: 'check', value: s.modQueue, hint: 'Dann lädt nur ein neuer Spieler gleichzeitig. Weitere bekommen eine Meldung und treten später noch mal bei.' },
    { key: 'logChat', label: 'Chat in der Konsole mitschreiben', type: 'check', value: s.logChat },
    { key: 'debug', label: 'Ausführliche Fehlermeldungen', type: 'check', value: s.debug, hint: 'Nur zur Fehlersuche anschalten, die Konsole wird dann sehr voll.' },
  ];
}

function saveSettings(values = {}) {
  const next = settings();
  const text = (key, label, max) => {
    if (values[key] === undefined) return;
    const v = String(values[key]).trim();
    if (/[\x00-\x1f\x7f]/.test(v)) throw new Error(`${label}: Zeilenumbrüche und Steuerzeichen sind nicht erlaubt`);
    if (v.length > max) throw new Error(`${label}: höchstens ${max} Zeichen`);
    next[key] = v;
  };
  const num = (key, label, max) => {
    if (values[key] === undefined) return;
    const n = Number(values[key]);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${label}: 1–${max} erlaubt`);
    next[key] = n;
  };
  const key = String(values.authKey ?? '').trim();
  if (key) {
    if (!/^[\w-]{36}$/.test(key)) throw new Error('Der AuthKey hat 36 Zeichen (Buchstaben, Ziffern, Bindestriche). Kopier ihn auf keymaster.beammp.com noch mal.');
    next.authKey = key;
  }
  text('name', 'Servername', 100);
  if (!next.name) throw new Error('Servername darf nicht leer sein');
  text('description', 'Beschreibung', 500);
  num('maxPlayers', 'Max. Spieler', 100);
  num('maxCars', 'Autos pro Spieler', 50);
  for (const k of ['guests', 'listed', 'modQueue', 'logChat', 'debug']) if (values[k] !== undefined) next[k] = String(values[k]) === 'true';
  if (values.map !== undefined) {
    if (!mapOptions().some(([v]) => v === values.map)) throw new Error('Unbekannte Karte');
    next.map = values.map;
  }
  writeJson(settingsFile(), next);
}

// ---- mods (Resources/Client) ----

const mods = () => { try { return fs.readdirSync(modDir()).filter(f => /\.zip$/i.test(f)).sort(); } catch { return []; } };
const modSize = f => { try { return fs.statSync(path.join(modDir(), f)).size; } catch { return 0; } };
const mb = n => `${Math.ceil(n / 1e6).toLocaleString('de-DE')} MB`;
const BIG = 500e6; // BeamMP drops a player whose download of one file takes over 20 minutes: 500 MB need 3.3 Mbit/s for each player
function list() {
  const maps = state().maps || {};
  return mods().map(f => {
    const size = modSize(f);
    return { id: f, name: f, detail: `${maps[f]?.length ? `Karte: ${maps[f].join(', ')}` : 'Mod'} · ${mb(size)}${size > BIG ? ' · sehr groß: wer dafür über 20 Minuten braucht, fliegt raus' : ''}` };
  });
}
const needStopped = () => { if (proc.status().running) throw new Error('Stopp erst den Server, dann änderst du die Mods.'); };

// A name in another alphabet would shrink to "_.zip" and overwrite the next one: it gets a short hash of the original.
const fileName = orig => {
  const base = path.basename(orig);
  const name = base.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  if (!/(?!\p{Script=Latin})\p{L}/u.test(base)) return name;
  return name.replace(/(\.zip)?$/i, `-${crypto.createHash('sha1').update(base).digest('hex').slice(0, 8)}$1`);
};

// The ZIP stays packed: BeamMP hands it to the players as it is. It is only listed, to find the maps in it.
async function upload(filePath, origName = '') {
  needStopped();
  if (!/\.zip$/i.test(origName)) throw new Error('Bitte die Mod als .zip hochladen, so wie sie von beamng.com kommt.');
  const name = fileName(origName);
  if (!/^.+\.zip$/i.test(name)) throw new Error('Ungültiger Dateiname');
  const names = await new Promise((resolve, reject) => execFile(...resources.lowPriority(TAR, ['-tf', filePath]), { maxBuffer: 1 << 28 },
    (err, out) => (err ? reject(new Error('Die Datei ist keine lesbare ZIP. Lade sie noch mal herunter.')) : resolve(String(out).split(/\r?\n/)))));
  const levels = [...new Set(names.map(n => n.match(/^(?:\.\/)?levels\/([\w.-]+)\/info\.json$/i)?.[1]).filter(Boolean))];
  needStopped(); // it may have been started while the ZIP was read
  move(filePath, path.join(modDir(), name));
  const { [name]: _, ...repo } = state().repo || {}; // install() puts it back
  const before = state().maps?.[name] || [];
  saveState({ maps: { ...state().maps, [name]: levels }, repo });
  dropLostMap(before);
  return levels.length ? levels.map(l => `Karte: ${l} (auswählen unter „Einstellungen“)`) : [`Mod: ${name}`];
}

async function search(query, offset, opts) {
  const have = new Set(mods().map(f => state().repo?.[f]).filter(Boolean));
  const r = await beamng.search(query, offset, opts);
  return { ...r, hits: r.hits.map(({ file, ...h }) => ({ ...h, installed: have.has(h.id) })) };
}

async function installMod(id, onProgress = () => {}) {
  needStopped();
  const dl = await beamng.open(id);
  fs.mkdirSync(store.paths.tmp, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(store.paths.tmp, 'dl-')); // left-overs of a crash are removed at the next start
  try {
    const file = path.join(tmp, 'mod.zip');
    let done = 0;
    dl.res.on('data', c => { done += c.length; onProgress(dl.size ? done / dl.size : 0, done); });
    await pipeline(dl.res, limit(12e9), fs.createWriteStream(file)); // same limit as an upload
    if (dl.size && done !== dl.size) throw new Error('Die Verbindung ist beim Download abgebrochen. Bitte noch mal versuchen.');
    const placed = await upload(file, dl.name);
    saveState({ repo: { ...state().repo, [fileName(dl.name)]: id } });
    return placed;
  } catch (e) { throw germanError(e); }
  finally { dl.res.destroy(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

function remove(id) {
  if (!mods().includes(id)) throw new Error('Diese Mod gibt es nicht');
  needStopped();
  fs.rmSync(path.join(modDir(), id));
  const { [id]: gone = [], ...maps } = state().maps || {};
  const { [id]: _, ...repo } = state().repo || {};
  saveState({ maps, repo });
  dropLostMap(gone);
}

// The selected map came from `lost` and no other mod brings it: the server would run a map nobody has.
function dropLostMap(lost) {
  const still = Object.values(state().maps || {}).flat();
  if (lost.some(l => !still.includes(l) && levelPath(l) === settings().map)) writeJson(settingsFile(), { ...settings(), map: DEFAULTS.map });
}

// ---- reachability ----

// The tunnel points at the fixed local port, so the public port may differ and the server never has to move.
const tunnels = () => [{ key: 'game', label: 'BeamMP (UDP+TCP)', portType: 'both', tunnelType: null, localPort: PORT, premium: true }];
const routerPorts = () => [{ proto: 'udp', port: PORT }, { proto: 'tcp', port: PORT }];
function connectHint(address) {
  if (!address) return 'Noch keine öffentliche Adresse: richte den Tunnel ein oder gib den Port im Router frei.';
  const [, host, port] = String(address).match(/^(.*?)(?::(\d+))?$/);
  return `In BeamMP links auf „Direct Connect“, dann als IP ${host} und als Port ${port || PORT} eingeben. Mods vom Server lädt BeamMP beim Beitreten selbst.`;
}

const backups = require('../backups').createBackups({
  id: 'beammp', label: 'BeamMP', dir: () => path.join(base(), 'backups'), running: () => proc.status().running,
  targets: () => (fs.existsSync(settingsFile()) ? { 'settings.json': settingsFile() } : {}),
  resolve: n => (n === 'settings.json' ? settingsFile() : null),
});

module.exports = {
  id: 'beammp',
  name: 'BeamMP',
  proc,
  backups,
  checks,
  updateHint,
  guide,
  install,
  start,
  stop,
  command,
  players,
  admin,
  settingsFields,
  saveSettings,
  tunnels,
  applyPublicPorts() {}, // see tunnels()
  usePlayit: on => saveState({ playit: !!on }),
  connectHint,
  routerPorts,
  content: { list, search, install: installMod, remove, upload },
  _test: { urls, dir, writeConfig, info, playerList },
};
