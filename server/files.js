// Extracting archives and putting mod files into the right mods/ subfolder.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const resources = require('./resources');

const TRACK_CATEGORIES = ['motocross', 'supercross', 'enduro', 'supermoto'];
const ARCHIVE = /\.(zip|rar|7z)$/i;

// bsdtar (libarchive) reads zip, rar and 7z; on Windows the built-in tar.exe is bsdtar.
// full path on Windows: Git's GNU tar on PATH reads "C:" as a remote host
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';

const run = (args, opts = {}) => new Promise((resolve, reject) =>
  execFile(...resources.lowPriority(TAR, args), { maxBuffer: 1 << 28, ...opts }, (err, out, stderr) => (err ? reject(extractError(`${err.message}\n${stderr}`, err.code)) : resolve(String(out)))));
const refuse = why => new Error(`Entpacken abgelehnt: ${why}`);

// Unpacking an archive from the internet or an upload. Before anything is written the list is checked (paths that
// leave the folder, links, number and total size of the files against the free disk space), while unpacking the
// free space is watched, and afterwards the result is walked: links and special files do not get through.
// The sizes in the list come from the archive's own header and can lie: the free-space watch is the backstop.
// links: 'deny' (default), or 'inside' for archives we made or trust: symbolic links may point within dest.
const EXTRACT_LIMITS = { maxFiles: 300000, maxBytes: 60e9, reserve: 512e6 };
async function extract(archive, dest, { links = 'deny', limits = EXTRACT_LIMITS, exclude } = {}) {
  fs.mkdirSync(dest, { recursive: true });
  const [plain, verbose] = await Promise.all([run(['-tf', archive]), run(['-tvf', archive])]);
  const names = plain.split(/\r?\n/).filter(Boolean);
  if (names.length > limits.maxFiles) throw refuse(`mehr als ${limits.maxFiles} Dateien im Archiv`);
  for (const n of names) {
    if (/\0/.test(n) || /^[\\/]/.test(n) || /^[a-z]:/i.test(n) || n.split(/[\\/]/).includes('..')) throw refuse(`Pfad „${n.slice(0, 60)}“ führt aus dem Ordner heraus`);
  }
  let total = 0;
  for (const line of verbose.split(/\r?\n/)) {
    const m = line.match(/^([-dlhcbpsw])\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s/);
    if (!m) continue;
    if (m[1] === 'h' || (m[1] === 'l' && links === 'deny') || 'cbps'.includes(m[1])) throw refuse('Das Archiv enthält Verknüpfungen oder Sonderdateien');
    total += Number(m[2]);
  }
  let free = Infinity;
  try { const st = fs.statfsSync(dest); free = st.bavail * st.bsize; } catch {} // no free-space info: no limit check
  if (total > limits.maxBytes || total > free - limits.reserve) throw refuse(`Entpackt wären es ${(total / 1e9).toFixed(1)} GB, so viel Platz ist nicht frei`);

  const patterns = exclude?.(names) || [];
  await new Promise((resolve, reject) => {
    const child = execFile(...resources.lowPriority(TAR, [...patterns.flatMap(p => ['--exclude', p]), '-xf', archive, '-C', dest]), { maxBuffer: 1 << 24 }, (err, _out, stderr) => {
      clearInterval(watch);
      if (full) reject(refuse('Der Speicherplatz wäre voll geworden (das Archiv ist größer entpackt, als es angibt)'));
      else err ? reject(extractError(`${err.message}\n${stderr}`, err.code)) : resolve();
    });
    let full = false;
    const watch = setInterval(() => {
      try { const st = fs.statfsSync(dest); if (st.bavail * st.bsize < limits.reserve / 2) { full = true; child.kill(); } } catch {} // best effort check while unpacking
    }, 500);
  });

  let count = 0;
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (++count > limits.maxFiles) throw refuse('zu viele Dateien');
      if (e.isSymbolicLink()) {
        let target = '';
        try { target = fs.realpathSync(full); } catch {} // not resolvable: keep the plain path
        const rel = path.relative(fs.realpathSync(dest), target);
        if (links === 'deny' || !target || rel.startsWith('..') || path.isAbsolute(rel)) throw refuse('Das Archiv enthält eine Verknüpfung, die aus dem Ordner zeigt');
      } else if (e.isDirectory()) {
        fs.chmodSync(full, fs.statSync(full).mode | 0o700); // a folder packed without x could not be read, not even deleted
        walk(full);
      } else if (!e.isFile() || (process.platform !== 'win32' && fs.lstatSync(full).nlink > 1)) throw refuse('Das Archiv enthält Sonderdateien oder Hardlinks');
    }
  })(dest);
  return dest;
}

// bsdtar's English output, in short German
function extractError(text, code) {
  // 127: nice/ionice ran but found no bsdtar to start
  if (code === 127 || (/ENOENT/.test(text) && !/bsdtar:|tar(\.exe)?:/.test(text))) return new Error('Entpacken fehlgeschlagen: bsdtar fehlt. Auf dem Server im Panel-Ordner ausführen: sudo bash install.sh');
  if (/No space left|ENOSPC/i.test(text)) return new Error('Entpacken fehlgeschlagen: kein Speicherplatz mehr frei');
  if (/Unrecognized archive format|not an archive|damaged|truncated|Unexpected EOF|Invalid central directory/i.test(text)) {
    return new Error('Entpacken fehlgeschlagen: Die Datei ist beschädigt oder kein ZIP, RAR oder 7z. Lade sie noch mal herunter.');
  }
  if (/encrypt|passphrase/i.test(text)) return new Error('Entpacken fehlgeschlagen: Das Archiv hat ein Passwort. Entpack es selbst und lade die Dateien einzeln hoch.');
  return new Error('Entpacken fehlgeschlagen. Die Datei ist vermutlich beschädigt, lade sie noch mal herunter.');
}

// merge: add a folder to the one already there (a paint pack must not delete the bike it is for)
function move(src, dest, merge) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (merge && fs.statSync(src).isDirectory() && fs.existsSync(dest) && fs.statSync(dest).isDirectory()) {
    fs.cpSync(src, dest, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
    return dest;
  }
  // the old one is only set aside until the new one is completely there
  const old = fs.existsSync(dest) ? `${dest}.alt-${process.pid}` : '';
  if (old) fs.renameSync(dest, old);
  try {
    try { fs.renameSync(src, dest); }
    catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.cpSync(src, dest, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    }
  } catch (e) {
    if (old) { fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(old, dest); }
    throw e;
  }
  if (old) fs.rmSync(old, { recursive: true, force: true });
  return dest;
}

// watching(fn): runs fn and also returns every folder it listed, so a caller can cache the result and check the
// folders' mtimes later (a folder's mtime changes when an entry is added, removed or renamed in it).
let listed = null;
const entries = dir => { listed?.push(dir); return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('__MACOSX') && !e.name.startsWith('._')); };
function watching(fn) {
  const outer = listed;
  listed = [];
  try { const value = fn(); return { value, dirs: listed }; } finally { listed = outer; }
}

const JUNK = /^\.|^(thumbs\.db|desktop\.ini)$|\.(txt|md|nfo|rtf|docx?|pdf|psd|xcf|url|html?|jpe?g|png|gif|webp|mp4|zip|rar|7z)$/i;
// something of a mod is left in there: not only readmes, pictures, system files or a .pkz that was left out on purpose.
// taken: paths that are going to be moved away already.
const hasContent = (p, taken) => (fs.statSync(p).isDirectory()
  ? entries(p).some(e => { const f = path.join(p, e.name); return !taken?.has(f) && hasContent(f, taken); })
  : !JUNK.test(path.basename(p)) && !/\.pkz$/i.test(p));

// a folder that only wraps or sorts other things: a .pkz, tyres/bikes/tracks or a category with folders in it
const sorts = (dir, depth = 0) => entries(dir).some(e => {
  if (!e.isDirectory()) return /\.pkz$/i.test(e.name);
  const full = path.join(dir, e.name), lower = e.name.toLowerCase();
  return ['tyres', 'bikes', 'tracks'].includes(lower) || isCategory(full, lower) || (depth < 4 && sorts(full, depth + 1));
});
// (a track that only happens to be named "Enduro" has files of its own next to its folders and stays one)
const isCategory = (dir, lower, taken) => TRACK_CATEGORIES.includes(lower)
  && !entries(dir).some(t => !t.isDirectory() && !JUNK.test(t.name) && !/\.(ini|pkz|tga|log|bak)$/i.test(t.name)) // a preview or a log does not make it a track
  && entries(dir).some(t => {
    const f = path.join(dir, t.name);
    return t.isDirectory() && !taken?.has(f) && hasContent(f, taken);
  });
// folders that come along in an archive but are no mod of their own
const EXTRA = /^(sources?|src|docs?|templates?|screenshots?)$/i;

// Moves everything usable out of an extracted folder. Returns the list of placed paths.
// The moves are only planned at first: an archive that is refused must leave mods/ as it was.
function placeTree(root, kind, category, modsDir, name = 'Mod') {
  if (!TRACK_CATEGORIES.includes(category)) category = 'motocross'; // a bike archive with a "tracks" folder has no category
  const placed = [];
  const target = kind === 'track' ? path.join(modsDir, 'tracks', category) : path.join(modsDir, 'bikes');
  const pkzs = [];
  const moves = [], taken = new Set();
  const plan = (src, dest, merge) => { moves.push([src, dest, merge]); taken.add(src); return dest; };
  const left = dir => entries(dir).filter(e => !taken.has(path.join(dir, e.name)));
  // looked up before anything moves: these are not a mod folder themselves
  const wraps = new Set(entries(root).filter(e => e.isDirectory() && (sorts(path.join(root, e.name)) || (kind === 'track' && isCategory(path.join(root, e.name), e.name.toLowerCase())))).map(e => e.name));

  (function walk(dir, depth) {
    for (const e of left(dir)) {
      const full = path.join(dir, e.name);
      const lower = e.name.toLowerCase();
      if (e.isDirectory()) {
        if (lower === 'tyres') {
          for (const t of left(full)) placed.push(plan(path.join(full, t.name), path.join(modsDir, 'tyres', t.name), true));
        } else if (lower === 'bikes') {
          for (const b of left(full)) placed.push(plan(path.join(full, b.name), path.join(modsDir, 'bikes', b.name), true));
        } else if (lower === 'tracks') {
          for (const c of left(full)) {
            const sub = path.join(full, c.name);
            if (c.isDirectory() && TRACK_CATEGORIES.includes(c.name.toLowerCase())) {
              for (const t of left(sub)) placed.push(plan(path.join(sub, t.name), path.join(modsDir, 'tracks', c.name.toLowerCase(), t.name)));
            } else placed.push(plan(sub, path.join(modsDir, 'tracks', category, c.name)));
          }
        } else {
          // "motocross/MyTrack/" without "tracks/" above it: its unpacked tracks go into that category
          if (kind === 'track' && isCategory(full, lower, taken)) {
            for (const t of left(full)) {
              const sub = path.join(full, t.name);
              if (t.isDirectory() && !entries(sub).some(f => /\.pkz$/i.test(f.name)) && hasContent(sub, taken)) placed.push(plan(sub, path.join(modsDir, 'tracks', lower, t.name)));
            }
          }
          if (depth < 4) walk(full, depth + 1);
        }
      } else if (lower.endsWith('.pkz')) pkzs.push(full);
    }
  })(root, 0);

  // A track archive often has both versions; the server only needs the server one. Other tracks in the same
  // archive (a ZIP with several mods) stay: only a player version that has a server twin is left out.
  const stem = p => path.basename(p).replace(/\.pkz$/i, '').replace(/server/gi, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const servers = kind === 'track' ? pkzs.filter(p => /server/i.test(path.basename(p))) : [];
  const twin = p => servers.some(sv => stem(sv) === stem(p)); // "Foo2" is another track than "Foo Server"
  // the same file name twice: one would silently replace the other. A "server" folder wins; equal size = same file.
  const byName = new Map();
  for (const p of pkzs) if (!servers.length || servers.includes(p) || !twin(p)) {
    const key = path.basename(p).toLowerCase(), had = byName.get(key);
    const rank = f => (kind === 'track' && /server/i.test(path.relative(root, f)) ? 1 : 0);
    if (had && rank(had) === rank(p) && fs.statSync(had).size !== fs.statSync(p).size)
      throw new Error(`Im Archiv liegt „${path.basename(p)}“ zweimal mit verschiedenem Inhalt. Entpack es selbst und lade nur die richtige Datei hoch.`);
    if (!had || rank(p) >= rank(had)) byName.set(key, p);
  }
  for (const p of byName.values()) placed.push(plan(p, path.join(target, path.basename(p))));

  // Unpacked mod folder without pkz (e.g. "MyTrack/terrain.hmp ..."): move the top-level folder(s), also when
  // something else in the archive was placed already (the archive is deleted afterwards).
  // Loose files (the mod was zipped without its folder): everything goes into one, named after the archive,
  // else they are invisible in the list. Readmes, pictures and system files alone don't count.
  if (!placed.length && left(root).some(e => !e.isDirectory() && !JUNK.test(e.name))) {
    for (const e of left(root)) plan(path.join(root, e.name), path.join(target, name, e.name), true);
    placed.push(path.join(target, name));
  } else {
    for (const e of left(root)) {
      const full = path.join(root, e.name);
      const dest = path.join(target, e.name);
      // next to something already planned: not the same place twice (one would replace the other), and no extras
      const extra = () => !wraps.has(e.name) && !EXTRA.test(e.name) && !placed.includes(dest)
        && !(kind === 'track' && placed.includes(`${dest}.pkz`)) && hasContent(full, taken); // a bike's folder holds its paints
      if (e.isDirectory() && (!placed.length || extra())) placed.push(plan(full, dest, kind === 'bike'));
    }
  }
  // only tyres or the like got in, and something is still lying there: better say so than "done" and delete it
  const own = path.join(modsDir, kind === 'track' ? 'tracks' : 'bikes') + path.sep; // any category counts
  if (!placed.some(p => p.startsWith(own)) && left(root).some(e => e.isDirectory() && hasContent(path.join(root, e.name), taken))) {
    throw new Error('Das Panel kann einen Teil des Archivs nicht einsortieren. Entpack es selbst und lade die Strecke oder das Bike einzeln hoch.');
  }
  for (const [src, dest, merge] of moves) move(src, dest, merge);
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
    const placed = placeTree(dir, kind, category, modsDir, path.basename(file).replace(ARCHIVE, ''));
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
  // a folder next to "<name>.pkz" holds that bike's paints (OEM pack): it is not a second bike
  const all = list(path.join(modsDir, 'bikes'));
  const packed = new Set(all.filter(e => !e.isDirectory()).map(e => modName(e.name).toLowerCase()));
  const bikes = all.filter(e => !e.isDirectory() || !packed.has(e.name.toLowerCase())).map(e => ({ name: modName(e.name), file: e.name }));
  return { tracks, bikes };
}

// Tracks that come with the game (PiBoSo's own). The install layout varies, so every folder named "tracks"
// (any case) up to 3 levels under the game folder is read, except mods/ and the panel's own folders. A .pkz
// or a folder is one track, its name (without .pkz) is the track id for dedicated.ini; category folders
// (motocross, ...) are looked into. Returns { tracks, folder } (folder: where the first track was found).
const SKIP_DIRS = ['mods', 'node_modules', 'results', 'logs'];
function stockScan(gameDir) {
  const out = new Map();
  let folder = '';
  const list = dir => { try { return entries(dir); } catch { return []; } };
  const walk = (dir, depth) => {
    for (const e of list(dir)) {
      if (e.isDirectory() && depth < 2 && TRACK_CATEGORIES.includes(e.name.toLowerCase())) walk(path.join(dir, e.name), depth + 1);
      else if (e.isDirectory() || /\.pkz$/i.test(e.name)) out.set(modName(e.name).toLowerCase(), { name: modName(e.name), file: e.name });
    }
  };
  const find = (dir, depth) => {
    for (const e of list(dir)) {
      if (!e.isDirectory() || SKIP_DIRS.includes(e.name.toLowerCase()) || /-alt$/i.test(e.name)) continue;
      const sub = path.join(dir, e.name);
      if (e.name.toLowerCase() === 'tracks') {
        const before = out.size;
        walk(sub, 0);
        if (!folder && out.size > before) folder = path.relative(gameDir, sub).split(path.sep).join('/');
      } else if (depth < 3) find(sub, depth + 1);
    }
  };
  if (gameDir) find(gameDir, 1);
  return { tracks: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)), folder };
}
const stockTracks = gameDir => stockScan(gameDir).tracks;

// PiBoSo's official track list; the dedicated server finds these by full name even if no folder has that id.
const STOCK_FALLBACK = ['Practice', 'MXB Club', 'Maryland', 'Enduro', 'Forest', 'Winchester', 'Winchester MXoN', 'Washington',
  'Mantua', 'Assen', 'Holjes', 'Nevada 2013', 'Nevada 2018', 'Straight Rhythm'];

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
  // a saved path that no longer exists (panel folder moved) must not mean "nothing to keep"
  let from = oldDir && fs.existsSync(oldDir) ? oldDir : (fs.existsSync(base) ? findExe(base) : '');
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
// paints: a bike deleted by hand takes its paint folder along, else the folder is listed as a bike again. Not after an update.
function removeMod(modsDir, kind, category, file, { paints = false } = {}) {
  if (!file || file !== path.basename(file) || file.startsWith('.')) throw new Error('Ungültiger Name');
  if (kind === 'track' && !TRACK_CATEGORIES.includes(category)) throw new Error('Ungültige Kategorie');
  const p = kind === 'track' ? path.join(modsDir, 'tracks', category, file) : path.join(modsDir, 'bikes', file);
  fs.rmSync(p, { recursive: true, force: true });
  if (paints && kind === 'bike' && /\.pkz$/i.test(file)) fs.rmSync(p.slice(0, -4), { recursive: true, force: true });
}

module.exports = { watching, TAR, extract, move, placeTree, installFile, listInstalled, stockTracks, stockScan, STOCK_FALLBACK, removeMod, findExe, swapGameFolder, recoverGameSwap, TRACK_CATEGORIES };
