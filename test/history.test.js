const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MXB_DATA = require('./tmp')('mxbp-hist-');
const history = require('../server/history');
const MIN = 60e3, DAY = 24 * 60 * MIN;
const pt = (t, cpu = 10, ram = 1000, mask = 1, mx = null) => [t, cpu, ram, mask, mx, null, null, null];

test('history: ring is bounded, old points merge to 5 minutes, >7 days dropped', () => {
  const end = 10 * DAY;
  let pts = [];
  for (let t = 0; t <= end; t += MIN) pts = history.add(pts, pt(t), t);
  assert.ok(pts[0][0] > end - 7 * DAY);
  assert.ok(pts.length <= 1441 + 2016 + 2, `zu viele Punkte: ${pts.length}`);
  const old = pts.filter(r => r[0] < end - DAY);
  assert.ok(old.length > 1000 && old.every((r, i) => !i || r[0] - old[i - 1][0] >= 5 * MIN - 1));
});

test('history: merge averages CPU, ORs running flags, keeps highest player count', () => {
  const m = history.merge([pt(0, 10, 1000, 1, 2), pt(1, 30, 2000, 2, 5), pt(2, 20, 1500, 0, null)]);
  assert.deepEqual(m, [0, 20, 1500, 3, 5, null, null, null]);
});

test('history: range returns shape, filters by time, rejects unknown range; file survives reload', () => {
  const file = path.join(process.env.MXB_DATA, 'history.json');
  let t = 100 * DAY;
  const h = history.create({ file, now: () => t, sample: () => ({ cpu: 12.5, ramMb: 2048, running: 1, players: [3, null, null, null] }) });
  for (let i = 0; i < 400; i++) { h.tick(); t += MIN; }
  h.flush();
  const r = h.range('6h');
  assert.deepEqual(r.games, ['mxbikes', 'minecraft', 'assetto', 'beammp']);
  assert.ok(r.points.length >= 359 && r.points.length <= 361);
  assert.deepEqual(r.points[0].slice(1), [12.5, 2048, 1, 3, null, null, null]);
  assert.throws(() => h.range('1y'), /Zeitraum/);
  const again = history.create({ file, now: () => t, sample: () => ({}) });
  assert.equal(again.range('24h').points.length, 400);
  fs.writeFileSync(file, JSON.stringify({ points: [[t - MIN, 12.5, 2048, 1, 3, null, null]] })); // written before BeamMP existed
  assert.deepEqual(history.create({ file, now: () => t, sample: () => ({}) }).range('6h').points, [[t - MIN, 12.5, 2048, 1, 3, null, null, null]]);
  fs.writeFileSync(file, '{"points": [[1,2],"x"');
  assert.equal(history.create({ file, now: () => t, sample: () => ({}) }).range('7d').points.length, 0);
});

test('history: range result is reused until a sample arrives or the minute changes', () => {
  let t = 100 * MIN;
  const h = history.create({ file: path.join(process.env.MXB_DATA, 'memo.json'), sample: () => ({ cpu: 5, ramMb: 1000, running: 1, players: [null, null, null, null] }), now: () => t });
  h.tick();
  const a = h.range('24h');
  assert.equal(h.range('24h'), a, 'same object');
  assert.notEqual(h.range('6h'), a, 'other range, other result');
  t += 10e3;
  assert.equal(h.range('24h'), a, 'same minute');
  t += MIN;
  h.tick();
  const b = h.range('24h');
  assert.notEqual(b, a, 'new sample');
  assert.equal(b.points.length, 2);
  t += 2 * MIN;
  assert.equal(h.range('24h').points.length, 2, 'new minute: recomputed, still correct');
  t += 25 * 60 * MIN;
  assert.equal(h.range('24h').points.length, 0, 'old points leave the window');
});
