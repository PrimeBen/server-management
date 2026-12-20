// Panel update: every test builds its own repos in a temp folder (bare origin + clone); nothing touches the real checkout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createUpdater } = require('../server/update');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();

// origin (bare), a "dev" clone that pushes new commits, and the "panel" clone that gets updated
function repos() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-update-')));
  const origin = path.join(root, 'origin.git');
  git(root, 'init', '--bare', '-b', 'main', origin);
  const clone = name => {
    const d = path.join(root, name);
    git(root, 'clone', '-q', '-c', 'core.autocrlf=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', origin, d);
    return d;
  };
  const dev = clone('dev');
  const commit = (file, text, msg) => {
    fs.writeFileSync(path.join(dev, file), text);
    git(dev, 'add', file);
    git(dev, 'commit', '-q', '-m', msg);
    git(dev, 'push', '-q', 'origin', 'HEAD:main');
  };
  commit('package.json', '{"name":"x"}\n', 'Anfang');
  const panel = clone('panel');
  return { root, origin, dev, panel, commit, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('update: folder that is not a checkout gets the convert commands', async t => {
  const r = repos();
  t.after(r.cleanup);
  const plain = path.join(r.root, 'zip-install');
  fs.mkdirSync(plain);
  await assert.rejects(createUpdater({ dir: plain, platform: 'linux' }).check(), /nicht per git installiert[\s\S]*git init -b main[\s\S]*git branch -u origin\/main\nsudo bash install\.sh/);
  // a ZIP install unpacked inside another repository must not update that repository
  const nested = path.join(r.panel, 'sub');
  fs.mkdirSync(nested);
  await assert.rejects(createUpdater({ dir: nested, platform: 'linux' }).check(), /nicht per git installiert/);
});

test('update: missing git and unreachable origin give clear messages', async t => {
  const r = repos();
  t.after(r.cleanup);
  await assert.rejects(createUpdater({ dir: r.panel, gitBin: 'git-gibt-es-nicht' }).check(), /sudo apt install git/);
  git(r.panel, 'remote', 'set-url', 'origin', 'https://127.0.0.1:1/x.git');
  await assert.rejects(createUpdater({ dir: r.panel }).check(), /GitHub ist nicht erreichbar/);
  // other fetch failures show git's own line instead of blaming the network
  git(r.panel, 'remote', 'set-url', 'origin', path.join(r.root, 'weg.git'));
  await assert.rejects(createUpdater({ dir: r.panel }).check(), /git fetch hat nicht geklappt: .*weg\.git/);
});

test('update: check lists new commits by subject (first line)', async t => {
  const r = repos();
  t.after(r.cleanup);
  const u = createUpdater({ dir: r.panel, platform: 'linux' });
  let c = await u.check();
  assert.equal(c.behind, 0);
  assert.deepEqual(c.subjects, []);
  assert.match(c.commit, /^[0-9a-f]{7,}$/);
  assert.ok(!Number.isNaN(Date.parse(c.date)));
  r.commit('a.txt', 'a', 'Neue Funktion\n\nLange Beschreibung');
  r.commit('b.txt', 'b', 'Fehler behoben');
  c = await u.check();
  assert.equal(c.behind, 2);
  assert.deepEqual(c.subjects, ['Fehler behoben', 'Neue Funktion']);
  assert.equal(c.canRun, true);
  assert.equal((await createUpdater({ dir: r.panel, platform: 'win32' }).check()).canRun, false);
});

test('update: run refuses on Windows and with local changes', async t => {
  const r = repos();
  t.after(r.cleanup);
  r.commit('a.txt', 'a', 'Neu');
  const before = git(r.panel, 'rev-parse', 'HEAD');
  await assert.rejects(createUpdater({ dir: r.panel, platform: 'win32', isSystemd: true }).run(), /Unter Windows/);
  fs.writeFileSync(path.join(r.panel, 'package.json'), '{"name":"geändert"}\n');
  await assert.rejects(createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true }).run(), /lokale Änderungen an: package\.json/);
  assert.equal(git(r.panel, 'rev-parse', 'HEAD'), before); // nothing pulled
});

test('update: run pulls, installs only when package.json changed, asks for a restart', async t => {
  const r = repos();
  t.after(r.cleanup);
  const npmCalls = [];
  const u = createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true, npm: async a => { npmCalls.push(a); } });
  assert.equal((await u.run()).updated, false);

  r.commit('a.txt', 'a', 'Nur Code');
  let res = await u.run();
  assert.equal(res.restarting, true);
  assert.equal(git(r.panel, 'rev-parse', 'HEAD'), git(r.dev, 'rev-parse', 'HEAD'));
  assert.equal(npmCalls.length, 0);

  r.commit('package.json', '{"name":"x","dependencies":{}}\n', 'Abhängigkeit');
  res = await u.run();
  assert.equal(npmCalls.length, 1);
  assert.equal(npmCalls[0][0], 'install');

  // not under systemd: pulls, but the user restarts by hand
  r.commit('b.txt', 'b', 'Mehr');
  res = await createUpdater({ dir: r.panel, platform: 'linux', isSystemd: false, npm: async () => {} }).run();
  assert.equal(res.restarting, false);
  assert.match(res.message, /selbst neu/);
});

test('update: routes restart only after the answer went out, one run at a time', async t => {
  const r = repos();
  t.after(r.cleanup);
  r.commit('a.txt', 'a', 'Neu');
  const { routes } = require('../server/update');
  const handlers = {};
  const app = { get: (p, h) => { handlers['GET ' + p] = h; }, post: (p, h) => { handlers['POST ' + p] = h; } };
  const wrap = fn => fn;
  const codes = [];
  const u = createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true, npm: async () => {} });
  routes(app, wrap, u, code => codes.push(code));
  const res = new (require('events'))();
  const first = handlers['POST /api/update/run']({}, res);
  await assert.rejects(u.check(), /läuft gerade/);
  assert.equal((await first).restarting, true);
  assert.deepEqual(codes, []);
  res.emit('finish');
  await new Promise(ok => setTimeout(ok, 300));
  assert.deepEqual(codes, [1]);
});
