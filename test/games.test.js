// All game modules share one server shape; the shared routes (start, reach, check, schedule, autostart) rely on it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MXB_DATA = require('./tmp')('mxbp-games-');
const store = require('../server/store');
const mx = require('../server/games/mxbikes');
const games = [mx, require('../server/games/minecraft'), require('../server/games/assetto')];

test('games: every module has the server shape the shared routes use', () => {
  for (const g of games) {
    assert.match(g.id, /^[a-z]+$/);
    assert.ok(g.name, g.id);
    for (const f of ['start', 'stop', 'routerPorts', 'tunnels', 'applyPublicPorts', 'usePlayit', 'connectHint']) assert.strictEqual(typeof g[f], 'function', `${g.id}.${f}`);
    for (const f of ['status', 'push', 'wasStopped']) assert.strictEqual(typeof g.proc[f], 'function', `${g.id}.proc.${f}`);
    assert.ok(Array.isArray(g.proc.log) && g.proc.events.on, g.id);
    assert.deepStrictEqual(g.proc.status(), { running: false, since: 0 });
    for (const p of g.routerPorts()) assert.ok(['udp', 'tcp'].includes(p.proto) && Number.isInteger(p.port), g.id);
    assert.ok(g.tunnels().every(t => t.key), g.id);
  }
});

test('mxbikes: router gets UDP+TCP on the game port, playit moves the game to the public port', () => {
  store.save({ gamePort: 54210 });
  assert.deepStrictEqual(mx.routerPorts(), [{ proto: 'udp', port: 54210 }, { proto: 'tcp', port: 54210 }]);
  assert.deepStrictEqual(mx.tunnels().map(t => [t.key, t.portType]), [['game', 'udp']]);
  mx.applyPublicPorts({ game: 41234 });
  assert.strictEqual(store.get().gamePort, 41234);
  assert.strictEqual(mx.routerPorts()[0].port, 41234);
  assert.strictEqual(mx.password(), ''); // no game folder yet: no crash
  // B10: a second playit port does not overwrite the remembered own port; router mode / reset brings it back
  mx.usePlayit(true);
  mx.applyPublicPorts({ game: 41999 });
  assert.strictEqual(store.get().gamePort, 41999);
  mx.usePlayit(false);
  assert.strictEqual(store.get().gamePort, 54210);
  mx.usePlayit(false);
  assert.strictEqual(store.get().gamePort, 54210, 'nothing remembered: stays');
});

test('wiring: the MX Bikes start route gets startGame from the shared routes and reaches the game', async () => {
  const routes = {};
  const app = {};
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p, h) => { routes[`${m} ${p}`] = h; };
  const wrap = fn => async (req, res) => {
    try { res.json((await fn(req, res)) ?? { ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
  };
  const deps = { wrap, broadcast: () => {}, job: () => {}, jobs: new Map(), receive: () => {}, sendJson: () => {} };
  const shared = require('../server/games-routes')(app, deps);
  assert.strictEqual(typeof shared.startGame, 'function');
  require('../server/mxbikes-routes')(app, { ...deps, startGame: shared.startGame });
  let out;
  const res = { status: () => res, json: b => { out = b; } };
  await routes['post /api/server/start']({ body: {} }, res);
  assert.match(out.error, /mxbikes\.exe/); // the game's own check, not "startGame is not a function"
  // the AssettoServer version is chosen before the first install
  require('../server/games/assetto')._test.urls.list = 'http://127.0.0.1:1/releases';
  await routes['get /api/g/:id']({ params: { id: 'assetto' } }, res);
  assert.equal(out.checks.installed, false);
  assert.deepStrictEqual(out.settings.map(x => x.key), ['version']);
  await routes['get /api/g/:id']({ params: { id: 'beammp' } }, res);
  assert.deepStrictEqual(out.settings.map(x => x.key), ['authKey']);
  assert.deepStrictEqual(out.guide.map(s => s.ok), [false, false, false]);
  await routes['get /api/g/:id']({ params: { id: 'minecraft' } }, res);
  assert.deepStrictEqual(out.settings.map(x => x.key), ['mcVersion']);
});

test('mxbikes: start and exit through the shared process code (Windows: node.exe stands in for mxbikes.exe)', { skip: process.platform !== 'win32' && 'needs Wine on Linux' }, async () => {
  const gameDir = path.join(process.env.MXB_DATA, 'game');
  fs.mkdirSync(gameDir, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(gameDir, 'mxbikes.exe')); // "-dedicated" is an unknown node option: exits at once
  store.save({ gameDir, gamePort: 54210 });
  fs.writeFileSync(store.paths.configPath(), '[event]\ntrack = Redwick\n');
  const ended = new Promise(r => mx.proc.events.on('status', s => { if (!s.running) r(); }));
  mx.start();
  assert.equal(mx.proc.status().running, true);
  assert.ok(mx.liveState(), 'live timing client open while running');
  assert.throws(() => mx.start(), /läuft bereits/);
  await ended;
  assert.equal(mx.liveState(), null, 'live timing closed after the exit');
  assert.match(mx.proc.log.at(-1), /^\[Panel\] Server beendet \(Code \d+\)\.$/);
  assert.equal(mx.proc.wasStopped(), false, 'an exit on its own counts as a crash');
  await assert.rejects(mx.command('hallo'), /läuft nicht/);
});

test('mxbikes: prepareWine called twice at once runs one setup (C18)', { skip: process.platform !== 'win32' && 'would run wineboot' }, async () => {
  const a = mx.prepareWine(), b = mx.prepareWine();
  assert.strictEqual(a, b);
  await Promise.allSettled([a]);
  assert.notStrictEqual(mx.prepareWine().catch(() => {}), a, 'a new call after the end starts again');
});

test('MX Bikes connect hint: -directconnect with IP and the playit port, no menu button', () => {
  const mx = require('../server/games/mxbikes');
  const h = mx.connectHint('abc-def.gl.at.ply.gg:12345');
  assert.match(h, /-directconnect IP:12345/);
  assert.match(h, /nslookup abc-def\.gl\.at\.ply\.gg/);
  assert.doesNotMatch(h, /Direkt verbinden/);
  assert.match(mx.connectHint(null), /-directconnect IP:Port/);
});

test('MX Bikes Beitreten.bat: steam URL with IP and playit port, name looked up, password and missing address refused', async () => {
  const gameDir = fs.mkdtempSync(path.join(process.env.MXB_DATA, 'mx-'));
  store.save({ gameDir, configFile: 'dedicated.ini' });
  fs.writeFileSync(path.join(gameDir, 'dedicated.ini'), '[connection]\nname = X\npassword =\n');
  const bat = await mx.joinFile('147.185.221.20:12345');
  assert.match(bat, /^@echo off\r\n/);
  assert.ok(bat.includes('start "" "steam://run/655500//-directconnect%%20147.185.221.20:12345/"'), 'a batch file needs %% for a literal %');
  assert.match(await mx.joinFile('localhost:5000'), /-directconnect%%20(127\.0\.0\.1|\d+\.\d+\.\d+\.\d+):5000/); // a name is turned into its IP
  assert.equal(await mx.joinUrl('147.185.221.20:12345'), 'steam://run/655500//-directconnect%20147.185.221.20:12345/'); // one % for a browser, two in the .bat
  await assert.rejects(() => mx.joinFile(''), /öffentliche Adresse/);
  await assert.rejects(() => mx.joinFile('kein-name.invalid:5000'), /nachschlagen/);
  fs.writeFileSync(path.join(gameDir, 'dedicated.ini'), '[connection]\nname = X\npassword = geheim\n');
  await assert.rejects(() => mx.joinFile('147.185.221.20:12345'), /Beitrittspasswort/);
});
