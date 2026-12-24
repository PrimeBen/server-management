// Fixes from the 2.9.1 review: MX Bikes archives that lost files, the rotation after a track update, a Minecraft mod update on a full disk.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const tmp = require('./tmp');

process.env.MXB_DATA = tmp('mxbp-f292-');
const files = require('../server/files');
const mc = require('../server/games/minecraft');

const w = (p, d = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
const tree = list => { const d = tmp('mxbp-f292z-'); for (const f of list) w(path.join(d, f), f); return d; };
const installed = d => fs.readdirSync(d, { recursive: true }).filter(f => fs.statSync(path.join(d, f)).isFile()).map(f => f.replace(/\\/g, '/')).sort();
const place = (mods, list, kind = 'track', name = 'Zip') => files.placeTree(tree(list), kind, 'motocross', mods, name).map(p => path.relative(mods, p).replace(/\\/g, '/')).sort();

test('track ZIPs with a bare category folder land in that category and leave each other alone', () => {
  const mods = tmp('mxbp-f292m-');
  place(mods, ['motocross/One/a.trh']);
  place(mods, ['motocross/Two/b.trh', 'motocross/readme.txt']);
  place(mods, ['supercross/server/Three.pkz']);
  assert.deepEqual(installed(mods), ['tracks/motocross/One/a.trh', 'tracks/motocross/Three.pkz', 'tracks/motocross/Two/b.trh']);
});

test('an unpacked mod next to tyres or a .pkz is installed, not dropped', () => {
  const mods = tmp('mxbp-f292m-');
  assert.deepEqual(place(mods, ['MyBike/model.edf', 'tyres/T1/t.tyre', 'Docs/how.txt', 'info.ini'], 'bike'), ['bikes/MyBike', 'tyres/T1']);
  assert.deepEqual(place(mods, ['A.pkz', 'TrackB/terrain.hmp']), ['tracks/motocross/A.pkz', 'tracks/motocross/TrackB']);
  assert.deepEqual(place(mods, ['Wrap/C.pkz', 'Wrap/readme.txt']), ['tracks/motocross/C.pkz']);
});

test('archives with leftovers: nothing bogus is installed, and nothing is dropped silently', () => {
  const fresh = () => tmp('mxbp-f292m-');
  assert.deepEqual(place(fresh(), ['A.pkz', 'Template/x.psd']), ['tracks/motocross/A.pkz']);
  assert.deepEqual(place(fresh(), ['mods/bikes/B/model.edf', 'mods/rider/x.cfg'], 'bike'), ['bikes/B']);
  assert.deepEqual(place(fresh(), ['Foo/Foo.pkz', 'Foo/extra.ini']), ['tracks/motocross/Foo.pkz']);
  assert.deepEqual(place(fresh(), ['motocross/One/a.trh', 'motocross/info.ini']), ['tracks/motocross/One']);
  assert.throws(() => place(fresh(), ['Wrap/tyres/T1/t.tyre', 'Wrap/MyBike/model.edf'], 'bike'), /nicht einsortieren/);
});

test('minecraft: a mod update that cannot be written leaves the working jar and its rollback alone', async t => {
  const root = path.join(process.env.MXB_DATA, 'games', 'minecraft'), M = path.join(root, 'server', 'mods');
  let base;
  const srv = http.createServer((req, res) => {
    const json = o => res.end(JSON.stringify(o));
    if (req.url.startsWith('/dl/')) return res.end('new');
    if (req.url.startsWith('/project/A/version')) return json([{ id: 'v2', project_id: 'A', version_type: 'release', version_number: '2', date_published: '2', dependencies: [],
      files: [{ url: `${base}/dl/v2`, filename: 'a-2.jar', primary: true, hashes: { sha512: crypto.createHash('sha512').update('new').digest('hex') } }] }]);
    return json({ title: 'A' });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const real = fs.writeFileSync, api = mc.api.modrinth;
  t.after(() => { fs.writeFileSync = real; mc.api.modrinth = api; srv.close(); });
  mc.api.modrinth = base;
  w(path.join(root, 'state.json'), JSON.stringify({ mcVersion: '26.1', loaderVersion: '1.0.0' }));
  w(path.join(M, 'a-1.jar'), 'old');
  w(path.join(root, 'server', 'mods-alt', 'a-0.jar'), 'older');
  const json = JSON.stringify({ A: { file: 'a-1.jar', title: 'A', version: '1', versionId: 'v1', prev: { file: 'a-0.jar', version: '0' } } });
  w(path.join(root, 'mods.json'), json);
  fs.writeFileSync = (f, ...a) => { if (String(f).endsWith('a-2.jar.tmp')) throw new Error('ENOSPC'); return real(f, ...a); };
  await assert.rejects(mc.content.install('A'), /ENOSPC/);
  assert.deepEqual(installed(M), ['a-1.jar']);
  assert.deepEqual(installed(path.join(root, 'server', 'mods-alt')), ['a-0.jar']);
  fs.writeFileSync = real;
  await mc.content.install('A');
  assert.deepEqual(installed(M), ['a-2.jar']);
  assert.deepEqual(installed(path.join(root, 'server', 'mods-alt')), ['a-1.jar']);
});

test('a track update puts each new track in the place of its old one in the rotation', async () => {
  const store = require('../server/store'), ini = require('../server/ini');
  const game = path.join(process.env.MXB_DATA, 'game'), tracks = path.join(game, 'mods', 'tracks', 'motocross');
  w(path.join(game, 'mxbikes.exe'), '');
  fs.mkdirSync(tracks, { recursive: true });
  store.save({ gameDir: game });
  ini.writeFile(store.paths.configPath(), ini.defaultConfig());
  let names;
  require('../server/download').download = async () => {
    const out = path.join(tmp('mxbp-f292d-'), 'dl.zip'), src = tree(names);
    execFileSync(files.TAR, ['-a', '-cf', out, '-C', src, ...fs.readdirSync(src)]);
    return out;
  };
  const mxb = require('../server/mxbmods');
  let url;
  mxb.details = async () => ({ links: [{ url, host: 'direct' }] });
  const routes = {}, app = {}, jobs = new Map();
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p, f) => { routes[`${m} ${p}`] = f; };
  require('../server/mxbikes-routes')(app, { wrap: f => f, sendJson() {}, receive() {}, broadcast() {}, jobs, job: (id, p) => jobs.set(id, { ...jobs.get(id), ...p }), startGame() {}, makeReachable() {} });
  const install = async (u, list) => {
    url = u; names = list;
    const { id } = await routes['post /api/mxb-install']({ body: { postUrl: 'https://mxb-mods.com/p/', url: u, kind: 'track', types: ['motocross'] } });
    while (!['fertig', 'fehler'].includes(jobs.get(id).state)) await new Promise(r => setTimeout(r, 20));
    assert.equal(jobs.get(id).state, 'fertig', jobs.get(id).error);
  };
  const rotation = () => ini.getRotation(ini.readFile(store.paths.configPath()));

  await install('u1', ['Alpha_v1.pkz', 'Beta_v1.pkz']);
  await routes['post /api/rotation']({ body: { tracks: ['Alpha_v1', 'Beta_v1'] } });
  await install('u1', ['Alpha_v2.pkz', 'Beta_v2.pkz']);
  assert.deepEqual(rotation(), ['Alpha_v2', 'Beta_v2']);
  await routes['post /api/rotation']({ body: { tracks: ['Alpha_v2'] } });
  await install('u1', ['tyres/soft/a.tyre', 'Gamma.pkz']);
  assert.deepEqual(rotation(), ['Gamma']);
  // two old tracks, one successor: it is listed once
  await install('u1', ['One_v1.pkz', 'Two_v1.pkz']);
  await routes['post /api/rotation']({ body: { tracks: ['One_v1', 'Two_v1'] } });
  await install('u1', ['Both.pkz']);
  assert.deepEqual(rotation(), ['Both']);
});
