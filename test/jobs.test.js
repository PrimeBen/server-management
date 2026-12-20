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
