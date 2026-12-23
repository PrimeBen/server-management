// Load history: one sample per minute (machine CPU/RAM, which games run, player count where known).
// A point is [t, cpu %, ram used MB, running bitmask (bit i = GAME_IDS[i]), players per game (null = unknown)...].
// Points older than 24 h are merged into 5-minute points, older than 7 days dropped: bounded in memory and on disk.
const fs = require('fs');
const store = require('./store');

const GAME_IDS = ['mxbikes', 'minecraft', 'assetto', 'beammp'];
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const KEEP = 7 * DAY, FINE = DAY, BUCKET = 5 * MIN, FLUSH = 5 * MIN;
const RANGES = { '6h': 6 * HOUR, '24h': DAY, '7d': 7 * DAY };
const COLS = 3 + 1 + GAME_IDS.length;

// Merge points of one bucket: CPU and RAM averaged, "was running" OR-ed, players = highest known value.
function merge(rows) {
  const avg = i => Math.round(rows.reduce((s, r) => s + r[i], 0) / rows.length * 10) / 10;
  const out = [rows[0][0], avg(1), Math.round(avg(2)), rows.reduce((m, r) => m | r[3], 0)];
  for (let i = 4; i < COLS; i++) {
    const known = rows.map(r => r[i]).filter(v => v != null);
    out.push(known.length ? Math.max(...known) : null);
  }
  return out;
}

// Appends a sample, then keeps the ring within bounds. Pure: returns the new array.
function add(points, p, now = p[0]) {
  const all = [...points, p].filter(r => r[0] > now - KEEP);
  const out = [], bucket = new Map();
  const cut = Math.floor((now - FINE) / BUCKET) * BUCKET; // only whole buckets: merging one twice would skew its average
  for (const r of all) {
    if (r[0] >= cut) { out.push(r); continue; }
    const k = Math.floor(r[0] / BUCKET);
    if (!bucket.has(k)) bucket.set(k, []);
    bucket.get(k).push(r);
  }
  return [...[...bucket.values()].map(merge), ...out].sort((a, b) => a[0] - b[0]);
}

const valid = r => Array.isArray(r) && r.length === COLS && r.slice(0, 4).every(Number.isFinite) && r.slice(4).every(v => v == null || Number.isFinite(v));

function create({ file, sample, now = Date.now }) {
  const saved = store.readJson(file).points;
  // points from before a game was added have fewer columns: unknown for that game, not dropped
  let points = (Array.isArray(saved) ? saved : []).map(r => (Array.isArray(r) && r.length > 4 && r.length < COLS ? [...r, ...Array(COLS - r.length).fill(null)] : r)).filter(valid);
  let dirty = false, lastWrite = 0, timer = null;
  const memo = new Map(); // range name -> { points, minute, result }
  function flush() {
    if (!dirty) return;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, points }), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
      dirty = false; lastWrite = now();
    } catch (e) { console.error(`[Panel] Verlauf nicht gespeichert: ${e.message}`); }
  }
  function tick() {
    const t = now(), s = sample();
    points = add(points, [t, s.cpu, s.ramMb, s.running, ...s.players], t);
    dirty = true;
    if (t - lastWrite >= FLUSH) flush();
  }
  return {
    tick, flush,
    start() { timer ??= setInterval(tick, MIN); timer.unref(); },
    range(name) {
      const ms = RANGES[name];
      if (!ms) throw new Error('Unbekannter Zeitraum');
      // Same object until a sample arrives or the minute changes (the window edge moves by less than that): the route
      // can then stringify and compress it once, and the browser's repeat visits get a 304.
      const minute = Math.floor(now() / MIN), m = memo.get(name);
      if (m?.points === points && m.minute === minute) return m.result;
      const from = now() - ms;
      const result = { games: GAME_IDS, points: points.filter(r => r[0] >= from) };
      memo.set(name, { points, minute, result });
      return result;
    },
  };
}

module.exports = { create, add, merge, GAME_IDS, RANGES };
