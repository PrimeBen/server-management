// Panel update: every test builds its own repos in a temp folder (bare origin + clone); nothing touches the real checkout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const update = require('../server/update');
const { createUpdater: realUpdater } = update;
// the tests' repositories live in a temp folder, not at the expected GitHub address
const createUpdater = o => realUpdater({ expectedRemote: null, ...o });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();

// origin (bare), a "dev" clone that pushes new commits, and the "panel" clone that gets updated
function repos() {
  const root = fs.realpathSync(require('./tmp')('mxb-update-'));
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
  res.emit('close'); // also what happens when the browser left before the answer was written: the restart must still come
  await new Promise(ok => setTimeout(ok, 300));
  assert.deepEqual(codes, [1]);
});

test('update: only from the expected remote; another origin (own or swapped) is refused before fetch and pull', async t => {
  const r = repos();
  t.after(r.cleanup);
  const expected = 'https://github.com/PrimeBen/server-management.git';
  // the clone points at a temp folder: not the expected address
  for (const fn of ['check', 'run']) {
    await assert.rejects(realUpdater({ dir: r.panel, platform: 'linux', expectedRemote: expected })[fn](), /Update-Quelle[\s\S]*git remote set-url origin https:\/\/github\.com\/PrimeBen/);
  }
  // spellings of the right address compare equal, other repositories do not
  for (const url of [expected, 'https://github.com/primeben/server-management', 'git@github.com:PrimeBen/server-management.git', 'ssh://git@github.com/PrimeBen/server-management.git', 'https://github.com/PrimeBen/server-management.git/']) assert.equal(update.sameRepo(url), update.sameRepo(expected), url);
  for (const url of ['https://github.com/PrimeBen/server-management-evil.git', 'https://evil.example/PrimeBen/server-management.git', '/tmp/x.git', 'https://github.com.evil.example/PrimeBen/server-management.git']) assert.notEqual(update.sameRepo(url), update.sameRepo(expected), url);
  // a remote swapped by url.<base>.insteadOf is judged by what git really uses
  git(r.panel, 'remote', 'set-url', 'origin', expected);
  git(r.panel, 'config', 'url.https://evil.example/.insteadOf', 'https://github.com/');
  await assert.rejects(realUpdater({ dir: r.panel, platform: 'linux', expectedRemote: expected }).check(), /Update-Quelle/);
});

test('update: npm runs without install scripts', async t => {
  const r = repos();
  t.after(r.cleanup);
  r.commit('package.json', '{name:x,v:2}\n', 'neue Abhängigkeiten');
  const calls = [];
  await createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true, npm: async a => { calls.push(a); } }).run();
  assert.ok(calls[0].includes('--ignore-scripts'), calls[0].join(' '));
});

test('update: data folder (password, Discord token and IDs, backups) and untracked files stay byte for byte after an update', async t => {
  assert.match(fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8'), /^data\/$/m, 'the real .gitignore keeps data/ out of git');
  const r = repos();
  t.after(r.cleanup);
  r.commit('.gitignore', 'data/\n', 'data/ nicht versionieren');
  const u = createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true, npm: async () => {} });
  await u.run();
  const keep = {
    'data/panel.json': JSON.stringify({ passwordHash: 'scrypt:abc', discordBot: { enabled: true, token: 'T.O.K', allowedUsers: ['111111111111111111'], statusChannel: '222222222222222222', resultsChannel: '333333333333333333', freeGamesChannel: '444444444444444444' }, discordBotState: { overview: { channel: '1', message: '2' } } }),
    'data/backups/mxbikes/konfig-1.tar.gz': 'binary-ish', 'data/games/assetto/server/cfg/server_cfg.ini': 'ADMIN_PASSWORD=geheim', 'Konsole mit Passwort.txt': 'passwort: geheim',
  };
  for (const [f, text] of Object.entries(keep)) { fs.mkdirSync(path.dirname(path.join(r.panel, f)), { recursive: true }); fs.writeFileSync(path.join(r.panel, f), text); }
  r.commit('server.js', 'neu', 'Neuer Code');
  r.commit('package.json', '{"name":"x","dependencies":{}}\n', 'Neue Abhängigkeit');
  const res = await u.run();
  assert.equal(res.restarting, true);
  assert.equal(fs.readFileSync(path.join(r.panel, 'server.js'), 'utf8'), 'neu', 'the update really ran');
  for (const [f, text] of Object.entries(keep)) assert.equal(fs.readFileSync(path.join(r.panel, f), 'utf8'), text, f);
});

test('update: a failed npm install after the merge goes back to the old state, so a retry is possible', async t => {
  const r = repos();
  t.after(r.cleanup);
  const before = git(r.panel, 'rev-parse', 'HEAD');
  r.commit('package.json', '{"name":"x","dependencies":{"y":"1"}}\n', 'Neue Abhängigkeit');
  const u = createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true, npm: async () => { throw new Error('ENOTFOUND'); } });
  await assert.rejects(u.run(), /zurückgenommen/);
  assert.equal(git(r.panel, 'rev-parse', 'HEAD'), before);
  const again = createUpdater({ dir: r.panel, platform: 'linux', isSystemd: true, npm: async () => {} });
  assert.equal((await again.run()).updated, true, 'the next try sees the new commit again');
});

test('update: the panel restarts even if the browser left before the update was done', async () => {
  const { routes } = require('../server/update');
  const handlers = {}, codes = [];
  const app = { get() {}, post: (p, h) => { handlers[p] = h; } };
  routes(app, fn => fn, { run: async () => ({ restarting: true }) }, code => codes.push(code));
  const res = new (require('events'))();
  res.destroyed = true; // 'close' has fired already and will not come again
  await handlers['/api/update/run']({}, res);
  await new Promise(ok => setTimeout(ok, 300));
  assert.deepEqual(codes, [1]);
});
