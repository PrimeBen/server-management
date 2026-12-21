const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbs-laufzeit-'));

const test = require('node:test');
const assert = require('node:assert');
const res = require('../server/resources');
const { parseStat, usage } = require('../server/procstat');
const { _internal: { jvmArgs } } = require('../server/games/minecraft');

test('lowPriority: ionice + nice when present, fallbacks, no-op off Linux', () => {
  const both = () => true;
  assert.deepStrictEqual(res.lowPriority('bsdtar', ['-xf', 'a'], { linux: true, has: both }), ['ionice', ['-c3', 'nice', '-n', '10', 'bsdtar', '-xf', 'a']]);
  assert.deepStrictEqual(res.lowPriority('tar', ['x'], { linux: true, has: n => n === 'nice' }), ['nice', ['-n', '10', 'tar', 'x']]);
  assert.deepStrictEqual(res.lowPriority('tar', ['x'], { linux: true, has: () => false }), ['tar', ['x']]);
  assert.deepStrictEqual(res.lowPriority('tar', ['x'], { linux: false, has: both }), ['tar', ['x']]);
});

test('procstat: parses stat with a tricky name, CPU from two readings, null off Linux', () => {
  const line = '4242 (we ird) name) S 1 4242 4242 0 -1 4194560 100 0 0 0 300 50 0 0 20 0 5 0 1000 99999999 2560 18446744073709551615';
  assert.deepStrictEqual(parseStat(line), { pgrp: 4242, ticks: 350, rss: 2560 * 4096 });
  assert.strictEqual(parseStat('garbage'), null);
  let t = 0, ticks = 1000;
  const o = { read: () => ({ ticks, rss: 3 * 1048576 * 1024 }), now: () => t, cpus: 4, linux: true };
  assert.deepStrictEqual(usage(7, o), { cpu: null, rssMb: 3072 });
  t = 10000; ticks = 1000 + 200; // 2 s of CPU in 10 s on 4 cores = 5 %
  assert.strictEqual(usage(7, o).cpu, 5);
  let reads = 0;
  const c = { read: () => { reads++; return { ticks: 5, rss: 1048576 }; }, now: () => t, cpus: 1, linux: true };
  t = 50000; usage(8, c); t = 50500; usage(8, c);
  assert.strictEqual(reads, 1, 'polls within 2 s reuse the last reading');
  assert.strictEqual(usage(7, { ...o, linux: false }), null);
});

test('jvmArgs: heap fixed with a limit, capped below total RAM, pre-touch only with free RAM, plain without tuning', () => {
  const GB = 1024 ** 3;
  const a = jvmArgs(4096, true, { total: 16 * GB, free: 12 * GB });
  assert.ok(a.includes('-Xms4096M') && a.includes('-Xmx4096M') && a.includes('-XX:+AlwaysPreTouch') && a.includes('-XX:+UseG1GC'));
  assert.ok(a.indexOf('-XX:+UnlockExperimentalVMOptions') < a.indexOf('-XX:G1NewSizePercent=30'));
  const b = jvmArgs(4096, false, { total: 16 * GB, free: 4 * GB });
  assert.ok(b.includes('-Xms1024M') && !b.includes('-XX:+AlwaysPreTouch'));
  assert.ok(jvmArgs(8192, true, { total: 8 * GB, free: 8 * GB }).includes('-Xmx7168M'));
  assert.deepStrictEqual(jvmArgs(2048, true, { total: 16 * GB, free: 8 * GB, tuning: false }).slice(0, 2), ['-Xms1024M', '-Xmx2048M']);
});
