// Page "Dateien": browse the Minecraft server folder, download, upload, new folder, delete.
// Nothing outside the server folder and nothing through a link. Changing files (upload, delete) needs a stopped server.
const fs = require('fs');
const path = require('path');

const HIDDEN = new Set(['.import', '.wiederherstellung']); // the panel's own staging folders at the top
const bad = () => new Error('Ungültiger Pfad');
// Windows drops trailing dots and spaces ("..." becomes ".."), treats ":" as an alternate data stream and reserves device names.
const winBad = p => process.platform === 'win32' && (/[:*?"<>|]|[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p));

function create({ serverDir, proc, busy = () => false }) {
  // rel is "a/b" below the server folder; ".." and absolute paths are refused, and so is any link on the way.
  function resolve(rel) {
    const r = String(rel || '').replace(/\\/g, '/');
    if (/\0/.test(r) || r.startsWith('/') || /^[a-z]:/i.test(r) || r.split('/').includes('..')) throw bad();
    const parts = r.split('/').filter(p => p && p !== '.');
    if (HIDDEN.has(parts[0])) throw bad(); // the panel's staging folders: a delete here could break a pending import
    if (parts.some(winBad)) throw bad();
    let cur = path.resolve(serverDir());
    for (const p of parts) {
      cur = path.join(cur, p);
      let st; try { st = fs.lstatSync(cur); } catch { break; } // does not exist yet: the caller checks
      if (st.isSymbolicLink()) throw new Error('Verknüpfungen sind nicht erlaubt');
    }
    return { abs: path.join(path.resolve(serverDir()), ...parts), parts };
  }
  const stopped = () => {
    if (proc.status().running) throw new Error('Stoppe zuerst den Minecraft-Server');
    if (busy()) throw new Error('Gerade läuft ein Backup, eine Wiederherstellung oder eine Installation. Warte kurz.');
  };
  const cleanName = n => {
    const name = String(n || '');
    if (!name || name === '.' || name === '..' || name.length > 255 || /[\\/\0]/.test(name) || winBad(name)) throw new Error('Ungültiger Dateiname');
    return name;
  };

  function list(rel) {
    const { abs, parts } = resolve(rel);
    if (!fs.existsSync(abs)) {
      if (parts.length) throw new Error('Ordner nicht gefunden');
      return { path: '', entries: [] }; // Minecraft not installed yet
    }
    if (!fs.statSync(abs).isDirectory()) throw new Error('Das ist kein Ordner');
    const entries = [];
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isSymbolicLink() || (!parts.length && HIDDEN.has(e.name)) || !(e.isFile() || e.isDirectory())) continue;
      const st = fs.statSync(path.join(abs, e.name));
      entries.push({ name: e.name, dir: e.isDirectory(), size: e.isDirectory() ? 0 : st.size, date: st.mtime.toISOString() });
    }
    entries.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    return { path: parts.join('/'), entries };
  }

  function file(rel) {
    const { abs } = resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error('Datei nicht gefunden');
    return abs;
  }

  function remove(rel) {
    stopped();
    const { abs, parts } = resolve(rel);
    if (!parts.length) throw bad(); // never the server folder itself
    if (!fs.existsSync(abs)) throw new Error('Nicht gefunden');
    fs.rmSync(abs, { recursive: true, force: true });
    return {};
  }

  function mkdir(rel, name) {
    const { abs } = resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('Ordner nicht gefunden');
    const target = path.join(abs, cleanName(name));
    if (fs.existsSync(target)) throw new Error('Gibt es schon');
    fs.mkdirSync(target);
    return {};
  }

  // Moves an uploaded temp file into the folder (replaces a file of the same name, never a folder).
  function put(rel, name, tmpFile) {
    stopped();
    const { abs } = resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('Ordner nicht gefunden');
    const target = path.join(abs, cleanName(name));
    if (fs.existsSync(target) && !fs.lstatSync(target).isFile()) throw new Error('Dort liegt ein Ordner mit diesem Namen');
    try { fs.renameSync(tmpFile, target); }
    catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(tmpFile, target); } // temp folder on another disk
    return {};
  }

  return { list, file, remove, mkdir, put };
}

module.exports = { create };
