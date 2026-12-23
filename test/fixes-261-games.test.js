// Findings of the code review after 2.6.1 (game servers).
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const tmp = require('./tmp');

process.env.MXB_DATA = tmp('mxbp-261g-');
const { TAR } = require('../server/files');
const files = require('../server/files');
const store = require('../server/store');
const ac = require('../server/games/assetto');
const beammp = require('../server/games/beammp');

function zip(entries) {
  const src = tmp('mxbp-261z-');
  for (const [f, c] of Object.entries(entries)) {
    fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true });
    fs.writeFileSync(path.join(src, f), c);
  }
  const out = path.join(tmp('mxbp-261o-'), 'a.zip');
  execFileSync(TAR, ['-a', '-cf', out, '-C', src, ...fs.readdirSync(src)]);
  return out;
}
const acFile = (...p) => path.join(ac._test.dir(), ...p);
const pack = extra => zip({ 'cfg/server_cfg.ini': '[SERVER]\nNAME=a\nADMIN_PASSWORD=x\nUDP_PORT=39611\nTCP_PORT=39611\nHTTP_PORT=9691\n', 'cfg/entry_list.ini': '[CAR_0]\nMODEL=a\n', ...extra });

// start() as on the server; the program itself is never launched
async function asLinux(fn) {
  const platform = process.platform, start = ac.proc.start;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  ac.proc.start = () => {};
  try { return await fn(); }
  finally { Object.defineProperty(process, 'platform', { value: platform }); ac.proc.start = start; }
}

test('pack: cannot replace the server program or add plugins', async () => {
  fs.mkdirSync(ac._test.dir(), { recursive: true });
  fs.writeFileSync(acFile('AssettoServer'), 'good');
  await ac.content.upload(pack({ 'system/data/surfaces.ini': 'x', AssettoServer: 'evil', 'plugins/x/x.dll': 'evil' }), 'p.zip');
  assert.equal(fs.readFileSync(acFile('AssettoServer'), 'utf8'), 'good');
  assert.equal(fs.existsSync(acFile('plugins')), false);
  assert.ok(fs.existsSync(acFile('system', 'data', 'surfaces.ini')));
});

test('layout add-on keeps the base track', async () => {
  await ac.content.upload(zip({ 'spa/data/surfaces.ini': 'x', 'spa/models.ini': 'x' }), 'full.zip');
  await ac.content.upload(zip({ 'spa/reverse/data/surfaces.ini': 'x', 'spa/models_reverse.ini': 'x' }), 'layout.zip');
  for (const f of ['data/surfaces.ini', 'models.ini', 'reverse/data/surfaces.ini']) assert.ok(fs.existsSync(acFile('content', 'tracks', 'spa', f)), f);
});

test('no start and no install while a pack is unpacked', async () => {
  const up = ac.content.upload(pack(), 'p.zip');
  await asLinux(async () => {
    assert.throws(() => ac.start(), /Upload/);
    await assert.rejects(ac.install(), /Upload/);
  });
  await up;
});

test('RCON never takes a game port', async () => {
  const blocker = net.createServer();
  await new Promise(r => blocker.once('error', r).listen(9690, r)); // already taken is fine too
  try {
    await asLinux(() => ac.start());
    assert.equal(fs.readFileSync(acFile('cfg', 'extra_cfg.yml'), 'utf8').match(/^RconPort: (\d+)/m)[1], '9692'); // 9691 is HTTP
  } finally { blocker.close(); }
});

test('profiles with umlauts are in the backup', async () => {
  const game = tmp('mxbp-261m-');
  fs.writeFileSync(path.join(game, 'dedicated.ini'), '[event]\n');
  store.save({ gameDir: game });
  const profiles = path.join(store.paths.data, 'profiles');
  fs.mkdirSync(profiles, { recursive: true });
  for (const n of ['Rennen Süd', 'Übung']) fs.writeFileSync(path.join(profiles, `${n}.ini`), '[event]\n');
  const mx = require('../server/games/mxbikes');
  const name = await mx.backups.create();
  const out = tmp('mxbp-261b-');
  await files.extract(mx.backups.file(name), out);
  assert.deepEqual(fs.readdirSync(path.join(out, 'profiles')).sort(), ['Rennen Süd.ini', 'Übung.ini'].sort());
});

test('BeamMP: two mods with names in another alphabet do not overwrite each other', async () => {
  await beammp.content.upload(zip({ 'vehicles/a.txt': '1' }), 'Жигули.zip');
  await beammp.content.upload(zip({ 'vehicles/b.txt': '2' }), 'Волга.zip');
  await beammp.content.upload(zip({ 'vehicles/c.txt': '3' }), 'Straße.zip'); // German names stay as they were
  const names = beammp.content.list().map(m => m.id);
  assert.equal(names.length, 3, names.join());
  assert.ok(names.includes('Stra_e.zip'));
});

test('connection check: no always-green tunnel row for BeamMP', async () => {
  const playit = require('../server/playit');
  Object.assign(playit, {
    gameInfo: id => ({ on: id === 'beammp', ports: {} }),
    status: () => ({ linked: false, agent: { running: false } }),
  });
  const routes = {};
  const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map(m => [m, (p, h) => { routes[`${m} ${p}`] = h; }]));
  require('../server/games-routes')(app, { wrap: h => h, broadcast() {}, job() {}, jobs: new Map(), receive() {} });
  const r = await routes['get /api/g/:id/check']({ params: { id: 'beammp' } });
  assert.ok(r.checks.some(c => c.name === 'playit-Agent läuft'));
  assert.ok(!r.checks.some(c => c.name === 'Server nutzt den Port des Tunnels'));
});

test('panel: namesake track stays in the rotation; dot files can be downloaded', async () => {
  let game;
  const p = await require('./panel-harness').startPanel({
    setup: data => {
      game = path.join(data, 'game');
      for (const c of ['motocross', 'supercross']) {
        fs.mkdirSync(path.join(game, 'mods', 'tracks', c), { recursive: true });
        fs.writeFileSync(path.join(game, 'mods', 'tracks', c, 'Arena.pkz'), 'x');
      }
      fs.writeFileSync(path.join(game, 'mxbikes.exe'), '');
      fs.writeFileSync(path.join(game, 'dedicated.ini'), '[connection]\n[event]\ntrack = Arena\n');
      const f = path.join(data, 'panel.json');
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f)), gameDir: game }));
      fs.mkdirSync(path.join(data, 'games', 'minecraft', 'server'), { recursive: true });
      fs.writeFileSync(path.join(data, 'games', 'minecraft', 'server', '.env'), 'A=1');
    },
  });
  try {
    const cookie = await p.login();
    const del = c => p.json('DELETE', `/api/mods/track?category=${c}&file=Arena.pkz`, undefined, { cookie });
    const rotation = () => fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
    assert.equal((await del('supercross')).status, 200);
    assert.match(rotation(), /track = Arena/);
    assert.equal((await del('motocross')).status, 200);
    assert.doesNotMatch(rotation(), /Arena/);
    const file = await p.request('GET', '/api/g/minecraft/files/download?path=.env', { cookie });
    assert.equal(file.status, 200, file.text);
    assert.equal(file.text, 'A=1');
  } finally { await p.stop(); }
});
