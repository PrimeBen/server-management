// CPU and RAM of a running game: the sum over its process group (the game is started as group leader, see proc.js), read
// from /proc. Linux only; elsewhere null. CPU needs two readings: the first call (or one after a long pause) has cpu null.
const fs = require('fs');
const os = require('os');

const TICK = 100; // USER_HZ is 100 on every Linux the panel runs on
const PAGE = 4096;

// /proc/<pid>/stat: "pid (comm) state ppid pgrp ..."; comm may contain spaces and ")", so split after the last ")".
function parseStat(text) {
  const f = String(text).slice(String(text).lastIndexOf(')') + 2).split(' ');
  const pgrp = Number(f[2]), ticks = Number(f[11]) + Number(f[12]), rss = Number(f[21]) * PAGE;
  return Number.isFinite(pgrp + ticks + rss) ? { pgrp, ticks, rss } : null;
}

function readGroup(pid, fsys = fs) {
  let ticks = 0, rss = 0, n = 0;
  for (const d of fsys.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    let st;
    try { st = parseStat(fsys.readFileSync(`/proc/${d}/stat`, 'utf8')); } catch { continue; } // process ended meanwhile
    if (st?.pgrp === pid) { ticks += st.ticks; rss += st.rss; n++; }
  }
  return n ? { ticks, rss } : null;
}

const MIN_GAP = 2000; // several tabs poll /api/system: one /proc sweep per 2 s is enough, and shorter gaps make CPU % noisy
const prev = new Map(); // pid -> { t, ticks, last }
// { cpu: % of the whole machine or null, rssMb } or null
function usage(pid, { read = readGroup, now = Date.now, cpus = os.cpus().length, linux = process.platform === 'linux' } = {}) {
  if (!linux || !pid) return null;
  const t = now(), p = prev.get(pid);
  if (p && t >= p.t && t - p.t < MIN_GAP) return p.last;
  const g = read(pid);
  if (!g) { prev.delete(pid); return null; }
  const entry = { t, ticks: g.ticks, last: null };
  prev.set(pid, entry);
  const dt = p ? (t - p.t) / 1000 : 0;
  const cpu = dt > 0 && dt <= 60 && g.ticks >= p.ticks ? Math.round((g.ticks - p.ticks) / TICK / dt / cpus * 100) : null;
  return (entry.last = { cpu, rssMb: Math.round(g.rss / 1048576) });
}

module.exports = { parseStat, usage };
