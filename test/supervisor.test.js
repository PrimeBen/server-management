const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-sv-'));
const supervisor = require('../server/supervisor');

const fake = () => {
  const s = { events: new EventEmitter(), starts: 0, stopped: false, lines: [] };
  Object.assign(s, { status: () => ({ running: false }), start: () => { s.starts++; }, wasStopped: () => s.stopped, push: l => s.lines.push(l) });
  return s;
};
const wait = ms => new Promise(r => setTimeout(r, ms));

test('supervisor: crash restarts, but not when stopped or switched off during the wait', async () => {
  const a = fake(), b = fake(), c = fake();
  for (const id of ['a', 'b', 'c']) supervisor.set(id, { restart: true });
  supervisor.watch({ a, b, c }, { restartDelay: 30, bootDelay: 0 });
  for (const s of [a, b, c]) s.events.emit('status', { running: false });
  b.stopped = true; // user pressed stop while the restart was pending
  supervisor.set('c', { restart: false });
  await wait(80);
  assert.deepEqual([a.starts, b.starts, c.starts], [1, 0, 0]);
});

test('supervisor: stop pressed after a crash, while the restart waits, keeps the server off', async () => {
  const { createProc } = require('../server/proc');
  const p = createProc('Crash');
  let starts = 0;
  const start = () => { starts++; p.start(process.execPath, ['-e', 'process.exit(1)']); };
  supervisor.set('crashy', { restart: true });
  supervisor.watch({ crashy: { ...p, start } }, { restartDelay: 100, bootDelay: 0 });
  const crashed = new Promise(r => p.events.on('status', s => { if (!s.running) r(); }));
  start();
  await crashed;
  p.stop(); // e.g. the schedule's stop time falls into the wait
  await wait(250);
  assert.equal(starts, 1);
});

test('schedule: the stop time also stops a server that is down waiting for its crash restart', async () => {
  const store = require('../server/store');
  const schedule = require('../server/schedule');
  store.save({ schedule: [{ game: 'g', days: [5], start: '', stop: '23:00' }] });
  let stops = 0;
  clearInterval(schedule.run({ g: { status: () => ({ running: false }), stop: () => { stops++; }, push: () => {} } }));
  schedule.tick(new Date(2026, 11, 4, 23, 0)); // a Friday
  await wait(10);
  assert.equal(stops, 1);
});
