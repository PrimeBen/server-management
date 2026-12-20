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
