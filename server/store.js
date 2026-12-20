const fs = require('fs');
const path = require('path');

const DATA = path.resolve(process.env.MXB_DATA || path.join(__dirname, '..', 'data'));
const SETTINGS_FILE = path.join(DATA, 'panel.json');
fs.mkdirSync(DATA, { recursive: true });

const defaults = {
  panelPort: 8095,
  gamePort: 54210,
  gameDir: '',            // folder containing mxbikes.exe, found after the game ZIP upload
  configFile: 'dedicated.ini',
  passwordHash: '',
};

function load() {
  try { return { ...defaults, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; }
  catch { return { ...defaults }; }
}

let settings = load();

function save(patch) {
  settings = { ...settings, ...patch };
  // Write to a temp file and rename, so a crash mid-write can't wipe the password hash.
  fs.writeFileSync(SETTINGS_FILE + '.tmp', JSON.stringify(settings, null, 2));
  fs.renameSync(SETTINGS_FILE + '.tmp', SETTINGS_FILE);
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

module.exports = { get: () => settings, save, paths };
