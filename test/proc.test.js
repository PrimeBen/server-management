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
