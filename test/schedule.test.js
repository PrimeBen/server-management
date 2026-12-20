const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-sched-'));
const store = require('../server/store');
const schedule = require('../server/schedule');
const supervisor = require('../server/supervisor');

const wait = ms => new Promise(r => setTimeout(r, ms));
const fake = (running = false) => {
  const s = { events: new EventEmitter(), log: [], starts: 0, stops: 0, running };
  Object.assign(s, { status: () => ({ running: s.running }), start: () => { s.starts++; s.running = true; }, stop: () => { s.stops++; s.running = false; }, push: l => s.log.push(l), wasStopped: () => false });
  return s;
};
const FRI = (h, m) => new Date(2026, 11, 4, h, m); // 4 Dec 2026 is a Friday

test('schedule: after a panel restart inside a window the game is started and it says so', async () => {
  store.save({ schedule: [{ game: 'g', days: [5], start: '19:00', stop: '23:00' }, { game: 'h', days: [5], start: '10:00', stop: '11:00' }] });
  const g = fake(), h = fake();
  clearInterval(schedule.run({ g, h }, { bootDelay: 1e9 }));
  schedule.reconcile(FRI(20, 15));
  await wait(5);
  assert.equal(g.starts, 1);
  assert.match(g.log[0], /Laut Zeitplan läuft der Server gerade/);
  assert.equal(h.starts, 0);
});

test('schedule: late ticks catch up skipped minutes (at most 15) and only the last action counts', async () => {
  store.save({ schedule: [{ game: 'g', days: [5], start: '19:00', stop: '19:05' }] });
  const g = fake();
  clearInterval(schedule.run({ g }, { bootDelay: 1e9 }));
  schedule.tick(FRI(18, 58));
  schedule.tick(FRI(19, 7)); // start 19:00 and stop 19:05 both missed: stop is the last
  await wait(5);
  assert.equal(g.starts, 0);
  assert.equal(g.stops, 1);
  schedule.tick(FRI(19, 10));
  store.save({ schedule: [{ game: 'g', days: [5], start: '19:20', stop: '' }] });
  schedule.tick(FRI(19, 30)); // 19:20 missed, within 15 min
  await wait(5);
  assert.equal(g.starts, 1);
  store.save({ schedule: [{ game: 'g', days: [5], start: '20:00', stop: '' }] });
  schedule.tick(FRI(20, 30)); // 30 minutes late: too old
  await wait(5);
  assert.equal(g.starts, 1);
});

test('schedule: a broken schedule in the file does not crash the tick; start === stop rows are skipped', () => {
  store.save({ schedule: { not: 'a list' } });
  const g = fake();
  clearInterval(schedule.run({ g }, { bootDelay: 1e9 }));
  assert.doesNotThrow(() => schedule.tick(FRI(21, 0)));
  assert.equal(schedule.due([{ days: [5], start: '20:00', stop: '20:00' }], FRI(20, 0)), null);
});

test('schedule: validate names the row, keeps unknown games, reports a stop that would never act', () => {
  assert.throws(() => schedule.validate([{ game: 'mxbikes', days: [1], start: '19:00', stop: '23:00' }, { game: 'mxbikes', days: [], start: '19:00', stop: '' }]), /^Error: Zeile 2: /);
  assert.throws(() => schedule.validate([{ game: 'mxbikes', days: [1], start: '20:00', stop: '20:00' }]), /Zeile 1: Start und Stopp/);
  assert.deepEqual(schedule.validate([{ game: 'minecraft', days: [1], start: '19:00', stop: '' }]), [{ game: 'minecraft', days: [1], start: '19:00', stop: '' }]);
  assert.equal(schedule.validate([{ game: 'neuesspiel', days: [1], start: '19:00', stop: '' }])[0].game, 'neuesspiel');
  assert.throws(() => schedule.validate([
    { game: 'mxbikes', days: [1], start: '19:00', stop: '23:00' },
    { game: 'mxbikes', days: [3], start: '', stop: '12:00' },
    { game: 'mxbikes', days: [1], start: '', stop: '21:00' },
  ]), /Zeile 3: Stopp Mo 21:00 liegt im Zeitfenster von Zeile 1 \(19:00–23:00\)/);
  // overnight window Sun 22-02 covers Mon 01:00
  assert.throws(() => schedule.validate([
    { game: 'mxbikes', days: [0], start: '22:00', stop: '02:00' },
    { game: 'mxbikes', days: [1], start: '', stop: '01:00' },
  ]), /Zeile 2/);
  // another game's window does not matter
  assert.doesNotThrow(() => schedule.validate([
    { game: 'mxbikes', days: [1], start: '19:00', stop: '23:00' },
    { game: 'minecraft', days: [1], start: '', stop: '21:00' },
  ]));
  assert.deepEqual(schedule.problems([{ game: 'mxbikes', days: [6], start: '20:00', stop: '20:00' }, { game: 'mxbikes', days: [6], start: '20:00', stop: '' }]),
    { 0: 'Start und Stopp brauchen verschiedene Uhrzeiten' });
});

test('supervisor: "start with the machine" defers to the schedule and waits for old processes', async () => {
  store.save({ schedule: [{ game: 'a', days: [5], start: '19:00', stop: '23:00' }] });
  supervisor.set('a', { boot: true });
  supervisor.set('b', { boot: true });
  const a = fake(), b = fake();
  let gone;
  const ready = new Promise(r => { gone = r; });
  supervisor.watch({ a, b }, { bootDelay: 0, scheduled: schedule.scheduled, ready: () => ready });
  await wait(20);
  assert.equal(b.starts, 0, 'waits until the old process is gone');
  gone();
  await wait(20);
  assert.equal(a.starts, 0);
  assert.match(a.log[0], /Zeitplan hat Vorrang/);
  assert.equal(b.starts, 1);
});
