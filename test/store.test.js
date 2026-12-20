// Settings files: a damaged file is kept and the last good copy used, never silently replaced by defaults.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DATA = process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-store-'));
const file = n => path.join(DATA, n);
// panel.json damaged, with a good backup; autostart.json damaged without one
fs.writeFileSync(file('panel.json'), '{"gameDir": "/srv/game", "passw');
fs.writeFileSync(file('panel.json.bak'), JSON.stringify({ gameDir: '/srv/game', passwordHash: 'aa:bb', gamePort: 54300 }));
fs.writeFileSync(file('autostart.json'), '\0\0\0');
const store = require('../server/store');
const supervisor = require('../server/supervisor');

test('store: damaged panel.json -> copy kept, backup used, problem reported', () => {
  assert.equal(store.get().gamePort, 54300);
  assert.equal(store.get().passwordHash, 'aa:bb');
  const kept = fs.readdirSync(DATA).filter(f => f.startsWith('panel.json.kaputt-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(file(kept[0]), 'utf8'), '{"gameDir": "/srv/game", "passw');
  assert.ok(store.problems.some(p => p.file === 'panel.json' && p.restored));
  // autostart.json: no backup, defaults, but the copy is there
  assert.deepEqual(supervisor.get('mxbikes'), { restart: false, boot: false });
  assert.ok(fs.readdirSync(DATA).some(f => f.startsWith('autostart.json.kaputt-')));
  assert.ok(store.problems.some(p => p.file === 'autostart.json' && !p.restored));
});

test('store: save writes a .bak of the intact file first and does not undo set-password from a shell', () => {
  store.save({ gamePort: 54400 });
  store.save({ gamePort: 54500 });
  assert.equal(JSON.parse(fs.readFileSync(file('panel.json.bak'), 'utf8')).gamePort, 54400);
  // another process (npm run set-password) changes the file while the panel runs
  execFileSync(process.execPath, [path.join(__dirname, '..', 'server', 'index.js'), '--set-password', 'geheim123'], { env: { ...process.env, MXB_DATA: DATA } });
  const hash = JSON.parse(fs.readFileSync(file('panel.json'), 'utf8')).passwordHash;
  assert.notEqual(hash, 'aa:bb');
  store.save({ upnp: true }); // e.g. the schedule or UPnP saving afterwards
  assert.equal(JSON.parse(fs.readFileSync(file('panel.json'), 'utf8')).passwordHash, hash);
  assert.equal(store.get().passwordHash, hash);
});

test('store: a failed write leaves memory as it was', () => {
  fs.mkdirSync(file('panel.json.tmp')); // writing the temp file fails
  try {
    assert.throws(() => store.save({ gamePort: 1 }));
    assert.notEqual(store.get().gamePort, 1);
  } finally { fs.rmdirSync(file('panel.json.tmp')); }
});

test('supervisor: only the switches sent change, "false" text is ignored, failed write changes nothing', () => {
  supervisor.set('mxbikes', { restart: true, boot: true });
  assert.deepEqual(supervisor.set('mxbikes', { boot: false }), { restart: true, boot: false });
  assert.deepEqual(supervisor.set('mxbikes', { restart: 'false' }), { restart: true, boot: false });
  fs.mkdirSync(file('autostart.json.tmp'));
  try {
    assert.throws(() => supervisor.set('mxbikes', { restart: false }));
    assert.equal(supervisor.get('mxbikes').restart, true);
  } finally { fs.rmdirSync(file('autostart.json.tmp')); }
});
