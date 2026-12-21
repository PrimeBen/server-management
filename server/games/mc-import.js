// Import from an Exaroton server (or any Minecraft folder): the world and the mods' config files out of one ZIP.
// Two steps: analyze() unpacks into a staging folder and says what it found, apply() replaces the world (after a
// backup) and copies the config files over the existing ones. Nothing else in the ZIP is touched: no mods, no
// server.properties, no ops or whitelist.
const fs = require('fs');
const path = require('path');
const { parseNbt } = require('./mc-settings');

const SKIP = new Set(['mods', 'cache', '.cache', 'defaultconfigs', 'logs', 'crash-reports']);
const CONFIG_FILE = /\.(toml|json|json5|properties|cfg|conf|yaml|yml)$/i;
const MAX_DEPTH = 3; // Exaroton ZIPs hold the folders at the top or one folder deep; a bit of room for wrapper folders

const dirs = d => fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
const countFiles = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(d, e.name)) : 1), 0);

// Shallowest folder with a level.dat (the world) and shallowest one called "config".
function find(root) {
  let world = null, config = null;
  let level = [root];
  for (let depth = 0; depth <= MAX_DEPTH && level.length && !(world && config); depth++) {
    const next = [];
    for (const d of level) {
      if (!world && fs.existsSync(path.join(d, 'level.dat'))) { world = d; continue; } // the world's insides are not searched
      for (const n of dirs(d)) {
        if (n === 'config' && !config) config = path.join(d, n);
        else if (!SKIP.has(n)) next.push(path.join(d, n));
      }
    }
    level = next;
  }
  // a ZIP of just the config folder's contents: loose config files at the top (one wrapper folder allowed)
  if (!config && !world) {
    let top = root;
    while (dirs(top).length === 1 && !fs.readdirSync(top, { withFileTypes: true }).some(e => e.isFile())) top = path.join(top, dirs(top)[0]);
    const loose = fs.readdirSync(top, { withFileTypes: true }).some(e => e.isFile() && CONFIG_FILE.test(e.name));
    if (loose && !fs.existsSync(path.join(top, 'server.properties'))) config = top;
  }
  return { world, config };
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

function create({ serverDir, state, proc, files, worldFolders, lock }) {
  const staging = () => path.join(serverDir(), '.import');
  const rm = f => fs.rmSync(f, { recursive: true, force: true });
  let pending = null;
  rm(staging()); // left over from a crash

  function discard() { pending = null; rm(staging()); return {}; }

  async function analyze(file, name) {
    if (!/\.zip$/i.test(name)) throw new Error('Bitte die Exaroton-Dateien als .zip hochladen');
    discard();
    try {
      await files.extract(file, staging());
      const { world, config } = find(staging());
      if (!world && !config) throw new Error('In der ZIP ist weder eine Welt (Ordner mit level.dat) noch ein Ordner „config“');
      const info = { world: null, configs: null, note: '' };
      if (world) {
        const version = versionOf(world), server = state().mcVersion || '';
        const c = compare(version, server);
        info.world = { version, server };
        if (c > 0) info.note = `Die Welt ist von Minecraft ${version}, dein Server ist ${server}. Eine neuere Welt lässt sich nicht öffnen. Aktualisiere zuerst die Server-Version (Einstellungen).`;
        else if (c < 0) info.note = `Die Welt ist von Minecraft ${version}, dein Server ist ${server}. Beim ersten Start wird sie umgewandelt, danach lässt sie sich mit der alten Version nicht mehr öffnen.`;
      }
      if (config) info.configs = { count: countFiles(config) };
      pending = { world, config };
      return info;
    } catch (e) { discard(); throw e; }
  }

  async function apply({ world, configs }) {
    if (!pending) throw new Error('Es liegt nichts zum Importieren bereit. Lade die ZIP zuerst hoch.');
    if (proc.status().running) throw new Error('Stoppe zuerst den Minecraft-Server');
    const doWorld = !!(world && pending.world), doConfigs = !!(configs && pending.config);
    if (!doWorld && !doConfigs) throw new Error('Nichts ausgewählt');
    const p = pending;
    const done = await lock(async backup => {
      const out = { world: false, configs: 0, backup: '' };
      // configs first: if the world sits in the staging folder's root, moving it takes the config folder along
      if (doConfigs) { fs.cpSync(p.config, path.join(serverDir(), 'config'), { recursive: true, force: true }); out.configs = countFiles(p.config); }
      if (doWorld) {
        const [level, ...others] = worldFolders();
        if ([level, ...others].some(f => fs.existsSync(path.join(serverDir(), f)))) out.backup = await backup('vor-import');
        try {
          for (const f of [level, ...others]) rm(path.join(serverDir(), f));
          fs.renameSync(p.world, path.join(serverDir(), level));
          out.world = true;
        } catch (e) {
          throw new Error(`Import fehlgeschlagen: ${e.message}${out.backup ? `. Die Welt von vorher ist im Backup „${out.backup}“ gesichert.` : ''}`);
        }
      }
      return out;
    });
    discard();
    return done;
  }

  return { analyze, apply, discard, _internal: { find, compare } };
}

module.exports = { create, find, compare };
