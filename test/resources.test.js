const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbs-res-'));

const test = require('node:test');
const assert = require('node:assert');
const res = require('../server/resources');

test('resources: defaults, validation, taskset wrap only on Linux with a real limit', () => {
  assert.deepStrictEqual(res.get('minecraft'), { cores: 0, ramMb: 0 });
  assert.deepStrictEqual(res.wrap('minecraft', 'java', ['-jar']), ['java', ['-jar']]);
  assert.throws(() => res.set('minecraft', { cores: res.cpus() + 1 }), /CPU-Kerne/);
  assert.throws(() => res.set('minecraft', { ramMb: 100 }), /Arbeitsspeicher/);
  assert.throws(() => res.set('minecraft', { cores: 1.5 }), /CPU-Kerne/);
  res.set('minecraft', { cores: 1, ramMb: 1024 });
  assert.deepStrictEqual(res.get('minecraft'), { cores: 1, ramMb: 1024 });
  const w = res.wrap('minecraft', 'java', ['-jar']);
  if (process.platform === 'linux' && res.cpus() > 1) assert.deepStrictEqual(w, ['taskset', ['-c', '0', 'java', '-jar']]);
  else assert.deepStrictEqual(w, ['java', ['-jar']]);
});

test('resources: limited games get their own cores, wrapping around', () => {
  const all = { mxbikes: { cores: 2 }, minecraft: { cores: 2 }, assetto: { cores: 3 } };
  assert.equal(res.coreList('mxbikes', all, 8), '0,1');
  assert.equal(res.coreList('minecraft', all, 8), '2,3');
  assert.equal(res.coreList('assetto', all, 8), '4,5,6');
  assert.equal(res.coreList('assetto', all, 6), '4,5,0');
  assert.equal(res.coreList('minecraft', { minecraft: { cores: 4 } }, 4), ''); // all cores: no pinning
});
