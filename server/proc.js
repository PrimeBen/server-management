// Runs one game server process: start, stop (polite command first, then signals), console log, status events.
// Used by the Minecraft and Assetto Corsa modules; MX Bikes keeps its own (Wine) process code in games/mxbikes.js.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const EventEmitter = require('events');

// Whole lines only: chunks can end mid-line or mid-UTF-8 character.
function readLines(p, push) {
  for (const s of [p.stdout, p.stderr]) {
    if (!s) continue;
    readline.createInterface({ input: s, crlfDelay: Infinity }).on('line', l => { if (l.trim()) push(l); });
  }
}

// A game left running by a panel that died without stopping it (pid file still there): stop it, so its
// port is free again. Only if /proc says the pid is still that program in that folder (pids get reused,
// e.g. after a reboot). SIGTERM first so Minecraft saves the world, SIGKILL 30 s later if still there.
const sys = {
  read: f => fs.readFileSync(f, 'utf8'),
  cwd: pid => fs.readlinkSync(`/proc/${pid}/cwd`),
  kill: (pid, sig) => process.kill(pid, sig),
  later: fn => setTimeout(fn, 30000).unref(),
};
function killOrphan(pidFile, looksLike, cwd, { read, cwd: cwdOf, kill, later } = sys) {
  let pid;
  try { pid = Number(read(pidFile)); } catch { return false; }
  try { fs.rmSync(pidFile, { force: true }); } catch {}
  if (!Number.isInteger(pid) || pid <= 1 || !cwd || process.platform === 'win32') return false;
  try {
    if (!looksLike.test(read(`/proc/${pid}/cmdline`).replace(/\0/g, ' '))) return false;
    if (path.resolve(cwdOf(pid)) !== path.resolve(cwd)) return false;
  } catch { return false; }
  const signal = sig => { try { kill(-pid, sig); } catch { try { kill(pid, sig); } catch {} } };
  signal('SIGTERM');
  later(() => signal('SIGKILL'));
  return true;
}

// filter(line): false keeps an output line out of the console (still seen by the filter itself).
// wantedExit(code): true when this exit, though not asked for by the panel, is no crash (e.g. /stop in the game).
function createProc(name, { pidFile, looksLike, cwd, filter, wantedExit } = {}) {
  const events = new EventEmitter();
  const log = [];
  let proc = null;
  let startedAt = 0;
  let stopRequested = false; // tells a crash apart from a wanted stop

  function push(line) {
    log.push(line);
    if (log.length > 1000) log.splice(0, log.length - 1000);
    events.emit('log', line);
  }

  if (pidFile && looksLike && killOrphan(pidFile, looksLike, cwd)) push(`[Panel] Alter ${name}-Prozess von vor dem Panel-Neustart wurde beendet.`);

  const status = () => ({ running: !!proc, since: proc ? startedAt : 0 });

  // detached on Linux: own process group, so stop() also ends child processes
  function start(cmd, args, opts = {}) {
    if (proc) throw new Error(`${name} läuft bereits`);
    const p = spawn(cmd, args, { ...opts, detached: process.platform !== 'win32' });
    stopRequested = false;
    proc = p;
    startedAt = Date.now();
    p.stdin.on('error', () => {});
    readLines(p, filter ? l => { if (filter(l) !== false) push(l); } : push);
    if (pidFile && p.pid) try { fs.mkdirSync(path.dirname(pidFile), { recursive: true }); fs.writeFileSync(pidFile, String(p.pid)); } catch {}
    const ended = msg => {
      if (proc !== p) return;
      if (pidFile) try { fs.rmSync(pidFile, { force: true }); } catch {}
      proc = null;
      // after the last output lines, which readline may still deliver in this tick
      setImmediate(() => { push(msg); events.emit('status', status()); });
    };
    p.on('error', e => ended(`[Panel] Fehler beim Start: ${e.message}`));
    // 'exit', not 'close': a leftover child holding the output pipe would delay 'close' forever
    p.on('exit', code => {
      if (proc === p && wantedExit?.(code)) stopRequested = true;
      ended(`[Panel] ${name} beendet (Code ${code ?? '–'}).`);
    });
    events.emit('status', status());
    return p;
  }

  // stopCommand (e.g. "stop" for Minecraft) is written to stdin; after `grace` ms SIGTERM follows, after
  // `killAfter` ms SIGKILL and onKill (MX Bikes: wineserver -k).
  function stop({ stopCommand, grace = 15000, killAfter = grace + 15000, onKill } = {}) {
    stopRequested = true; // also when not running: a crash restart may be waiting (supervisor.js)
    if (!proc) return;
    const p = proc;
    push(`[Panel] ${name} wird gestoppt …`);
    const kill = sig => {
      try { process.platform === 'win32' ? p.kill() : process.kill(-p.pid, sig); } catch {}
    };
    if (stopCommand) {
      p.stdin.write(stopCommand + '\n');
      setTimeout(() => { if (proc === p) kill('SIGTERM'); }, grace);
    } else kill('SIGTERM');
    // only this same process: after a quick Stop+Start the new one must live
    setTimeout(() => { if (proc === p) { kill('SIGKILL'); onKill?.(); } }, killAfter);
  }

  // quiet: not echoed to the console (for the panel's own polling such as "list")
  function write(text, { quiet = false } = {}) {
    if (!proc) throw new Error(`${name} läuft nicht`);
    if (!quiet) push(`> ${text}`);
    if (text.trim() === 'stop') stopRequested = true; // typed in the console: not a crash
    proc.stdin.write(text + '\n');
  }

  return { events, log, push, start, stop, write, status, wasStopped: () => stopRequested };
}

module.exports = { createProc, readLines, killOrphan };
