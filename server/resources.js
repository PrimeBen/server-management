// CPU cores and RAM per game server, set in the panel's general settings.
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./store');

const file = path.join(store.paths.data, 'resources.json');
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
const cpus = () => os.cpus().length;
const totalMb = () => Math.floor(os.totalmem() / 1048576);

// 0 = no limit
const get = id => ({ cores: 0, ramMb: 0, ...read()[id] });

function set(id, { cores = 0, ramMb = 0 } = {}) {
  cores = Number(cores);
  ramMb = Number(ramMb);
  if (!Number.isInteger(cores) || cores < 0 || cores > cpus()) throw new Error(`CPU-Kerne: 0 (alle) bis ${cpus()}`);
  if (!Number.isInteger(ramMb) || (ramMb && (ramMb < 512 || ramMb > totalMb()))) throw new Error(`Arbeitsspeicher: 0 (automatisch) oder 512 bis ${totalMb()} MB`);
  const all = read();
  all[id] = { cores, ramMb };
  fs.writeFileSync(file + '.tmp', JSON.stringify(all, null, 2));
  fs.renameSync(file + '.tmp', file);
  return all[id];
}

// Each limited game gets its own cores, in this order, so two limited games don't share the same few
// cores while the rest idle. Wraps around when the sum is more than the machine has.
const ORDER = ['mxbikes', 'minecraft', 'assetto'];
function coreList(id, all = read(), n = cpus()) {
  const cores = Number(all[id]?.cores) || 0;
  if (!cores || cores >= n) return '';
  let first = 0;
  for (const other of ORDER) { if (other === id) break; first += Number(all[other]?.cores) || 0; }
  first %= n;
  return Array.from({ length: cores }, (_, i) => (first + i) % n).join(',');
}

const hasTaskset = () => ['/usr/bin/taskset', '/bin/taskset'].some(f => fs.existsSync(f));

// [cmd, args] pinned via taskset (util-linux). Children inherit it. Without taskset the game runs unpinned.
function wrap(id, cmd, args, push = () => {}) {
  const list = process.platform === 'linux' ? coreList(id) : '';
  if (!list) return [cmd, args];
  if (!hasTaskset()) { push('[Panel] taskset fehlt (Paket util-linux), der Server läuft ohne CPU-Kern-Begrenzung.'); return [cmd, args]; }
  return ['taskset', ['-c', list, cmd, ...args]];
}

module.exports = { get, set, wrap, cpus, totalMb, coreList };
