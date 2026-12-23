// Fixes from the 2.6.1 code review, core modules.
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const tmp = require('./tmp');
process.env.MXB_DATA = tmp('mxbp-261c-');
const INDEX = path.join(__dirname, '..', 'server', 'index.js');

const fakeBackups = () => {
  const root = tmp('mxbp-261b-'), cfg = path.join(root, 'a.ini'), dir = path.join(root, 'b');
  fs.writeFileSync(cfg, 'one');
  const { createBackups } = require('../server/backups');
  const b = createBackups({ id: 'g', label: 'G', dir: () => dir, running: () => false, targets: () => ({ 'a.ini': cfg }), resolve: () => cfg });
  return { b, cfg };
};

test('backups: one automatic backup a day, and no "48 h" warning for a fresh edit', async () => {
  const { b, cfg } = fakeBackups(), got = [];
  const { events } = require('../server/backups');
  await b.tick(new Date(2026, 0, 5, 5));
  fs.writeFileSync(cfg, 'two');
  await b.tick(new Date(2026, 0, 5, 12));
  assert.equal(b.list().length, 1);
  const real = Date.now, on = e => got.push(e);
  events.on('backup', on);
  Date.now = () => real() + 72 * 3600e3;
  try { await b.tick(new Date(2026, 0, 6, 5)); } finally { Date.now = real; events.off('backup', on); }
  assert.equal(b.list().length, 2);
  assert.ok(!got.some(e => e.kind === 'warn' && e.key === 'stale'));
});

test('backups: an old failure does not bring the "48 h" warning back after a successful backup', async () => {
  const { b, cfg } = fakeBackups(), got = [];
  const { events } = require('../server/backups');
  await b.tick(new Date(2026, 0, 3, 5));
  const state = path.join(path.dirname(cfg), 'b', 'state.json');
  fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), failDay: 'Sun Jan 04 2026' }));
  fs.writeFileSync(cfg, 'two');
  await b.tick(new Date(2026, 0, 5, 5));
  fs.writeFileSync(cfg, 'three');
  const real = Date.now, on = e => got.push(e);
  events.on('backup', on);
  Date.now = () => real() + 72 * 3600e3;
  try { await b.tick(new Date(2026, 0, 6, 5)); } finally { Date.now = real; events.off('backup', on); }
  assert.ok(!got.some(e => e.kind === 'warn' && e.key === 'stale'));
});

test('backups: a change saved while tar runs is backed up the next day', async () => {
  const { b, cfg } = fakeBackups();
  const p = b.create('manuell');
  fs.writeFileSync(cfg, 'changed during tar');
  await p;
  await b.tick(new Date(2026, 0, 6, 5));
  assert.equal(b.list().length, 2);
});

test('store: an unreadable panel.json is an error, not "damaged"', () => {
  const store = require('../server/store');
  const file = path.join(tmp('mxbp-261s-'), 'x.json');
  fs.writeFileSync(file, '{}');
  const read = fs.readFileSync;
  fs.readFileSync = (f, ...a) => { if (f === file) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return read(f, ...a); };
  try { assert.throws(() => store.readJson(file), /sudo bash install\.sh/); } finally { fs.readFileSync = read; }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['x.json']);
});

test('schedule: spring hour is made up for, autumn hour does not run twice', async () => {
  const store = require('../server/store');
  const schedule = require('../server/schedule');
  const acts = [];
  let on = false;
  const s = { status: () => ({ running: on }), start: () => { on = true; acts.push('start'); }, stop: () => { on = false; acts.push('stop'); }, push: () => {} };
  clearInterval(schedule.run({ mxbikes: s }, { bootDelay: 1e9 }));
  const night = async (from, start, stop) => {
    acts.length = 0; on = false;
    store.save({ schedule: [{ game: 'mxbikes', days: [0], start, stop }] });
    for (let m = 0; m < 240; m++) { schedule.tick(new Date(from + m * 60e3)); await null; await null; }
    return acts.join();
  };
  assert.equal(await night(Date.UTC(2027, 2, 27, 23, 30), '01:00', '02:30'), 'start,stop');
  assert.equal(await night(Date.UTC(2027, 9, 30, 23, 30), '02:15', '02:45'), 'start,stop');
});

test('history: a bucket older than 24 h keeps its true average', () => {
  const { add } = require('../server/history');
  const t0 = 1e12 - (1e12 % 3e5);
  let pts = [];
  for (let i = 0; i < 5; i++) pts = add(pts, [t0 + i * 6e4, i ? 0 : 100, 0, 0, null, null, null, null]);
  for (let i = 0; i < 10; i++) pts = add(pts, [t0 + 864e5 + i * 6e4, 0, 0, 0, null, null, null, null]);
  assert.equal(pts[0][1], 20);
});

test('sensors: two idle NVIDIA GPUs are both shown', async () => {
  const sensors = require('../server/sensors');
  const run = (c, a, o, cb) => cb(null, 'GPU A, 40, 0, 100, 8000\nGPU B, 41, 0, 100, 8000\n');
  sensors.reset();
  const list = await sensors.read({ run, platform: 'linux', fsys: { readdirSync: () => [], readFileSync: () => '' } });
  assert.deepEqual(list.map(g => g.name), ['GPU A', 'GPU B']);
});

test('proc: a spawn that fails without pipes does not leave the game "running"', async () => {
  const cp = require('child_process'), real = cp.spawn, file = require.resolve('../server/proc');
  const child = new (require('events'))();
  cp.spawn = () => child;
  delete require.cache[file];
  let proc;
  try { proc = require(file).createProc('X'); proc.start('x', []); } finally { cp.spawn = real; delete require.cache[file]; }
  child.emit('error', new Error('EMFILE'));
  assert.equal(proc.status().running, false);
});

test('set-password at the prompt: umlauts and backspace', () => {
  const data = tmp('mxbp-261p-'), pre = path.join(data, 'tty.js');
  fs.writeFileSync(pre, `const fs = require('fs'), rs = fs.readSync; const q = [...Buffer.from('Passwörtü\\x7f123\\rPasswört123\\r')];
process.stdin.isTTY = true; process.stdin.setRawMode = () => {};
fs.readSync = (fd, buf, ...a) => (fd !== 0 ? rs(fd, buf, ...a) : q.length ? (buf[0] = q.shift(), 1) : 0);`);
  const env = { ...process.env, MXB_DATA: data };
  delete env.PANEL_PASSWORD;
  const out = execFileSync(process.execPath, ['-r', pre, INDEX, '--set-password'], { env, stdio: 'pipe' }).toString();
  const [salt, hash] = JSON.parse(fs.readFileSync(path.join(data, 'panel.json'), 'utf8')).passwordHash.split(':');
  assert.equal(require('crypto').scryptSync('Passwört123', salt, 32).toString('hex'), hash);
  assert.match(out, /Neustart/);
});

// Linux faked: /proc of pid 424242 says what `args` and `cwd` say.
const secondStart = async (args, cwd) => {
  const data = tmp('mxbp-261l-'), pre = path.join(data, 'linux.js');
  fs.writeFileSync(path.join(data, 'panel.pid'), '424242');
  fs.writeFileSync(pre, `const fs = require('fs'), rf = fs.readFileSync, rl = fs.readlinkSync;
Object.defineProperty(process, 'platform', { value: 'linux' });
const files = ${JSON.stringify({ '/proc/424242/cmdline': args.join('\0') + '\0', '/proc/424242/status': 'Name:\tnode\nTgid:\t424242\n' })};
fs.readFileSync = (f, ...a) => files[f] ?? rf(f, ...a);
fs.readlinkSync = (f, ...a) => (f === '/proc/424242/cwd' ? ${JSON.stringify(cwd)} : rl(f, ...a));`);
  const port = await require('./free-port')();
  const child = spawn(process.execPath, ['-r', pre, INDEX], { env: { ...process.env, MXB_DATA: data, PORT: String(port), MXB_DISCORD_BOT: '0' } });
  return new Promise(resolve => {
    let up = false;
    child.stdout.on('data', d => { if (/läuft auf/.test(d)) { up = true; child.kill('SIGKILL'); } });
    child.on('exit', code => resolve(up ? 'started' : `exit ${code}`));
  });
};

test('second panel on another port does not start, a stale lock does not block', async () => {
  const root = path.join(__dirname, '..');
  assert.equal(await secondStart(['node', 'server/index.js'], root), 'exit 1');
  assert.equal(await secondStart(['node', 'server/index.js'], path.join(root, 'elsewhere')), 'started');
  assert.equal(await secondStart(['java', '-jar', 'server.jar'], root), 'started');
});
