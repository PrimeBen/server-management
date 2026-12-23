const fs = require('fs');
const path = require('path');

const DATA = path.resolve(process.env.MXB_DATA || path.join(__dirname, '..', 'data'));
const SETTINGS_FILE = path.join(DATA, 'panel.json');
// The data folder holds the password hash, the Discord webhook, playit's key and the sessions: owner only.
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
try { fs.chmodSync(DATA, 0o700); } catch {} // chmod is not supported everywhere (Windows)

const defaults = {
  panelPort: 8095,
  gamePort: 54210,
  gameDir: '',            // folder containing mxbikes.exe, found after the game ZIP upload
  configFile: 'dedicated.ini',
  passwordHash: '',
};

// Settings files (panel.json, autostart.json, resources.json). Only a missing file means "start empty".
// A damaged one (power cut, full disk) is kept as <name>.kaputt-<time>, then the last good copy
// (<name>.bak, written before every save) is used. problems lists what happened, for the log and the login.
const problems = [];
const parse = file => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('kein JSON-Objekt');
  return data;
};
// Not allowed to read is not damaged (file owned by root after a command with sudo): falling back to the
// .bak or the defaults would bring the old password back and the next save would overwrite the real file.
const denied = (e, file) => (e.code === 'EACCES' || e.code === 'EPERM'
  ? new Error(`Das Panel darf data/${path.basename(file)} nicht lesen (gehört die Datei root, weil ein Befehl mit sudo lief?). Führe im Panel-Ordner "sudo bash install.sh" aus.`)
  : null);
function readJson(file) {
  try { return parse(file); } catch (e) {
    if (e.code === 'ENOENT') return {};
    if (denied(e, file)) throw denied(e, file);
    const name = path.basename(file);
    const copy = `${file}.kaputt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try { fs.copyFileSync(file, copy); fs.chmodSync(copy, 0o600); } catch {} // the damaged copy is a courtesy
    let data = {}, restored = false;
    try { data = parse(file + '.bak'); restored = true; } catch {} // no usable backup: defaults
    const msg = `${name} ist beschädigt (${e.message.replace(/[\x00-\x1f]/g, '?')}). Kopie: ${path.basename(copy)}. ${restored ? `Die letzte Sicherung ${name}.bak wird benutzt.` : 'Keine brauchbare Sicherung, es gelten die Standardwerte.'}`;
    problems.push({ file: name, restored, copy: path.basename(copy), msg });
    console.error(`[Panel] ${msg}`);
    return data;
  }
}
// The current file becomes the .bak (only if it is intact), then write to a temp file and rename,
// so a crash mid-write can't wipe it.
function writeJson(file, data) {
  try { parse(file); fs.copyFileSync(file, file + '.bak'); } catch {} // only an intact file becomes the backup
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

// files written by older versions with the default permissions
for (const f of ['panel.json', 'panel.json.bak', 'sessions.json', 'history.json']) { try { fs.chmodSync(path.join(DATA, f), 0o600); } catch {} } // chmod is not supported everywhere (Windows)

let settings = { ...defaults, ...readJson(SETTINGS_FILE) };

// Rereads the file first: `npm run set-password` from a shell must not be undone by the running panel's
// next save. Memory changes only after the write worked.
function save(patch) {
  let disk = null;
  try { disk = parse(SETTINGS_FILE); } catch (e) { if (denied(e, SETTINGS_FILE)) throw denied(e, SETTINGS_FILE); } // no settings file: defaults
  const next = { ...defaults, ...(disk || settings), ...patch };
  writeJson(SETTINGS_FILE, next);
  settings = next;
  return settings;
}

const paths = {
  data: DATA,
  tmp: path.join(DATA, 'tmp'),
  winePrefix: path.join(DATA, 'wineprefix'),
  defaultGameDir: path.join(DATA, 'game'),
  cache: path.join(DATA, 'cache'),
  gameDir: () => settings.gameDir,
  modsDir: () => settings.gameDir && path.join(settings.gameDir, 'mods'),
  configPath: () => settings.gameDir && path.join(settings.gameDir, settings.configFile),
};
for (const d of [paths.tmp, paths.cache]) fs.mkdirSync(d, { recursive: true });

module.exports = { get: () => settings, save, paths, readJson, writeJson, problems };
