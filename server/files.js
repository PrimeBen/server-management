// Extracting archives and putting mod files into the right mods/ subfolder.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const TRACK_CATEGORIES = ['motocross', 'supercross', 'enduro', 'supermoto'];
const ARCHIVE = /\.(zip|rar|7z)$/i;

// bsdtar (libarchive) reads zip, rar and 7z; on Windows the built-in tar.exe is bsdtar.
// full path on Windows: Git's GNU tar on PATH reads "C:" as a remote host
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';

function extract(archive, dest) {
  fs.mkdirSync(dest, { recursive: true });
  return new Promise((resolve, reject) =>
    execFile(TAR, ['-xf', archive, '-C', dest], { maxBuffer: 1 << 24 }, (err, _out, stderr) =>
      err ? reject(extractError(`${err.message}\n${stderr}`)) : resolve(dest)));
}

// bsdtar's English output, in short German
function extractError(text) {
  if (/ENOENT/.test(text) && !/bsdtar:|tar(\.exe)?:/.test(text)) return new Error('Entpacken fehlgeschlagen: bsdtar fehlt. Auf dem Server im Panel-Ordner ausführen: sudo bash install.sh');
  if (/No space left|ENOSPC/i.test(text)) return new Error('Entpacken fehlgeschlagen: kein Speicherplatz mehr frei');
  if (/Unrecognized archive format|not an archive|damaged|truncated|Unexpected EOF|Invalid central directory/i.test(text)) {
    return new Error('Entpacken fehlgeschlagen: Die Datei ist beschädigt oder kein ZIP, RAR oder 7z. Lade sie noch mal herunter.');
  }
  if (/encrypt|passphrase/i.test(text)) return new Error('Entpacken fehlgeschlagen: Das Archiv hat ein Passwort. Entpack es selbst und lade die Dateien einzeln hoch.');
  return new Error('Entpacken fehlgeschlagen. Die Datei ist vermutlich beschädigt, lade sie noch mal herunter.');
}

function move(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
  return dest;
}

// watching(fn): runs fn and also returns every folder it listed, so a caller can cache the result and check the
// folders' mtimes later (a folder's mtime changes when an entry is added, removed or renamed in it).
let listed = null;
const entries = dir => { listed?.push(dir); return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('__MACOSX')); };
function watching(fn) {
  const outer = listed;
  listed = [];
  try { const value = fn(); return { value, dirs: listed }; } finally { listed = outer; }
}

// Moves everything usable out of an extracted folder. Returns the list of placed paths.
function placeTree(root, kind, category, modsDir) {
  const placed = [];
  const target = kind === 'track' ? path.join(modsDir, 'tracks', category) : path.join(modsDir, 'bikes');
  const pkzs = [];

  (function walk(dir, depth) {
    for (const e of entries(dir)) {
      const full = path.join(dir, e.name);
      const lower = e.name.toLowerCase();
      if (e.isDirectory()) {
        if (lower === 'tyres') {
          for (const t of entries(full)) placed.push(move(path.join(full, t.name), path.join(modsDir, 'tyres', t.name)));
        } else if (lower === 'bikes') {
          for (const b of entries(full)) placed.push(move(path.join(full, b.name), path.join(modsDir, 'bikes', b.name)));
        } else if (lower === 'tracks') {
          for (const c of entries(full)) {
            const sub = path.join(full, c.name);
            if (c.isDirectory() && TRACK_CATEGORIES.includes(c.name.toLowerCase())) {
              for (const t of entries(sub)) placed.push(move(path.join(sub, t.name), path.join(modsDir, 'tracks', c.name.toLowerCase(), t.name)));
            } else placed.push(move(sub, path.join(modsDir, 'tracks', category, c.name)));
          }
        } else if (depth < 4) walk(full, depth + 1);
      } else if (lower.endsWith('.pkz')) pkzs.push(full);
    }
  })(root, 0);

  // A track archive often has both versions; the server only needs the server one.
  const server = kind === 'track' ? pkzs.filter(p => /server/i.test(path.basename(p))) : [];
  for (const p of server.length ? server : pkzs) placed.push(move(p, path.join(target, path.basename(p))));

  // Unpacked mod folder without pkz (e.g. "MyTrack/terrain.hmp ..."): move the top-level folder(s).
  if (!placed.length) {
    for (const e of entries(root)) placed.push(move(path.join(root, e.name), path.join(target, e.name)));
  }
  return placed;
}

// Installs a downloaded/uploaded file (pkz or archive) into the mods folder.
async function installFile(file, kind, category, modsDir, tmpDir) {
  if (kind === 'track' && !TRACK_CATEGORIES.includes(category)) category = 'motocross';
  if (/\.pkz$/i.test(file)) {
    const target = kind === 'track' ? path.join(modsDir, 'tracks', category) : path.join(modsDir, 'bikes');
    return [move(file, path.join(target, path.basename(file)))];
  }
  if (!ARCHIVE.test(file)) throw new Error('Unbekanntes Dateiformat. Erlaubt: .pkz, .zip, .rar, .7z');
  const dir = fs.mkdtempSync(path.join(tmpDir, 'x-'));
  try {
    await extract(file, dir);
    const placed = placeTree(dir, kind, category, modsDir);
    if (!placed.length) throw new Error('Im Archiv wurde nichts Brauchbares gefunden');
    return placed;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(file, { force: true });
  }
}

const modName = f => f.replace(/\.pkz$/i, '');

function listInstalled(modsDir) {
  const list = (dir) => { try { return entries(dir).filter(e => e.isDirectory() || /\.pkz$/i.test(e.name)); } catch { return []; } };
  const tracks = [];
  for (const cat of TRACK_CATEGORIES) {
    for (const e of list(path.join(modsDir, 'tracks', cat))) tracks.push({ name: modName(e.name), file: e.name, category: cat });
  }
  const bikes = list(path.join(modsDir, 'bikes')).map(e => ({ name: modName(e.name), file: e.name }));
  return { tracks, bikes };
}

// Tracks that come with the game (PiBoSo's own) in <gameDir>/tracks: a .pkz or a folder is one track, its
// name (without .pkz) is the track id for dedicated.ini. Category folders (motocross, ...) are looked into.
function stockTracks(gameDir) {
  const out = new Map();
  const list = dir => { try { return entries(dir); } catch { return []; } };
  const walk = (dir, depth) => {
    for (const e of list(dir)) {
      if (e.isDirectory() && depth < 2 && TRACK_CATEGORIES.includes(e.name.toLowerCase())) walk(path.join(dir, e.name), depth + 1);
      else if (e.isDirectory() || /\.pkz$/i.test(e.name)) out.set(modName(e.name).toLowerCase(), { name: modName(e.name), file: e.name });
    }
  };
  const top = gameDir ? list(gameDir).find(e => e.isDirectory() && e.name.toLowerCase() === 'tracks') : null;
  if (top) walk(path.join(gameDir, top.name), 0);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Finds the folder with mxbikes.exe (the ZIP may nest it).
function findExe(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'mxbikes.exe'))) return dir;
  if (depth > 3) return '';
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { const f = findExe(path.join(dir, e.name), depth + 1); if (f) return f; }
  }
  return '';
}

const moveKept = (from, to, keep) => {
  for (const k of keep) if (fs.existsSync(path.join(from, k))) move(path.join(from, k), path.join(to, k));
};

// Replaces the game folder `base` with the unpacked `fresh` one and carries over `keep` (mods, config,
// results) from the old exe folder `oldDir`. Order: base -> base-alt, fresh -> base, move the kept items,
// delete base-alt. A cut in between leaves base-alt, which recoverGameSwap finishes. Returns the new exe folder.
function swapGameFolder(base, fresh, oldDir, keep) {
  const exeDir = findExe(fresh);
  if (!exeDir) throw new Error('Keine mxbikes.exe gefunden');
  const rel = path.relative(fresh, exeDir);
  const backup = base + '-alt';
  let from = oldDir && fs.existsSync(oldDir) ? oldDir : '';
  if (fs.existsSync(base)) {
    fs.renameSync(base, backup);
    const inside = from && path.relative(base, from);
    if (inside !== '' && inside != null && !inside.startsWith('..') && !path.isAbsolute(inside)) from = path.join(backup, inside);
    else if (from && path.resolve(from) === path.resolve(base)) from = backup;
  }
  fs.renameSync(fresh, base);
  const now = path.join(base, rel);
  if (from) moveKept(from, now, keep);
  fs.rmSync(backup, { recursive: true, force: true });
  return now;
}

// Finishes a swap that was cut off (panel restart). Returns the exe folder to use, or '' if nothing was to do.
function recoverGameSwap(base, keep) {
  const backup = base + '-alt';
  if (!fs.existsSync(backup)) return '';
  if (!fs.existsSync(base)) { fs.renameSync(backup, base); return findExe(base); } // cut before the new one was in place
  const now = findExe(base), old = findExe(backup);
  if (!now) return '';
  if (old) moveKept(old, now, keep); // what is still in the backup was not moved yet
  fs.rmSync(backup, { recursive: true, force: true });
  return now;
}

// Only plain file names inside known folders may be deleted.
function removeMod(modsDir, kind, category, file) {
  if (!file || file !== path.basename(file) || file.startsWith('.')) throw new Error('Ungültiger Name');
  if (kind === 'track' && !TRACK_CATEGORIES.includes(category)) throw new Error('Ungültige Kategorie');
  const p = kind === 'track' ? path.join(modsDir, 'tracks', category, file) : path.join(modsDir, 'bikes', file);
  fs.rmSync(p, { recursive: true, force: true });
}

module.exports = { watching, TAR, extract, move, placeTree, installFile, listInstalled, stockTracks, removeMod, findExe, swapGameFolder, recoverGameSwap, TRACK_CATEGORIES };
