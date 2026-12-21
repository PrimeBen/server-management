// Panel update edge cases: odd folder names, detached HEAD, diverged and ahead checkouts, local lockfile edits.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createUpdater } = require('../server/update');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
function setup(panelName) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-upd-edge-')));
  const origin = path.join(root, 'origin.git');
  git(root, 'init', '--bare', '-b', 'main', origin);
  const dev = path.join(root, 'dev');
  git(root, 'clone', '-q', origin, dev);
  const commit = (file, text, msg) => { fs.writeFileSync(path.join(dev, file), text); git(dev, 'add', file); git(dev, 'commit', '-q', '-m', msg); git(dev, 'push', '-q', 'origin', 'HEAD:main'); };
  commit('package.json', '{}\n', 'Anfang'); commit('package-lock.json', '{}\n', 'Lock');
  const panel = path.join(root, panelName);
  git(root, 'clone', '-q', origin, panel);
  const u = () => createUpdater({ dir: panel, platform: 'linux', isSystemd: true, expectedRemote: null, npm: async () => {} });
  return { root, panel, commit, u, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('update edge: folder name with spaces and parentheses (ZIP download copy)', async t => {
  const r = setup('mxb-panel (1)'); t.after(r.cleanup);
  r.commit('a.txt', 'a', 'Neu');
  assert.equal((await r.u().check()).behind, 1);
  assert.equal((await r.u().run()).updated, true);
});

test('update edge: detached HEAD updates; diverged is refused with a message; ahead only reports up to date', async t => {
  const r = setup('panel'); t.after(r.cleanup);
  git(r.panel, 'checkout', '-q', '--detach');
  r.commit('a.txt', 'a', 'Neu');
  assert.equal((await r.u().run()).updated, true);
  git(r.panel, 'checkout', '-q', 'main'); git(r.panel, 'merge', '-q', '--ff-only', 'origin/main');
  fs.writeFileSync(path.join(r.panel, 'own.txt'), 'x'); git(r.panel, 'add', 'own.txt'); git(r.panel, 'commit', '-q', '-m', 'eigen');
  assert.equal((await r.u().run()).updated, false); // ahead only
  r.commit('b.txt', 'b', 'Noch neuer');
  await assert.rejects(r.u().run(), /git pull hat nicht geklappt/);
});

test('update edge: local change in package-lock.json blocks run and shows in check', async t => {
  const r = setup('panel'); t.after(r.cleanup);
  fs.writeFileSync(path.join(r.panel, 'package-lock.json'), '{"x":1}\n');
  assert.deepEqual((await r.u().check()).dirty, ['package-lock.json']);
  await assert.rejects(r.u().run(), /package-lock\.json/);
});
