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
const orphans = new Set(); // pids of old processes being stopped right now
// Resolves once the orphans killed at panel start are gone (their port is free again), at most maxMs.
async function orphansGone(maxMs = 30000) {
  const end = Date.now() + maxMs;
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  for (;;) {
    for (const pid of orphans) if (!alive(pid)) orphans.delete(pid);
    if (!orphans.size || Date.now() >= end) return;
    await new Promise(r => setTimeout(r, 500));
  }
}
function killOrphan(pidFile, looksLike, cwd, { read, cwd: cwdOf, kill, later } = sys) {
  let pid;
  try { pid = Number(read(pidFile)); } catch { return false; }
  const drop = () => { try { fs.rmSync(pidFile, { force: true }); } catch {} }; // pid file may not exist
  if (!Number.isInteger(pid) || pid <= 1 || !cwd || process.platform === 'win32') { drop(); return false; }
  // parent is a running panel: not an orphan (second panel start), leave the game and its pid file alone
  try {
    const stat = read(`/proc/${pid}/stat`);
    const parent = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
    if (/node.*index\.js/.test(read(`/proc/${parent}/cmdline`).replace(/\0/g, ' '))) return false;
  } catch {} // no such process: decided below
  drop();
  try {
    if (!looksLike.test(read(`/proc/${pid}/cmdline`).replace(/\0/g, ' '))) return false;
    if (path.resolve(cwdOf(pid)) !== path.resolve(cwd)) return false;
  } catch { return false; }
  const signal = sig => { try { kill(-pid, sig); } catch { try { kill(pid, sig); } catch {} } }; // process already gone
  if (kill === sys.kill) orphans.add(pid);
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
  let stopping = false; // stop() sent, process not gone yet (Minecraft may take a minute to save)

  function push(line) {
    log.push(line);
    if (log.length > 1000) log.splice(0, log.length - 1000);
    events.emit('log', line);
  }

  if (pidFile && looksLike && killOrphan(pidFile, looksLike, cwd)) push(`[Panel] Alter ${name}-Prozess von vor dem Panel-Neustart wurde beendet.`);

  const status = () => ({ running: !!proc, since: proc ? startedAt : 0, ...(proc && stopping ? { stopping: true } : {}) });

  // detached on Linux: own process group, so stop() also ends child processes
  function start(cmd, args, opts = {}) {
    if (proc) throw new Error(`${name} läuft bereits`);
    const p = spawn(cmd, args, { ...opts, detached: process.platform !== 'win32' });
    stopRequested = false;
    stopping = false;
    proc = p;
    startedAt = Date.now();
    p.stdin?.on('error', () => {}); // no pipes when spawn fails (too many open files): the 'error' event below reports it
    readLines(p, filter ? l => { if (filter(l) !== false) push(l); } : push);
    if (pidFile && p.pid) try { fs.mkdirSync(path.dirname(pidFile), { recursive: true }); fs.writeFileSync(pidFile, String(p.pid)); } catch {} // pid file is only a restart aid
    const ended = msg => {
      if (proc !== p) return;
      if (pidFile) try { fs.rmSync(pidFile, { force: true }); } catch {} // pid file may not exist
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
  // killAlways: SIGKILL the group and run onKill even if the started process already ended (MX Bikes: xvfb-run
  // exits at once and leaves Wine running); onKill is skipped if a new process was started meanwhile.
  function stop({ stopCommand, grace = 15000, killAfter = grace + 15000, onKill, killAlways = false } = {}) {
    stopRequested = true; // also when not running: a crash restart may be waiting (supervisor.js)
    if (!proc) return;
    const p = proc;
    if (stopping) return; // a second click must not send "stop" again
    stopping = true;
    push(`[Panel] ${name} wird gestoppt …`);
    events.emit('status', status());
    const kill = sig => {
      try { process.platform === 'win32' ? p.kill() : process.kill(-p.pid, sig); } catch {} // process already gone
    };
    if (stopCommand) {
      p.stdin.write(stopCommand + '\n');
      setTimeout(() => { if (proc === p) kill('SIGTERM'); }, grace);
    } else kill('SIGTERM');
    // only this same process: after a quick Stop+Start the new one must live
    setTimeout(() => {
      if (proc === p) { kill('SIGKILL'); onKill?.(); }
      else if (killAlways) { kill('SIGKILL'); if (!proc) onKill?.(); } // old group only: a new server has its own
    }, killAfter);
  }

  // quiet: not echoed to the console (for the panel's own polling such as "list")
  function write(text, { quiet = false } = {}) {
    if (!proc) throw new Error(`${name} läuft nicht`);
    // one line per command: a line break would run a second command ("say hi\nop name"); MX Bikes' trailing \r is its own
    text = String(text).replace(/[\r\n]+(?!$)/g, ' ');
    if (!quiet) push(`> ${text}`);
    // typed in the console: not a crash. Only Minecraft (the one with wantedExit) stops on it, the other games keep running
    if (wantedExit && text.trim() === 'stop') stopRequested = true;
    proc.stdin.write(text + '\n');
  }

  return { events, log, push, start, stop, write, status, pid: () => proc?.pid || 0, wasStopped: () => stopRequested };
}

module.exports = { createProc, readLines, killOrphan, orphansGone };
