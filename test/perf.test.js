const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mxb = require('../server/mxbmods');
const createSessions = require('../server/sessions');
const createJobs = require('../server/jobs');

test('mxb-mods cache: parsed once, re-read when the file changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbs-'));
  const file = path.join(dir, 'tracks.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 1 }]));
  const a = mxb.cached('track', dir);
  assert.deepEqual(a, [{ id: 1 }]);
  assert.equal(mxb.cached('track', dir), a, 'same object while the file is unchanged');
  fs.writeFileSync(file, JSON.stringify([{ id: 2 }]));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(mxb.cached('track', dir), [{ id: 2 }]);
  assert.deepEqual(mxb.cached('bike', dir), [], 'missing file');
});

test('sessions: sliding expiry and a cap that drops the least recently used', () => {
  let t = 0;
  const s = createSessions({ ttl: 100, max: 3, now: () => t });
  s.add('a'); s.add('b'); s.add('c');
  t = 50; assert.ok(s.has('a')); // a is now the most recent
  s.add('d');
  assert.ok(!s.has('b'), 'b was least recently used');
  assert.ok(s.has('a') && s.has('c') && s.has('d'));
  t = 140; assert.ok(s.has('a'), 'use renews the expiry');
  t = 260; assert.ok(!s.has('a'), 'expired after ttl without use');
  assert.ok(!s.has(undefined));
  s.add('e'); assert.equal(s.size, 1, 'expired tokens are pruned on login');
  s.add('f'); s.keepOnly('f'); assert.deepEqual([s.has('e'), s.has('f')], [false, true]);
});

test('jobs: progress ticks are throttled, state changes always go out, old finished jobs are pruned', async () => {
  const sent = [];
  const { jobs, job } = createJobs((type, j) => sent.push({ ...j }), { every: 30, keep: 2 });
  job('a', { id: 'a', state: 'lädt', progress: 0 });
  for (let i = 1; i <= 100; i++) job('a', { progress: i / 100 });
  assert.equal(sent.length, 1, 'ticks right after a send wait');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].progress, 1, 'the latest progress arrives');
  job('a', { state: 'fertig' });
  assert.equal(sent.at(-1).state, 'fertig');
  job('b', { id: 'b', state: 'fehler' });
  job('c', { id: 'c', state: 'lädt' });
  job('d', { id: 'd', state: 'lädt' });
  assert.deepEqual([...jobs.keys()], ['c', 'd'], 'finished jobs dropped first, running ones kept');
});

test('login lockout: parallel wrong logins are all counted, the 6th is locked, it lifts after 15 minutes', async () => {
  let t = 0;
  const lock = require('../server/lockout')({ now: () => t });
  // as in the login route: count, then the slow async password check
  const login = async () => { const a = lock.attempt('1.2.3.4'); await new Promise(r => setTimeout(r, 5)); return a; };
  const out = await Promise.all(Array.from({ length: 8 }, login));
  assert.deepStrictEqual(out.slice(0, 5).map(a => a.left), [4, 3, 2, 1, 0]);
  assert.ok(out.slice(5).every(a => a.lockedMs > 0));
  assert.ok(lock.attempt('5.6.7.8').left === 4); // other IPs are not affected
  t += 15 * 60e3 + 1;
  assert.strictEqual(lock.attempt('1.2.3.4').left, 4);
  lock.success('1.2.3.4');
  assert.strictEqual(lock.attempt('1.2.3.4').left, 4);
});
