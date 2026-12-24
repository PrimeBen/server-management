// Data fixes after 2.9.1: refused archives leave mods/ alone, a track update keeps layout and paint,
// "Alles einrichten" and an emptied join password, Stop during a restart.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const tmp = require('./tmp');

process.env.MXB_DATA = tmp('mxbp-f293-');
const files = require('../server/files');
const ini = require('../server/ini');
const store = require('../server/store');
const game = require('../server/games/mxbikes');

const w = (p, d = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
const tree = list => { const d = tmp('mxbp-f293z-'); for (const f of list) w(path.join(d, f), f); return d; };
const all = d => fs.readdirSync(d, { recursive: true }).map(f => f.replace(/\\/g, '/')).sort();

test('a refused archive moves nothing into mods/', () => {
  for (const [list, kind, why] of [
    [['tyres/T/t.tyre', 'a/X.pkz', 'longer/X.pkz'], 'track', /zweimal/],
    [['Wrap/tyres/T/t.tyre', 'Wrap/MyBike/model.edf'], 'bike', /nicht einsortieren/],
  ]) {
    const mods = tmp('mxbp-f293m-'), src = tree(list), before = all(src);
    assert.throws(() => files.placeTree(src, kind, 'motocross', mods), why);
    assert.deepEqual(all(mods), []);
    assert.deepEqual(all(src), before);
  }
});

test('tracks planned from a category folder are not searched again', () => {
  const mods = tmp('mxbp-f293m-');
  const placed = files.placeTree(tree(['motocross/One/a.trh', 'motocross/One/extra/tyres/T/t.tyre']), 'track', 'motocross', mods);
  assert.deepEqual(placed.map(p => path.basename(p)), ['One']);
  assert.ok(fs.existsSync(path.join(mods, 'tracks', 'motocross', 'One', 'extra', 'tyres', 'T', 't.tyre')));
});

const routes = {}, jobs = new Map(), starts = [];
const app = {};
for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p, f) => { routes[`${m} ${p}`] = f; };
const gameDir = path.join(process.env.MXB_DATA, 'game');
w(path.join(gameDir, 'mxbikes.exe'), '');
store.save({ gameDir });
require('../server/mxbikes-routes')(app, {
  wrap: f => f, sendJson() {}, receive() {}, broadcast() {}, jobs, job: (id, p) => jobs.set(id, { ...jobs.get(id), ...p }),
  startGame: async id => { starts.push(id); }, makeReachable: async () => ({ state: 'skip', note: '' }),
});
const config = () => ini.readFile(store.paths.configPath());

test('a replaced track hands layout and paint to its successor', () => {
  const cfg = ini.parse('[event]\ntrack = A\ntrack_layout = short\ntrack_paint = day\n[events]\ntrack2 = B\ntrack2_layout = long\ntrack2_paint = night\n');
  ini.setRotation(cfg, ['A2', 'B2'], { A2: 'A', B2: 'B' });
  assert.deepEqual(['track_layout', 'track_paint'].map(k => ini.get(cfg, 'event', k)), ['short', 'day']);
  assert.deepEqual(['track2_layout', 'track2_paint'].map(k => ini.get(cfg, 'events', k)), ['long', 'night']);
});

test('a track update through the panel keeps layout and paint', async () => {
  const { execFileSync } = require('child_process');
  let list, url;
  require('../server/download').download = async () => {
    const out = path.join(tmp('mxbp-f293d-'), 'dl.zip'), src = tree(list);
    execFileSync(files.TAR, ['-a', '-cf', out, '-C', src, ...fs.readdirSync(src)]);
    return out;
  };
  require('../server/mxbmods').details = async () => ({ links: [{ url, host: 'direct' }] });
  // the routes module holds the original download function: load a second copy with the stub
  delete require.cache[require.resolve('../server/mxbikes-routes')];
  const r = {}, a = {};
  for (const m of ['get', 'post', 'put', 'delete']) a[m] = (p, f) => { r[`${m} ${p}`] = f; };
  require('../server/mxbikes-routes')(a, { wrap: f => f, sendJson() {}, receive() {}, broadcast() {}, jobs, job: (id, p) => jobs.set(id, { ...jobs.get(id), ...p }), startGame() {}, makeReachable() {} });
  const install = async (u, names) => {
    url = u; list = names;
    const { id } = await r['post /api/mxb-install']({ body: { postUrl: 'https://mxb-mods.com/p/', url: u, kind: 'track', types: ['motocross'] } });
    while (!['fertig', 'fehler'].includes(jobs.get(id).state)) await new Promise(res => setTimeout(res, 20));
    assert.equal(jobs.get(id).state, 'fertig', jobs.get(id).error);
  };
  ini.writeFile(store.paths.configPath(), ini.defaultConfig());
  await install('u1', ['Alpha_v1.pkz']);
  ini.writeFile(store.paths.configPath(), ini.parse('[event]\ntrack = Alpha_v1\ntrack_layout = short\ntrack_paint = day\n'));
  await install('u1', ['Alpha_v2.pkz']);
  assert.deepEqual(['track', 'track_layout', 'track_paint'].map(k => ini.get(config(), 'event', k)), ['Alpha_v2', 'short', 'day']);
});

test('"Alles einrichten": a missing password stays, an empty one is removed', async t => {
  const { checks, configureGame, status } = { checks: game.checks, configureGame: game.configureGame, status: game.proc.status };
  t.after(() => Object.assign(game, { checks, configureGame }) && (game.proc.status = status));
  game.checks = () => ({ wine: true, xvfb: true, bsdtar: true, game: true, winePrefix: true, ips: [] });
  game.configureGame = () => {};
  game.proc.status = () => ({ running: true });
  ini.writeFile(store.paths.configPath(), ini.parse('[connection]\nname = a\npassword = alt\n[event]\ntrack = T\n'));
  const run = async body => {
    await routes['post /api/setup/auto']({ body });
    while (jobs.get('setup').state === 'lädt') await new Promise(r => setTimeout(r, 20));
    assert.equal(jobs.get('setup').state, 'fertig', jobs.get('setup').error);
    return ini.get(config(), 'connection', 'password');
  };
  assert.equal(await run({ name: 'b' }), 'alt');
  assert.equal(await run({ name: 'b', password: '' }), '');
});

test('Stop during the wait of a restart: the server is not started again', async t => {
  const status = game.proc.status;
  t.after(() => { game.proc.status = status; });
  const restart = async press => {
    let polls = 0;
    game.proc.status = () => ({ running: ++polls < 4 });
    const done = routes['post /api/server/restart']({});
    if (press) game.stop();
    return done;
  };
  starts.length = 0;
  assert.deepEqual(await restart(false), { restarted: true });
  await assert.rejects(restart(true), /Stopp gedrückt/);
  assert.equal(starts.length, 1);
});

test('a missing bsdtar behind nice/ionice (exit code 127) is named', async t => {
  const resources = require('../server/resources');
  const low = resources.lowPriority;
  t.after(() => { resources.lowPriority = low; });
  resources.lowPriority = () => [process.execPath, ['-e', 'process.exit(127)']];
  await assert.rejects(files.extract('x.zip', tmp('mxbp-f293x-')), /bsdtar fehlt/);
});

test('minecraft: a world in a subfolder is backed up and restored where it is', async () => {
  const mc = require('../server/games/minecraft');
  const server = path.join(process.env.MXB_DATA, 'games', 'minecraft', 'server');
  const main = path.join(server, 'worlds', 'main', 'level.dat'), nether = path.join(server, 'worlds', 'main_nether', 'level.dat');
  w(main, 'alt'); w(nether, 'hoelle'); w(path.join(server, 'worlds', 'andere', 'level.dat'), 'fremd');
  w(path.join(server, 'server.properties'), 'level-name=worlds/main\n');
  const name = await mc.backups.create('hand');
  w(main, 'neu');
  await mc.backups.restore(name);
  assert.equal(fs.readFileSync(main, 'utf8'), 'alt');
  assert.equal(fs.readFileSync(nether, 'utf8'), 'hoelle');
  assert.equal(fs.readFileSync(path.join(server, 'worlds', 'andere', 'level.dat'), 'utf8'), 'fremd');
  // back under a flat name, and from there under the subfolder again
  w(path.join(server, 'server.properties'), 'level-name=world\n');
  await mc.backups.restore(name);
  assert.equal(fs.readFileSync(path.join(server, 'world', 'level.dat'), 'utf8'), 'alt');
  const flat = await mc.backups.create('hand');
  w(path.join(server, 'server.properties'), 'level-name=worlds/main\n');
  w(main, 'neu');
  await mc.backups.restore(flat);
  assert.equal(fs.readFileSync(main, 'utf8'), 'alt');
  // outside the server folder: still refused
  w(path.join(server, 'server.properties'), 'level-name=../draussen\n');
  await assert.rejects(mc.backups.create('hand'), /nicht in einen Ordner/);
});
