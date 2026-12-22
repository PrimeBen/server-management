const test = require('node:test');
const assert = require('node:assert');
const { createProc, killOrphan } = require('../server/proc');

test('proc: whole lines across chunk boundaries, status after exit, quiet write', async () => {
  const p = createProc('Test');
  // half a line, a pause, then the rest plus a UTF-8 character split over two writes
  const script = `process.stdout.write('There are 1 of a ma'); setTimeout(() => { process.stdout.write(Buffer.from([0x78, 0x20, 0xc3])); process.stdout.write(Buffer.from([0xa4, 0x0a])); process.stdin.once('data', d => { process.stdout.write('got ' + d); process.exit(3); }); }, 50);`;
  const done = new Promise(r => p.events.on('status', s => { if (!s.running) r(); }));
  p.start(process.execPath, ['-e', script]);
  assert.equal(p.status().running, true);
  setTimeout(() => p.write('list', { quiet: true }), 150);
  await done;
  assert.deepEqual(p.log, ['There are 1 of a max ä', 'got list', '[Panel] Test beendet (Code 3).']);
});

test('proc: filter keeps lines out of the console, wantedExit marks an exit as a wanted stop', async () => {
  const seen = [];
  const p = createProc('Test', { filter: l => { seen.push(l); return !l.startsWith('geheim'); }, wantedExit: code => code === 0 });
  const done = () => new Promise(r => p.events.on('status', function f(s) { if (!s.running) { p.events.off('status', f); r(); } }));
  let ended = done();
  p.start(process.execPath, ['-e', "console.log('a'); console.log('geheim 1'); console.log('b')"]);
  await ended;
  assert.deepEqual(seen, ['a', 'geheim 1', 'b']);
  assert.deepEqual(p.log, ['a', 'b', '[Panel] Test beendet (Code 0).']);
  assert.equal(p.wasStopped(), true, 'exit code 0 counts as wanted');
  ended = done();
  p.start(process.execPath, ['-e', 'process.exit(1)']);
  await ended;
  assert.equal(p.wasStopped(), false, 'other codes are a crash');
});

test('proc: orphan from an old panel is killed only if /proc shows the expected program', () => {
  if (process.platform === 'win32') return;
  const files = { '/pid': '4242', '/proc/4242/cmdline': 'java\0-jar\0fabric.jar' };
  const killed = [];
  const io = {
    read: f => { if (!(f in files)) throw new Error('ENOENT'); return files[f]; },
    cwd: () => '/data/games/minecraft/server',
    kill: (pid, sig) => killed.push([pid, sig]),
    later: fn => fn(),
  };
  assert.equal(killOrphan('/pid', /java/, '/data/games/minecraft/server', io), true);
  assert.deepEqual(killed, [[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
  // pid reused by something else: another program, or the same program in another folder
  assert.equal(killOrphan('/pid', /AssettoServer/, '/data/games/minecraft/server', io), false);
  assert.equal(killOrphan('/pid', /java/, '/home/someone/other-server', io), false);
  assert.equal(killOrphan('/nope', /java/, '/data/games/minecraft/server', io), false);
  assert.equal(killed.length, 2);
});

test('proc: stop kills after killAfter ms and then runs onKill, a quick restart is not killed', async () => {
  const p = createProc('Stur');
  const ended = () => new Promise(r => p.events.on('status', function f(s) { if (!s.running) { p.events.off('status', f); r(); } }));
  // ignores SIGTERM where it exists (Linux); on Windows kill() ends it at once
  const stubborn = "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)";
  let kills = 0;
  const ready = new Promise(r => p.events.on('log', l => { if (l === 'ready') r(); }));
  p.start(process.execPath, ['-e', stubborn]);
  let done = ended();
  await ready; // SIGTERM before the handler is installed would end it at once
  const t = Date.now();
  p.stop({ killAfter: 200, onKill: () => { kills++; } });
  await done;
  if (process.platform !== 'win32') assert.ok(Date.now() - t >= 150, 'SIGTERM alone must not end it');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(kills, process.platform === 'win32' ? 0 : 1);
  // stop, start again at once: the pending kill must not hit the new process
  p.start(process.execPath, ['-e', 'setTimeout(() => {}, 600)']);
  done = ended();
  p.stop({ killAfter: 100, onKill: () => { kills++; } });
  await done;
  p.start(process.execPath, ['-e', 'setTimeout(() => {}, 400)']);
  const second = ended();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(p.status().running, true, 'new process survives the old pending kill');
  await second;
});

test('proc: "stopping" while the stop runs, a second stop sends nothing again', async () => {
  const p = createProc('Langsam');
  const seen = [];
  p.events.on('status', s => seen.push(s));
  p.start(process.execPath, ['-e', "process.stdin.on('data', d => { if (String(d).includes('stop')) setTimeout(() => process.exit(0), 100); })"]);
  const ended = new Promise(r => p.events.on('status', s => { if (!s.running) r(); }));
  p.stop({ stopCommand: 'stop', grace: 5000 });
  assert.equal(p.status().stopping, true);
  assert.equal(seen.at(-1).stopping, true, 'the page hears it at once');
  p.stop({ stopCommand: 'stop', grace: 5000 });
  assert.equal(p.log.filter(l => /wird gestoppt/.test(l)).length, 1);
  await ended;
  assert.deepEqual(p.status(), { running: false, since: 0 });
});

test('proc: orphansGone resolves at once without orphans', async () => {
  const { orphansGone } = require('../server/proc');
  const t = Date.now();
  await orphansGone(1000);
  assert.ok(Date.now() - t < 100);
});

test('proc: killAlways runs SIGKILL and onKill even when the started wrapper already ended, not after a restart (C3)', async () => {
  const p = createProc('Wrapper');
  const ended = () => new Promise(r => p.events.on('status', function f(s) { if (!s.running) { p.events.off('status', f); r(); } }));
  let kills = 0;
  p.start(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
  let done = ended();
  p.stop({ killAfter: 150, killAlways: true, onKill: () => { kills++; } });
  await done; // SIGTERM ended it (like xvfb-run exiting at once)
  await new Promise(r => setTimeout(r, 300));
  assert.equal(kills, 1, 'wineserver -k still runs');
  p.start(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
  done = ended();
  p.stop({ killAfter: 150, killAlways: true, onKill: () => { kills++; } });
  await done;
  p.start(process.execPath, ['-e', 'setTimeout(() => {}, 600)']);
  const next = ended();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(kills, 1, 'no wineserver -k while a new server runs');
  assert.equal(p.status().running, true);
  await next;
});
