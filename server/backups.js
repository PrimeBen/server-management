// Backups of the CONFIGURATION (not worlds, mods or game files) for MX Bikes and Assetto Corsa.
// One backup = a tar.gz with fixed file names; what may go in and where it is written back comes from the game's `targets()`
// (an allowlist: a name that is not in it is never restored). Minecraft has its own world backups and only reports through `events`.
// events 'backup': { game, label, kind: created|failed|restored|removed|warn|ok, name?, size?, reason?, error?, key?, text?, attachment? }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const files = require('./files');
const resources = require('./resources');
const { redactConfig } = require('./logs');

const events = new EventEmitter();
const KEEP = 10; // daily ones; manual, pre-restore and pre-update ones stay until deleted by hand
const AUTO_RE = /-auto(-\d+)?\.tar\.gz$/;
const MIN_FREE = 2e9; // warn below 2 GB free (absolute: this kind of machine is often 90% full)
const STALE_MS = 48 * 3600e3;
const ATTACH_MAX = 400e3;
const emit = e => { try { events.emit('backup', e); } catch {} }; // a listener must never break a backup

const tar = args => new Promise((resolve, reject) =>
  execFile(...resources.lowPriority(files.TAR, args), { maxBuffer: 1 << 24 }, err => {
    if (err) { console.error(`[Panel] Backup (tar): ${err.message}`); return reject(new Error('Backup fehlgeschlagen (tar). Ist die Platte voll? Details stehen im Log des Panels.')); } // the real message holds paths
    resolve();
  }));

// game: { id, label, dir() (backup folder), targets() -> { name: absolute path } of what exists now,
//         resolve(name) -> absolute path or null (the allowlist for restore), running() }
function createBackups(game) {
  const dir = () => game.dir();
  const readState = () => { try { return JSON.parse(fs.readFileSync(path.join(dir(), 'state.json'), 'utf8')); } catch { return {}; } };
  const saveState = patch => { fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(path.join(dir(), 'state.json'), JSON.stringify({ ...readState(), ...patch })); };
  let busy = false;
  const locked = async fn => {
    if (busy) throw new Error('Backup oder Wiederherstellung läuft gerade. Warte kurz.');
    busy = true;
    try { return await fn(); } finally { busy = false; }
  };

  // sorted names + contents: the same configuration gives the same hash
  const hash = (items = game.targets()) => {
    const h = crypto.createHash('sha1');
    for (const [n, p] of Object.entries(items).sort(([a], [b]) => a.localeCompare(b))) h.update(n + '\0').update(fs.readFileSync(p));
    return h.digest('hex');
  };

  const ls = () => { try { return fs.readdirSync(dir()); } catch { return []; } };

  function list() {
    let names = [];
    try { names = fs.readdirSync(dir()).filter(f => f.endsWith('.tar.gz')); } catch {} // no backups yet
    return names.map(name => { const st = fs.statSync(path.join(dir(), name)); return { name, size: st.size, date: st.mtime.toISOString(), t: st.mtimeMs }; })
      .sort((a, b) => b.t - a.t || b.name.localeCompare(a.name)).map(({ t, ...b }) => b);
  }
  function file(name) {
    const n = String(name || '');
    if (n !== path.basename(n) || !n.endsWith('.tar.gz') || !fs.existsSync(path.join(dir(), n))) throw new Error('Backup nicht gefunden');
    return path.join(dir(), n);
  }

  // The attachment is built from the same files with passwords and keys blanked: the backup itself stays complete, Discord never sees a secret.
  function attachment(items) {
    let text = '';
    for (const [n, p] of Object.entries(items)) {
      const raw = fs.readFileSync(p), u = raw.toString('utf8');
      text += `===== ${n} =====\n${redactConfig(u.includes('\uFFFD') ? raw.toString('latin1') : u)}\n\n`; // AssettoServer files are ANSI, others UTF-8
    }
    return { name: `${game.id}-konfiguration.txt`, text: text.slice(0, ATTACH_MAX) };
  }

  async function createUnlocked(reason) {
    const items = game.targets();
    if (!Object.keys(items).length) throw new Error('Es gibt noch keine Konfiguration zum Sichern');
    fs.mkdirSync(dir(), { recursive: true });
    const d = new Date(), p2 = n => String(n).padStart(2, '0');
    const tag = String(reason || '').replace(/[^\w-]/g, '').slice(0, 30);
    const base = `konfig-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${tag ? '-' + tag : ''}`;
    let name = `${base}.tar.gz`;
    for (let i = 2; fs.existsSync(path.join(dir(), name)); i++) name = `${base}-${i}.tar.gz`;
    const out = path.join(dir(), name), stage = fs.mkdtempSync(path.join(dir(), '.stage-'));
    let saved = '';
    try {
      for (const [n, p] of Object.entries(items)) { fs.mkdirSync(path.dirname(path.join(stage, n)), { recursive: true }); fs.copyFileSync(p, path.join(stage, n)); }
      await tar(['-czf', out + '.tmp', '-C', stage, '.']);
      fs.renameSync(out + '.tmp', out);
      saved = hash(Object.fromEntries(Object.keys(items).map(n => [n, path.join(stage, n)]))); // what is in the backup, not what the file says by now
    } catch (e) { fs.rmSync(out + '.tmp', { force: true }); throw e; }
    finally { fs.rmSync(stage, { recursive: true, force: true }); }
    for (const b of list().filter(b => AUTO_RE.test(b.name)).slice(KEEP)) fs.rmSync(path.join(dir(), b.name), { force: true });
    try { saveState({ lastHash: saved, lastAt: Date.now(), failDay: '' }); } catch {} // the backup exists; at worst the next tick makes one more
    return { name, size: fs.statSync(out).size, items };
  }

  async function create(reason = 'manuell') {
    try {
      const r = await locked(() => createUnlocked(reason));
      emit({ game: game.id, label: game.label, kind: 'created', name: r.name, size: r.size, reason, attachment: attachment(r.items) });
      return r.name;
    } catch (e) { emit({ game: game.id, label: game.label, kind: 'failed', reason, error: e.message }); throw e; }
  }

  // Unpacks into a temp folder first; only allowlisted names are written back, each through a temp file and a rename.
  async function restore(name) {
    if (game.running()) throw new Error(`Stoppe zuerst den Server (${game.label})`);
    const archive = file(name);
    try {
      const safety = await locked(async () => {
        const tmp = fs.mkdtempSync(path.join(dir(), '.restore-'));
        let made = '';
        try {
          let safety = '';
          if (Object.keys(game.targets()).length) safety = made = (await createUnlocked('vor-wiederherstellung')).name;
          await files.extract(archive, tmp, { links: 'inside' }).catch(() => { throw new Error('Das Backup lässt sich nicht entpacken. Es ist beschädigt, oder die Platte ist voll'); });
          const found = [];
          const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (e.isFile()) found.push(r); } };
          walk(tmp, '');
          const plan = found.map(n => [n, game.resolve(n)]).filter(([, p]) => p);
          if (!plan.length) throw new Error('Im Backup ist keine Konfiguration, die ich zurückschreiben darf');
          if (game.running()) throw new Error(`Der Server wurde inzwischen gestartet (${game.label})`); // checked again right before writing
          const before = game.beforeRestore?.();
          for (const [, p] of plan) fs.mkdirSync(path.dirname(p), { recursive: true });
          try { for (const [n, p] of plan) fs.copyFileSync(path.join(tmp, n), p + '.tmp'); } // all copied first: a full disk stops here, nothing replaced yet
          catch (e) { for (const [, p] of plan) fs.rmSync(p + '.tmp', { force: true }); throw e; }
          for (const [, p] of plan) fs.renameSync(p + '.tmp', p);
          game.restored?.(before);
          return safety;
        } catch (e) { throw new Error(`Wiederherstellen fehlgeschlagen: ${e.message}${made ? `. Der Stand davor ist als ${made} gesichert.` : ''}`); }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      });
      emit({ game: game.id, label: game.label, kind: 'restored', name, safety });
    } catch (e) { emit({ game: game.id, label: game.label, kind: 'failed', reason: `Wiederherstellen ${name}`, error: e.message }); throw e; }
  }

  function remove(name) { fs.rmSync(file(name)); emit({ game: game.id, label: game.label, kind: 'removed', name }); }

  // From 4 o'clock, once a day, and only if the configuration changed since the last backup.
  // A failure is reported once a day (the tick retries every 10 minutes); warnings are reported when they start and when they end.
  function tick(now = new Date()) {
    const st = readState();
    let freeBytes = null;
    try { const s = fs.statfsSync(fs.existsSync(dir()) ? dir() : path.dirname(dir())); freeBytes = s.bavail * s.bsize; } catch {} // not supported everywhere
    if (freeBytes != null) emit(freeBytes < MIN_FREE ? { game: game.id, label: game.label, kind: 'warn', key: 'disk', text: `Nur noch ${(freeBytes / 1e9).toFixed(1)} GB Platz frei` } : { game: game.id, kind: 'ok', key: 'disk' });
    let changed;
    try { changed = Object.keys(game.targets()).length > 0 && hash() !== st.lastHash; } catch { return; }
    const stale = changed && st.failDay && st.lastAt && Date.now() - st.lastAt > STALE_MS;
    emit(stale ? { game: game.id, label: game.label, kind: 'warn', key: 'stale', text: 'Die Konfiguration hat sich geändert, aber seit über 48 Stunden gibt es kein neues Backup' } : { game: game.id, kind: 'ok', key: 'stale' });
    const day = now.toDateString();
    if (!changed || now.getHours() < 4 || st.failDay === day || st.autoDay === day) return;
    if (busy) return; // a manual backup or a restore is running: the next tick tries again
    const note = patch => { try { saveState(patch); } catch {} }; // a full disk must not throw here
    return create('auto').then(() => note({ autoDay: day }), () => note({ failDay: day })); // create() already reported a failure (returned for the tests)
  }
  function startDailyBackups() {
    for (const f of ls()) if (/^\.(stage|restore)-/.test(f) || f.endsWith('.tar.gz.tmp')) fs.rmSync(path.join(dir(), f), { recursive: true, force: true }); // leftovers of a crash
    const timer = setInterval(tick, 10 * 60 * 1000);
    timer.unref();
    tick();
    return timer;
  }

  return { list, create, restore, remove, file, startDailyBackups, tick };
}

module.exports = { createBackups, events, emit, KEEP };
