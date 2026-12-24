// Import from an Exaroton server (or any Minecraft folder): world, the mods' config files and a few server files
// (server.properties, whitelist, ban list, icon) out of one ZIP.
// Two steps: analyze() unpacks into a staging folder and says what it found, apply() replaces the world (after a
// backup), copies the config files over the existing ones and the server files. Nothing else in the ZIP is
// touched: no mods, no ops list.
const fs = require('fs');
const path = require('path');
const { parseNbt } = require('./mc-settings');

const SKIP = new Set(['mods', 'cache', '.cache', 'defaultconfigs', 'logs', 'crash-reports']);
const CONFIG_FILE = /\.(toml|json|json5|properties|cfg|conf|yaml|yml)$/i;
const SERVER_FILES = ['server.properties', 'whitelist.json', 'banned-players.json', 'server-icon.png'];
const MAX_DEPTH = 3; // Exaroton ZIPs hold the folders at the top or one folder deep; a bit of room for wrapper folders

const dirs = d => fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
const countFiles = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(d, e.name)) : 1), 0);

// Shallowest folder with a level.dat (the world), the shallowest one called "config" and the one with server.properties.
function find(root) {
  let world = null, config = null, props = null;
  let level = [root];
  for (let depth = 0; depth <= MAX_DEPTH && level.length && !(world && config && props); depth++) {
    const next = [];
    for (const d of level) {
      if (!props && fs.existsSync(path.join(d, 'server.properties'))) props = d;
      if (!world && fs.existsSync(path.join(d, 'level.dat'))) { world = d; continue; } // the world's insides are not searched
      for (const n of dirs(d)) {
        if (n === 'config' && !config) config = path.join(d, n);
        else if (!SKIP.has(n)) next.push(path.join(d, n));
      }
    }
    level = next;
  }
  // several worlds in the ZIP: the one server.properties names is the one that was played
  if (props) {
    const level = (fs.readFileSync(path.join(props, 'server.properties'), 'utf8').match(/^\s*level-name\s*=\s*(.*?)\s*$/m) || [])[1];
    const named = level && path.join(props, path.basename(level));
    if (named && !/^\.\.?$/.test(path.basename(level)) && fs.existsSync(path.join(named, 'level.dat'))) world = named;
  }
  // a ZIP of just the config folder's contents: loose config files at the top (one wrapper folder allowed)
  if (!config && !world && !props) {
    let top = root;
    while (dirs(top).length === 1 && !fs.readdirSync(top, { withFileTypes: true }).some(e => e.isFile())) top = path.join(top, dirs(top)[0]);
    const loose = fs.readdirSync(top, { withFileTypes: true }).some(e => e.isFile() && CONFIG_FILE.test(e.name));
    if (loose) config = top;
  }
  return { world, config, server: props ? SERVER_FILES.filter(f => fs.existsSync(path.join(props, f))).map(f => ({ name: f, from: path.join(props, f) })) : [] };
}

const versionOf = world => {
  try { return String(parseNbt(fs.readFileSync(path.join(world, 'level.dat'))).Data?.Version?.Name || ''); } catch { return ''; } // no version info: the warning is skipped
};
const REL = /^\d+(\.\d+)*$/;
// shortcut: release numbers only (1.20.1, 26.1); snapshots return null and get no warning.
function compare(a, b) {
  if (!REL.test(a) || !REL.test(b)) return null;
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}

// props(text): the imported server.properties with the panel's own values (port, world folder) put back.
function create({ serverDir, state, proc, files, worldFolders, lock, props }) {
  const staging = () => path.join(serverDir(), '.import');
  const rm = f => fs.rmSync(f, { recursive: true, force: true });
  let pending = null, applying = false, analyzing = false;
  rm(staging()); // left over from a crash

  const clear = () => { pending = null; rm(staging()); };
  // while apply() moves the files out of the staging folder, nothing else may empty it
  const idle = () => {
    if (applying) throw new Error('Der Import läuft gerade. Warte, bis er fertig ist.');
    if (analyzing) throw new Error('Es wird gerade schon eine ZIP geprüft. Warte kurz.');
  };
  function discard() { idle(); clear(); return {}; }

  async function analyze(file, name) {
    if (!/\.zip$/i.test(name)) throw new Error('Bitte die Exaroton-Dateien als .zip hochladen');
    discard();
    analyzing = true;
    try {
      await files.extract(file, staging());
      const { world, config, server } = find(staging());
      if (!world && !config && !server.length) throw new Error('In der ZIP ist weder eine Welt (Ordner mit level.dat), noch ein Ordner „config“, noch eine server.properties');
      const info = { world: null, configs: null, server: server.map(f => f.name), note: '' };
      if (world) {
        const version = versionOf(world), have = state().mcVersion || '';
        const c = compare(version, have);
        info.world = { version, server: have };
        if (c > 0) info.note = `Die Welt ist von Minecraft ${version}, dein Server ist ${have}. Eine neuere Welt lässt sich nicht öffnen. Aktualisiere zuerst die Server-Version (Einstellungen).`;
        else if (c < 0) info.note = `Die Welt ist von Minecraft ${version}, dein Server ist ${have}. Beim ersten Start wird sie umgewandelt, danach lässt sie sich mit der alten Version nicht mehr öffnen.`;
      }
      if (config) info.configs = { count: countFiles(config) };
      pending = { world, config, server };
      return info;
    } catch (e) { clear(); throw e; } finally { analyzing = false; }
  }

  async function apply({ world, configs, server }) {
    idle();
    if (!pending) throw new Error('Es liegt nichts zum Importieren bereit. Lade die ZIP zuerst hoch.');
    if (proc.status().running) throw new Error('Stoppe zuerst den Minecraft-Server');
    const doWorld = !!(world && pending.world), doConfigs = !!(configs && pending.config);
    const doServer = server ? pending.server : [];
    if (!doWorld && !doConfigs && !doServer.length) throw new Error('Nichts ausgewählt');
    const p = pending;
    applying = true;
    const done = await lock(async backup => {
      const out = { world: false, configs: 0, server: [], backup: '' };
      // the backup comes first: if it fails (disk full), nothing has been changed yet
      if (doWorld && worldFolders().some(f => fs.existsSync(path.join(serverDir(), f)))) out.backup = await backup('vor-import');
      // the panel's port and world folder are read before anything changes
      const text = doServer.some(f => f.name === 'server.properties') ? props(fs.readFileSync(doServer.find(f => f.name === 'server.properties').from, 'utf8')) : '';
      for (const f of doServer) {
        if (f.name === 'server.properties') fs.writeFileSync(path.join(serverDir(), f.name), text);
        else fs.copyFileSync(f.from, path.join(serverDir(), f.name));
        out.server.push(f.name);
      }
      // configs first: if the world sits in the staging folder's root, moving it takes the config folder along
      if (doConfigs) { fs.cpSync(p.config, path.join(serverDir(), 'config'), { recursive: true, force: true }); out.configs = countFiles(p.config); }
      if (doWorld) {
        const [level, ...others] = worldFolders();
        try {
          for (const f of [level, ...others]) rm(path.join(serverDir(), f));
          fs.mkdirSync(path.dirname(path.join(serverDir(), level)), { recursive: true }); // level-name may be "worlds/main"
          fs.renameSync(p.world, path.join(serverDir(), level));
          // Paper and Spigot keep Nether and End in folders next to the world; here they belong inside it
          for (const [suffix, dim] of [['_nether', 'DIM-1'], ['_the_end', 'DIM1']]) {
            const from = path.join(p.world + suffix, dim), to = path.join(serverDir(), level, dim);
            if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to);
          }
          out.world = true;
        } catch (e) {
          throw new Error(`Import fehlgeschlagen: ${e.message}${out.backup ? `. Die Welt von vorher ist im Backup „${out.backup}“ gesichert.` : ''}`);
        }
      }
      return out;
    }).finally(() => { applying = false; });
    clear();
    return done;
  }

  return { analyze, apply, discard, _internal: { find, compare } };
}

module.exports = { create, find, compare };
