// Regressions from the full review after 2.6.1: data loss and servers stopped or left off.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.MXB_DATA = require('./tmp')('mxbp-261-');
const { swapGameFolder } = require('../server/files');
const { killOrphan } = require('../server/proc');

test('game upload keeps mods and settings when the saved game folder path is gone', () => {
  const root = require('./tmp')('mxbp-swap-');
  const base = path.join(root, 'game'), fresh = path.join(root, 'fresh');
  for (const d of [path.join(base, 'mods'), fresh]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(base, 'mxbikes.exe'), 'old');
  fs.writeFileSync(path.join(base, 'mods', 'a.pkz'), 'mod');
  fs.writeFileSync(path.join(fresh, 'mxbikes.exe'), 'new');
  const now = swapGameFolder(base, fresh, path.join(root, 'moved-away'), ['mods']);
  assert.strictEqual(fs.readFileSync(path.join(now, 'mods', 'a.pkz'), 'utf8'), 'mod');
});

test('second panel start: a game whose parent panel is alive is not stopped', t => {
  const real = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  t.after(() => Object.defineProperty(process, 'platform', { value: real }));
  const files = { '/pid': '4242', '/proc/4242/cmdline': 'java\0-jar\0fabric.jar', '/proc/4242/stat': '4242 (java) S 100 1', '/proc/100/cmdline': '/usr/bin/node\0server/index.js' };
  const killed = [];
  const io = { read: f => { if (!(f in files)) throw new Error('ENOENT'); return files[f]; }, cwd: () => '/srv/mc', kill: p => killed.push(p), later: () => {} };
  assert.strictEqual(killOrphan('/pid', /java/, '/srv/mc', io), false);
  assert.deepStrictEqual(killed, []);
  files['/proc/4242/stat'] = '4242 (java) S 1 1'; // the old panel is gone
  assert.strictEqual(killOrphan('/pid', /java/, '/srv/mc', io), true);
});

test('set-password leaves a running MX Bikes server alone', () => {
  const data = require('./tmp')('mxbp-setpw-');
  fs.writeFileSync(path.join(data, 'mxbikes.pid'), '4242');
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'server', 'index.js'), '--set-password', 'geheim1234'], { env: { ...process.env, MXB_DATA: data }, stdio: 'pipe' });
  assert.ok(fs.existsSync(path.join(data, 'mxbikes.pid')), 'the game module was loaded and looked for orphans');
});

test('second panel start on the same port ends at once and deletes nothing', async t => {
  const panel = await require('./panel-harness').startPanel();
  t.after(() => panel.stop());
  const upload = path.join(panel.data, 'tmp', 'up-running');
  fs.mkdirSync(upload, { recursive: true });
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')],
    { env: { ...process.env, MXB_DATA: panel.data, PORT: String(panel.port) }, timeout: 20000 });
  assert.strictEqual(r.status, 1);
  assert.ok(fs.existsSync(upload));
  assert.strictEqual((await panel.request('GET', '/')).status, 200);
});

test('set-password run as root gives the settings files back to the data folder owner', () => {
  const data = require('./tmp')('mxbp-root-');
  const log = path.join(data, 'chown.log'), preload = path.join(data, 'root.js');
  fs.writeFileSync(preload, `const fs = require('fs'); process.getuid = () => 0; fs.chownSync = f => fs.appendFileSync(${JSON.stringify(log)}, require('path').basename(f) + ' ');`);
  require('child_process').execFileSync(process.execPath, ['-r', preload, path.join(__dirname, '..', 'server', 'index.js'), '--set-password', 'geheim1234'], { env: { ...process.env, MXB_DATA: data }, stdio: 'pipe' });
  assert.match(fs.readFileSync(log, 'utf8'), /panel\.json /);
});

test('restart for "Jetzt fahren" does nothing while the server is off', async t => {
  const panel = await require('./panel-harness').startPanel();
  t.after(() => panel.stop());
  const r = await panel.json('POST', '/api/server/restart', {}, { cookie: await panel.login() });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json(), { restarted: false });
});
