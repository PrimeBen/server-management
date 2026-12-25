const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const tmp = require('./tmp');

process.env.MXB_DATA = tmp('mxbp-fast-');
const files = require('../server/files');
const mc = require('../server/games/minecraft');
const ac = require('../server/games/assetto');

const w = (p, d = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
const sha = d => crypto.createHash('sha512').update(d).digest('hex');

test('update all: two mods sharing a dependency keep its real old version for "Zurücksetzen"', async t => {
  const root = path.join(process.env.MXB_DATA, 'games', 'minecraft'), M = path.join(root, 'server', 'mods');
  let base;
  const ver = (p, n) => ({ id: `${p}${n}`, project_id: p, version_type: 'release', version_number: String(n), date_published: String(n),
    dependencies: p === 'D' || n === 1 ? [] : [{ project_id: 'D', dependency_type: 'required' }],
    files: [{ url: `${base}/dl/${p}${n}`, filename: `${p}-${n}.jar`, primary: true, hashes: { sha512: sha(`${p}${n}`) } }] });
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const json = o => res.end(JSON.stringify(o));
      const byHash = n => Object.fromEntries(['A', 'B', 'D'].map(p => [sha(`${p}1`), ver(p, n)]).map(([, v]) => [sha(`${v.project_id}1`), v]));
      if (req.url.startsWith('/dl/')) return res.end(req.url.slice(4));
      if (req.url === '/version_files') return json(byHash(1));
      if (req.url === '/version_files/update') return json(byHash(2));
      if (req.url.startsWith('/projects')) return json(['A', 'B', 'D'].map(id => ({ id, title: id })));
      const m = req.url.match(/^\/project\/(\w)\/version/);
      if (m) return json([ver(m[1], 2)]);
      return json({ title: 'x' });
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const api = mc.api.modrinth;
  t.after(() => { mc.api.modrinth = api; srv.close(); });
  mc.api.modrinth = base;
  w(path.join(root, 'state.json'), JSON.stringify({ mcVersion: '26.1', loaderVersion: '1.0.0' }));
  for (const p of ['A', 'B', 'D']) w(path.join(M, `${p}-1.jar`), `${p}1`);
  await mc.mods.check(true);
  assert.equal((await mc.mods.updateAll()).length, 3);
  assert.deepEqual(fs.readdirSync(M).sort(), ['A-2.jar', 'B-2.jar', 'D-2.jar']);
  await mc.mods.rollback('D');
  assert.equal(fs.readFileSync(path.join(M, 'D-1.jar'), 'utf8'), 'D1');
});

test('assetto upload: pictures are not unpacked, a skin that only has pictures stays', async () => {
  const src = tmp('mxbp-fast-z-'), zip = path.join(tmp('mxbp-fast-zz-'), 'car.zip');
  const list = ['mycar/data.acd', 'mycar/body.kn5', 'mycar/skins/red/livery.dds'];
  for (const f of list) w(path.join(src, f), f);
  execFileSync(files.TAR, ['-a', '-cf', zip, '-C', src, ...list]); // named files: no folder entries
  await ac.content.upload(zip, 'car.zip');
  const car = path.join(process.env.MXB_DATA, 'games', 'assetto', 'server', 'content', 'cars', 'mycar');
  assert.ok(fs.existsSync(path.join(car, 'data.acd')));
  assert.ok(fs.statSync(path.join(car, 'skins', 'red')).isDirectory());
  assert.ok(!fs.existsSync(path.join(car, 'body.kn5')) && !fs.existsSync(path.join(car, 'skins', 'red', 'livery.dds')));
});

test('minecraft backup: written with zstd, an older .tar.gz backup is still listed and restored', async () => {
  const root = path.join(process.env.MXB_DATA, 'games', 'minecraft'), sd = path.join(root, 'server');
  w(path.join(sd, 'world', 'level.dat'), 'now');
  const name = await mc.backups.create('manuell');
  assert.match(name, /\.tar\.(zst|gz)$/);
  const old = tmp('mxbp-fast-old-');
  w(path.join(old, 'world', 'level.dat'), 'old');
  execFileSync(files.TAR, ['-czf', path.join(root, 'backups', 'welt-alt.tar.gz'), '-C', old, './world']);
  assert.ok(mc.backups.list().some(b => b.name === 'welt-alt.tar.gz'));
  await mc.backups.restore('welt-alt.tar.gz');
  assert.equal(fs.readFileSync(path.join(sd, 'world', 'level.dat'), 'utf8'), 'old');
  await mc.backups.restore(name);
  assert.equal(fs.readFileSync(path.join(sd, 'world', 'level.dat'), 'utf8'), 'now');
});

test('minecraft backup: a tar that cannot write zstd falls back to .tar.gz', async t => {
  const sd = path.join(process.env.MXB_DATA, 'games', 'minecraft', 'server'), real = files.TAR;
  w(path.join(sd, 'world', 'level.dat'), 'gz');
  let calls = 0;
  Object.defineProperty(files, 'TAR', { configurable: true, get: () => (calls++ ? real : path.join(sd, 'kein-tar')) });
  t.after(() => Object.defineProperty(files, 'TAR', { configurable: true, writable: true, value: real }));
  const name = await mc.backups.create('manuell');
  assert.match(name, /\.tar\.gz$/);
  w(path.join(sd, 'world', 'level.dat'), 'other');
  await mc.backups.restore(name);
  assert.equal(fs.readFileSync(path.join(sd, 'world', 'level.dat'), 'utf8'), 'gz');
});
