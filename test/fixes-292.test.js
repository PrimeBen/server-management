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
  // a track that is named like a category stays whole, extras and a second folder for one place are left out
  const mods = fresh();
  place(mods, ['Enduro/terrain.hmp', 'Enduro/textures/x.tga']);
  assert.deepEqual(installed(mods), ['tracks/motocross/Enduro/terrain.hmp', 'tracks/motocross/Enduro/textures/x.tga']);
  const two = fresh();
  place(two, ['tracks/motocross/Foo/real.hmp', 'Foo/extra.ini', 'Source/model.fbx']);
  assert.deepEqual(installed(two), ['tracks/motocross/Foo/real.hmp']);
  assert.deepEqual(place(fresh(), ['Foo.pkz', 'Foo/extra.ini']), ['tracks/motocross/Foo.pkz']);
  assert.deepEqual(place(fresh(), ['Pack/tracks/supercross/X/t.hmp', 'Pack/settings.ini']), ['tracks/supercross/X']);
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
  // the update changes the format, not the name (.pkz <-> folder): it stays
  await install('u1', ['Both/Both.ini']);
  assert.deepEqual(rotation(), ['Both']);
});

const mcRoot = path.join(process.env.MXB_DATA, 'games', 'minecraft'), S = path.join(mcRoot, 'server');
const freshMc = () => { fs.rmSync(mcRoot, { recursive: true, force: true }); w(path.join(mcRoot, 'state.json'), JSON.stringify({ mcVersion: '26.1', loaderVersion: '1.0.0' })); fs.mkdirSync(path.join(S, 'mods'), { recursive: true }); };

test('minecraft: the whitelist switch keeps what was saved while it waited for the server', async t => {
  freshMc();
  w(path.join(S, 'server.properties'), 'motd=alt\nwhite-list=false\n');
  const { status, write } = mc.proc;
  t.after(() => Object.assign(mc.proc, { status, write }));
  mc.proc.status = () => ({ running: true });
  // the game writes its own memory over the file a moment after the command
  mc.proc.write = () => setTimeout(() => fs.writeFileSync(path.join(S, 'server.properties'), 'motd=memory\nwhite-list=true\n'), 400);
  const switched = mc.admin.setWhitelist(true);
  await new Promise(r => setTimeout(r, 100));
  mc.saveSettings({ motd: 'NEU' });
  await switched;
  const text = fs.readFileSync(path.join(S, 'server.properties'), 'utf8');
  assert.match(text, /^motd=NEU$/m);
  assert.match(text, /^white-list=true$/m);
});

test('minecraft: "Dateien" deletes nothing while a backup is written', async () => {
  freshMc();
  w(path.join(S, 'world', 'level.dat'));
  const backup = mc.backups.create('t');
  assert.throws(() => mc.files.remove('world'), /Backup/);
  await backup;
});

test('minecraft: a mod removed or switched off while the check runs stays that way', async t => {
  freshMc();
  const M = path.join(S, 'mods'), sha = d => crypto.createHash('sha512').update(d).digest('hex');
  w(path.join(M, 'a.jar'), 'a'); w(path.join(M, 'b.jar'), 'b');
  let release;
  const gate = new Promise(r => { release = r; });
  const srv = http.createServer(async (req, res) => {
    const json = o => res.end(JSON.stringify(o));
    if (req.url.startsWith('/version_files')) { await gate; return json({ [sha('a')]: { id: 'va', project_id: 'A', dependencies: [] }, [sha('b')]: { id: 'vb', project_id: 'B', dependencies: [] } }); }
    json([]);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const api = mc.api.modrinth;
  t.after(() => { mc.api.modrinth = api; srv.close(); });
  mc.api.modrinth = `http://127.0.0.1:${srv.address().port}`;
  const check = mc.mods.check(true);
  await new Promise(r => setTimeout(r, 100));
  await mc.content.remove('a.jar');
  await mc.mods.setEnabled('b.jar', false);
  release();
  await check;
  const tracked = JSON.parse(fs.readFileSync(path.join(mcRoot, 'mods.json'), 'utf8'));
  assert.equal(tracked.A, undefined);
  assert.equal(tracked.B.disabled, true);
});

test('assetto: restoring a backup keeps playit\'s ports while playit is used, and none of them without it', async () => {
  const ac = require('../server/games/assetto');
  const cfg = path.join(process.env.MXB_DATA, 'games', 'assetto', 'server', 'cfg', 'server_cfg.ini');
  const write = (port, lobby) => w(cfg, `[SERVER]\nNAME=x\nUDP_PORT=${port}\nTCP_PORT=${port}\nHTTP_PORT=8081\nREGISTER_TO_LOBBY=${lobby}\n`);
  const read = k => new RegExp(`^${k}=(.*)$`, 'm').exec(fs.readFileSync(cfg, 'latin1'))[1].trim();
  write(9600, 1);
  const plain = await ac.backups.create('plain');
  ac.applyPublicPorts({ game: 40000 }); ac.usePlayit(true);
  const withPlayit = await ac.backups.create('playit');
  await ac.backups.restore(plain);
  assert.deepEqual([read('UDP_PORT'), read('REGISTER_TO_LOBBY')], ['40000', '0']);
  ac.usePlayit(false);
  assert.deepEqual([read('UDP_PORT'), read('REGISTER_TO_LOBBY')], ['9600', '1']);
  await ac.backups.restore(withPlayit);
  assert.deepEqual([read('UDP_PORT'), read('REGISTER_TO_LOBBY')], ['9600', '1']);
  // a lobby switched off by hand is part of the backup like any other value
  write(9700, 0);
  const own = await ac.backups.create('own');
  write(9600, 1);
  await ac.backups.restore(own);
  assert.deepEqual([read('UDP_PORT'), read('REGISTER_TO_LOBBY')], ['9700', '0']);
});

test('minecraft: a version change loads a switched-off mod again, switched off, and not one that was deleted', async t => {
  freshMc();
  const M = path.join(S, 'mods');
  w(path.join(M, 'a.jar.disabled'));
  // as the old mod check left it: off on the disk, not in mods.json
  w(path.join(mcRoot, 'mods.json'), JSON.stringify({ A: { file: 'a.jar', title: 'A' }, B: { file: 'gone.jar', title: 'B' } }));
  const api = { ...mc.api };
  const srv = http.createServer((req, res) => {
    const json = o => res.end(JSON.stringify(o));
    if (/versions\/game/.test(req.url)) return json([{ version: '26.1', stable: true }, { version: '26.2', stable: true }]);
    if (/versions\/(loader|installer)/.test(req.url)) return json([{ version: '1.0.0', stable: true }]);
    if (req.url.startsWith('/fabric/')) return res.end('jar');
    if (req.url === '/mojang') return json({ versions: [] });
    res.statusCode = 404; res.end(); // Modrinth is away: the mods stay noted for later
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { Object.assign(mc.api, api); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(mc.api, { fabric: `${base}/fabric`, mojang: `${base}/mojang`, modrinth: `${base}/modrinth` });
  w(path.join(mcRoot, 'state.json'), JSON.stringify({ mcVersion: '26.1', loaderVersion: '1.0.0', javaMajor: 21, wantedVersion: '26.2' }));
  await mc.install().catch(e => assert.match(e.message, /Fabric API fehlt/)); // Modrinth is away here
  const state = JSON.parse(fs.readFileSync(path.join(mcRoot, 'state.json'), 'utf8'));
  assert.deepEqual(state.pendingMods.map(m => m[0]).filter(id => id === 'A' || id === 'B'), ['A']);
  assert.ok(state.disabledMods.includes('A'));
});

test('minecraft: a failed daily backup is not due again the same day', async t => {
  freshMc();
  w(path.join(S, 'world', 'level.dat'));
  fs.rmSync(path.join(mcRoot, 'backups'), { recursive: true, force: true });
  w(path.join(mcRoot, 'backups'), 'a file, so no backup can be written');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 24, 12) });
  const timer = mc.startDailyBackups();
  t.after(() => clearInterval(timer));
  await new Promise(r => setTimeout(r, 300));
  const state = JSON.parse(fs.readFileSync(path.join(mcRoot, 'state.json'), 'utf8'));
  assert.equal(mc._internal.dailyDue(state, new Date(), false), false);
});

test('assetto: a car that cannot be copied leaves the old one', async t => {
  const ac = require('../server/games/assetto');
  const car = path.join(process.env.MXB_DATA, 'games', 'assetto', 'server', 'content', 'cars', 'x', 'data.acd');
  w(car, 'old');
  const src = tree(['x/data.acd']), zip = path.join(tmp('mxbp-f292c-'), 'x.zip');
  execFileSync(files.TAR, ['-a', '-cf', zip, '-C', src, 'x']);
  const cp = fs.promises.cp;
  t.after(() => { fs.promises.cp = cp; });
  fs.promises.cp = async () => { throw new Error('ENOSPC'); };
  await assert.rejects(ac.content.upload(zip, 'x.zip'), /ENOSPC/);
  assert.equal(fs.readFileSync(car, 'utf8'), 'old');
});
