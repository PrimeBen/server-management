const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createJobs = require('../server/jobs');
const createSessions = require('../server/sessions');

test('jobs: pruning keeps unpacking jobs, late updates for pruned jobs are dropped, a restarted job moves to the end', () => {
  const { jobs, job } = createJobs(() => {}, { keep: 2 });
  job('a', { id: 'a', title: 'A', state: 'entpackt' });
  job('b', { id: 'b', title: 'B', state: 'fertig' });
  job('c', { id: 'c', title: 'C', state: 'lädt' });
  assert.deepEqual([...jobs.keys()], ['a', 'c'], 'only the finished one goes');
  job('b', { state: 'fertig', placed: [] }); // late update without id
  assert.ok(!jobs.has('b'));
  job('a', { state: 'fertig' });
  job('a', { state: 'lädt', progress: 0 });
  assert.deepEqual([...jobs.keys()], ['c', 'a']);
});

test('sessions: kept on disk as hashes, survive a restart, alive() does not count as use', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-sess-')), 'sessions.json');
  let t = 1000;
  const a = createSessions({ file, now: () => t });
  a.add('token-one');
  a.add('token-two');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('token-one'), 'no plain tokens on disk');
  const b = createSessions({ file, now: () => t }); // panel restarted
  assert.equal(b.has('token-one'), true);
  b.keepOnly('token-one');
  assert.equal(b.alive('token-two'), false);
  assert.equal(createSessions({ file, now: () => t }).has('token-two'), false);
  t += 31 * 864e5;
  assert.equal(b.alive('token-one'), false);
});

test('login lockout: IPv6 counts per /64, IPv4-mapped as IPv4, and a cap for all failures per hour', () => {
  const createLockout = require('../server/lockout');
  assert.equal(createLockout.group('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(createLockout.group('2001:db8:1:2::'), '2001:db8:1:2::/64');
  assert.equal(createLockout.group('::ffff:192.168.1.9'), '192.168.1.9');
  let t = 0;
  const lock = createLockout({ max: 5, maxPerHour: 8, now: () => t });
  for (let i = 0; i < 5; i++) lock.attempt(`2001:db8:1:2::${i + 1}`); // new address per try
  assert.ok(lock.attempt('2001:db8:1:2::99').lockedMs > 0, 'the /64 is locked');
  for (let i = 0; i < 3; i++) assert.ok(!lock.attempt(`10.0.0.${i}`).lockedMs);
  assert.ok(lock.attempt('10.0.0.200').lockedMs > 0, 'cap for all addresses reached');
  t += 3600e3 + 1;
  assert.ok(!lock.attempt('10.0.0.200').lockedMs, 'lifts after an hour');
});

test('jobs: only finished or failed jobs can be removed, everyone is told, a missing one counts as gone', () => {
  const sent = [];
  const { jobs, job, remove, removeFinished } = createJobs((t, d) => sent.push([t, d.id]));
  for (const [id, state] of [['a', 'fertig'], ['b', 'fehler'], ['c', 'lädt'], ['d', 'entpackt'], ['e', 'fertig']]) job(id, { id, title: id, state });
  sent.length = 0;
  assert.equal(remove('c'), 'running');
  assert.equal(remove('d'), 'running');
  assert.equal(remove('zzz'), 'gone');
  assert.equal(remove('a'), 'ok');
  assert.deepEqual(sent, [['job-removed', 'a']]);
  assert.equal(removeFinished(), 2);
  assert.deepEqual([...jobs.keys()], ['c', 'd']);
});

test('routes: DELETE /api/jobs is behind the login, unknown ids and an empty list are fine', async t => {
  const { startPanel } = require('./panel-harness');
  const p = await startPanel();
  t.after(p.stop);
  assert.equal((await p.json('DELETE', '/api/jobs/x')).status, 401);
  const cookie = await p.login();
  assert.equal((await p.json('DELETE', '/api/jobs/x', undefined, { cookie })).status, 200);
  assert.equal((await p.json('DELETE', '/api/jobs', undefined, { cookie })).status, 200);
});
