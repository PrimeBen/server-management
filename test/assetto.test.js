const fs = require('fs');
const os = require('os');
const path = require('path');
// store.js fixes the data dir at load time: point it at a temp dir before anything requires it.
process.env.MXB_DATA = require('./tmp')('mxbs-ac-');

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { TAR } = require('../server/files');
const ac = require('../server/games/assetto');
// settingsFields() refreshes the release list in the background: never let that reach GitHub.
ac._test.urls.list = 'http://127.0.0.1:1/releases';

const tmp = () => require('./tmp')('mxbs-');
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const cfgFile = () => path.join(ac._test.dir(), 'cfg', 'server_cfg.ini');

// As CM writes it: CRLF, latin1 umlaut, comments and keys we never touch.
const SERVER_CFG = '[SERVER]\r\nNAME=Bens Rennstall \xe4\r\nCARS=ks_mazda_mx5_cup\r\nCONFIG_TRACK=\r\nTRACK=magione\r\nPASSWORD=\r\nADMIN_PASSWORD=geheim\r\n'
  + 'UDP_PORT=9600\r\nTCP_PORT=9600\r\nHTTP_PORT=8081\r\nMAX_CLIENTS=2\r\nREGISTER_TO_LOBBY=1\r\n; comment stays\r\nSUN_ANGLE=48\r\n\r\n'
  + '[PRACTICE]\r\nNAME=Practice\r\nTIME=10\r\nIS_OPEN=1\r\n\r\n[RACE]\r\nNAME=Race\r\nLAPS=5\r\nTIME=0\r\nWAIT_TIME=60\r\nIS_OPEN=1\r\n';
const ENTRY_LIST = '[CAR_0]\r\nMODEL=ks_mazda_mx5_cup\r\nSKIN=00_official\r\n\r\n[CAR_1]\r\nMODEL=ks_mazda_mx5_cup\r\nSKIN=01\r\n';

function makePack({ entryList = true, name } = {}) {
  const d = tmp();
  const src = path.join(d, 'src');
  const w = (rel, data) => { fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true }); fs.writeFileSync(path.join(src, rel), data); };
  w('cfg/server_cfg.ini', Buffer.from(name ? SERVER_CFG.replace(/NAME=Bens[^\r]*/, `NAME=${name}`) : SERVER_CFG, 'latin1'));
  if (entryList) w('cfg/entry_list.ini', ENTRY_LIST);
  w('content/cars/ks_mazda_mx5_cup/data.acd', 'acd');
  w('content/tracks/magione/data/surfaces.ini', '[SURFACE_0]');
  w('system/data/surfaces.ini', '[SURFACE_0]');
  w('acServer', 'linux binary');
  const file = path.join(d, 'pack.tar.gz');
  execFileSync(TAR, ['-czf', file, '-C', src, '.']);
  return file;
}

test('pack upload: rejects archives without both cfg files or with "Via ID in name"', async () => {
  await assert.rejects(ac.content.upload(makePack({ entryList: false }), 'pack.tar.gz'), /entry_list\.ini.*Linux 64-bit/);
  await assert.rejects(ac.content.upload(makePack({ name: 'Server x:abc' }), 'pack.tar.gz'), /Via ID in name/);
  await assert.rejects(ac.content.upload(makePack(), 'pack.exe'), /\.zip, \.7z/);
  assert.equal(fs.existsSync(cfgFile()), false);
});

test('pack upload: merges cfg and content, drops acServer, lists and removes content', async () => {
  const dir = ac._test.dir();
  fs.mkdirSync(path.join(dir, 'content', 'cars', 'old_car'), { recursive: true });
  const placed = await ac.content.upload(makePack(), 'pack.tar.gz');
  assert.deepEqual(placed, ['Strecke: magione', 'Auto: ks_mazda_mx5_cup']);
  assert.equal(fs.readFileSync(cfgFile(), 'latin1'), SERVER_CFG);
  assert.ok(fs.existsSync(path.join(dir, 'content', 'tracks', 'magione', 'data', 'surfaces.ini')));
  assert.ok(fs.existsSync(path.join(dir, 'system', 'data', 'surfaces.ini')));
  assert.equal(fs.existsSync(path.join(dir, 'acServer')), false);
  assert.deepEqual(ac.content.list().map(c => [c.id, c.detail]).sort(), [
    ['car:ks_mazda_mx5_cup', 'Auto · in der Startliste'], ['car:old_car', 'Auto'], ['track:magione', 'Strecke · aktiv'],
  ].sort());
  ac.content.remove('car:old_car');
  assert.equal(fs.existsSync(path.join(dir, 'content', 'cars', 'old_car')), false);
  assert.throws(() => ac.content.remove('car:../cfg'), /Ungültig/);
  assert.throws(() => ac.content.remove('cfg'), /Ungültig/);
});

test('ports and lobby flag: only the changed lines differ, playit off restores the lobby', () => {
  ac.applyPublicPorts({ game: 41234, http: 41235 });
  ac.usePlayit(true);
  const expected = SERVER_CFG.replace('UDP_PORT=9600', 'UDP_PORT=41234').replace('TCP_PORT=9600', 'TCP_PORT=41234')
    .replace('HTTP_PORT=8081', 'HTTP_PORT=41235').replace('REGISTER_TO_LOBBY=1', 'REGISTER_TO_LOBBY=0');
  assert.equal(fs.readFileSync(cfgFile(), 'latin1'), expected);
  assert.deepEqual(ac.routerPorts(), [{ proto: 'udp', port: 41234 }, { proto: 'tcp', port: 41234 }, { proto: 'tcp', port: 41235 }]);
  ac.usePlayit(false);
  assert.match(fs.readFileSync(cfgFile(), 'latin1'), /REGISTER_TO_LOBBY=1\r\n/);
  assert.equal(fs.readFileSync(cfgFile(), 'latin1'), SERVER_CFG, 'router mode: the own ports are back');
  // lobby was off in the pack: playit off must not switch it on
  fs.writeFileSync(cfgFile(), fs.readFileSync(cfgFile(), 'latin1').replace('REGISTER_TO_LOBBY=1', 'REGISTER_TO_LOBBY=0'), 'latin1');
  ac.usePlayit(true);
  ac.usePlayit(false);
  assert.match(fs.readFileSync(cfgFile(), 'latin1'), /REGISTER_TO_LOBBY=0\r\n/);
  ac.applyPublicPorts({ game: 41234, http: 41235 });
  ac.usePlayit(true);
  assert.throws(() => ac.applyPublicPorts({ game: 70000 }), /Port/);
});

test('a new pack keeps the panel ports and the playit lobby setting', async () => {
  await ac.content.upload(makePack(), 'pack.tgz');
  const text = fs.readFileSync(cfgFile(), 'latin1');
  assert.match(text, /UDP_PORT=41234\r\nTCP_PORT=41234\r\nHTTP_PORT=41235\r\n/);
  assert.match(text, /REGISTER_TO_LOBBY=0\r\n/);
  assert.match(text, /NAME=Bens Rennstall \xe4\r\n/);
  // playit off: the pack's own ports come back, and a later pack doesn't get the old playit ports again
  ac.usePlayit(false);
  assert.match(fs.readFileSync(cfgFile(), 'latin1'), /UDP_PORT=9600\r\nTCP_PORT=9600\r\nHTTP_PORT=8081\r\n/);
  await ac.content.upload(makePack(), 'pack.tgz');
  assert.match(fs.readFileSync(cfgFile(), 'latin1'), /UDP_PORT=9600\r\nTCP_PORT=9600\r\nHTTP_PORT=8081\r\n/);
  // back to playit for the following tests
  ac.applyPublicPorts({ game: 41234, http: 41235 });
  ac.usePlayit(true);
});

test('settings: fields from server_cfg, saving patches keys and never adds a missing session', () => {
  const f = Object.fromEntries(ac.settingsFields().map(x => [x.key, x]));
  assert.equal(f.name.value, 'Bens Rennstall \xe4');
  assert.equal(f.practiceTime.value, '10');
  assert.equal(f.raceLaps.value, '5');
  assert.equal(f.qualifyTime, undefined);
  assert.match(f.maxClients.hint, /2 Autos.*magione.*ks_mazda_mx5_cup/);
  ac.saveSettings({ name: 'Neuer Näme', password: 'pw', maxClients: '2', practiceTime: '15', qualifyTime: '5', raceLaps: '8' });
  const text = fs.readFileSync(cfgFile(), 'latin1');
  assert.match(text, /NAME=Neuer Naeme\r\n/, 'AssettoServer reads ASCII: umlauts transliterated');
  assert.throws(() => ac.saveSettings({ adminPassword: 'gehöim' }), /Admin-Passwort: nur einfache Zeichen/);
  assert.match(text, /PASSWORD=pw\r\n/);
  assert.match(text, /\[PRACTICE\]\r\nNAME=Practice\r\nTIME=15\r\n/);
  assert.match(text, /LAPS=8\r\n/);
  assert.doesNotMatch(text, /QUALIFY/);
  assert.match(text, /; comment stays\r\nSUN_ANGLE=48\r\n/);
  assert.throws(() => ac.saveSettings({ maxClients: '3' }), /Max\. Spieler: 1–2/);
  // A pack value above the slot count must not block saving other fields when posted back unchanged.
  fs.writeFileSync(cfgFile(), fs.readFileSync(cfgFile(), 'latin1').replace('MAX_CLIENTS=2', 'MAX_CLIENTS=18'), 'latin1');
  ac.saveSettings({ maxClients: '18', password: 'pw2' });
  assert.match(fs.readFileSync(cfgFile(), 'latin1'), /MAX_CLIENTS=18\r\n.*/);
  assert.throws(() => ac.saveSettings({ name: '' }), /leer/);
  assert.throws(() => ac.saveSettings({ name: 'a\nb' }), /Zeilenumbr/);
});

test('connect hint and join link', async () => {
  assert.match(ac.connectHint('1.2.3.4:41234'), /1\.2\.3\.4:41235.*acstuff\.club\/s\/q:race\/online\/join\?ip=1\.2\.3\.4&httpPort=41235/);
  assert.doesNotMatch(ac.connectHint('foo.gl.joinmc.link:41234'), /acstuff/);
  assert.match(ac.connectHint(null), /Tunnel/);
  assert.equal(await ac.joinLink('localhost:41234'), 'https://acstuff.club/s/q:race/online/join?ip=127.0.0.1&httpPort=41235');
  assert.deepEqual(ac.tunnels().map(t => [t.key, t.portType, t.portCount, t.extra, t.premium]), [['game', 'both', 2, { http: 1 }, true]]);
});

test('players: parses the AssettoServer entry list, [] on errors', async () => {
  let url;
  const server = http.createServer((req, res) => {
    url = req.url;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ Features: [], Cars: [
      { Model: 'ks_mazda_mx5_cup', Skin: '00', DriverName: 'Ben', IsConnected: true },
      { Model: 'ks_mazda_mx5_cup', Skin: '01', DriverName: null, IsConnected: false },
    ] }));
  });
  const port = await listen(server);
  try {
    assert.deepEqual(await ac._test.fetchPlayers(port), [{ name: 'Ben', car: 'ks_mazda_mx5_cup' }]);
    assert.equal(url, '/JSON|0');
  } finally { server.close(); }
  const bad = http.createServer((req, res) => res.end('<html>'));
  const badPort = await listen(bad);
  try { assert.deepEqual(await ac._test.fetchPlayers(badPort), []); } finally { bad.close(); }
  assert.deepEqual(await ac.players(), [], 'not running');
});

test('playit: WeatherFX is off so the TCP connection never idles, and comes back without playit', () => {
  const file = path.join(ac._test.dir(), 'cfg', 'extra_cfg.yml');
  const before = '# Enable new CSP weather handling\nEnableWeatherFx: true\nRconPort: 9690\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, before);
  const read = () => fs.readFileSync(file, 'utf8');
  const saved = [path.join(ac._test.dir(), '..', 'assetto.json'), cfgFile()].map(p => [p, fs.readFileSync(p)]); // later tests build on both
  try {
    ac.usePlayit(false);
    ac._test.keepTcpBusy();
    assert.equal(read(), before, 'untouched without playit');
    ac.usePlayit(true);
    ac._test.keepTcpBusy();
    ac._test.keepTcpBusy(); // a second start must not forget the old value
    assert.equal(read(), before.replace('Fx: true', 'Fx: false # Panel, vor playit: true'));
    ac.usePlayit(false);
    ac._test.keepTcpBusy();
    assert.equal(read(), before);
    for (const own of ['EnableWeatherFx: false\n', 'RconPort: 9690\n']) { // the user's own false, or no such line (the default differs per version)
      fs.writeFileSync(file, own);
      ac.usePlayit(true); ac._test.keepTcpBusy();
      assert.match(read(), /^EnableWeatherFx: false/m);
      ac.usePlayit(false); ac._test.keepTcpBusy();
      assert.equal(read(), own);
    }
  } finally { for (const [p, data] of saved) fs.writeFileSync(p, data); fs.rmSync(file, { force: true }); }
});

// Fake AssettoServer RCON: framing as in its PacketReader/PacketWriter (rcon = true).
function fakeRcon(password, { reply = true, emptyFirst = false } = {}) {
  const got = [];
  const frame = (id, type, body) => {
    const b = Buffer.from(body + '\0', 'ascii');
    const buf = Buffer.alloc(12 + b.length + 1);
    buf.writeInt32LE(8 + b.length + 1, 0); buf.writeInt32LE(id, 4); buf.writeInt32LE(type, 8); b.copy(buf, 12);
    return buf;
  };
  const server = net.createServer(sock => {
    let buf = Buffer.alloc(0);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const size = buf.readInt32LE(0);
        const id = buf.readInt32LE(4), type = buf.readInt32LE(8);
        const body = buf.subarray(12, 4 + size - 2).toString('ascii');
        buf = buf.subarray(4 + size);
        got.push([type, body]);
        if (type === 3) {
          if (emptyFirst) sock.write(frame(id, 0, '')); // Source RCON: empty RESPONSE_VALUE before the auth reply
          if (body === password) sock.write(frame(id, 2, ''));
          else { sock.write(frame(-1, 2, '')); sock.end(); }
        } else if (type === 2 && reply) sock.write(frame(id, 0, `ok: ${body}\n`));
      }
    });
  });
  return { server, got };
}

test('rcon client: auth, command reply, silent success, wrong password', async () => {
  const { server, got } = fakeRcon('geheim');
  const port = await listen(server);
  try {
    assert.equal(await ac._test.rcon(port, 'geheim', 'kick Ben'), 'ok: kick Ben');
    assert.deepEqual(got, [[3, 'geheim'], [2, 'kick Ben']]);
    await assert.rejects(ac._test.rcon(port, 'falsch', 'x'), /Passwort/);
  } finally { server.close(); }
  const quiet = fakeRcon('geheim', { reply: false });
  const qport = await listen(quiet.server);
  try {
    const t = Date.now();
    assert.equal(await ac._test.rcon(qport, 'geheim', 'restrict', { wait: 200 }), '');
    assert.ok(Date.now() - t < 2000);
  } finally { quiet.server.close(); }
});

test('install: downloads the release tarball, keeps cfg/content, skips when up to date', async () => {
  const d = tmp();
  const src = path.join(d, 'src');
  fs.mkdirSync(path.join(src, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(src, 'AssettoServer'), 'bin');
  fs.writeFileSync(path.join(src, 'plugins', 'p.dll'), 'p');
  execFileSync(TAR, ['-czf', path.join(d, 'a.tar.gz'), '-C', src, 'AssettoServer', 'plugins']);
  const tarball = fs.readFileSync(path.join(d, 'a.tar.gz'));
  assert.ok(zlib.gunzipSync(tarball).length > 0);
  let downloads = 0;
  const server = http.createServer((req, res) => {
    const port = server.address().port;
    if (req.url === '/latest') {
      return res.end(JSON.stringify({ tag_name: 'v9.9.9', assets: [{ name: 'assetto-server-linux-x64.tar.gz', size: tarball.length, browser_download_url: `http://127.0.0.1:${port}/a.tar.gz` }] }));
    }
    downloads++;
    res.setHeader('Content-Length', tarball.length);
    res.end(tarball);
  });
  const port = await listen(server);
  const old = ac._test.urls.release;
  ac._test.urls.release = `http://127.0.0.1:${port}/latest`;
  try {
    const steps = [];
    let last = 0;
    assert.equal(await ac.install(p => { last = p; }, s => steps.push(s)), 'v9.9.9');
    assert.equal(last, 1);
    assert.equal(fs.readFileSync(path.join(ac._test.dir(), 'AssettoServer'), 'utf8'), 'bin');
    assert.ok(fs.existsSync(path.join(ac._test.dir(), 'plugins', 'p.dll')));
    assert.ok(fs.existsSync(cfgFile()), 'pack config kept');
    assert.ok(fs.existsSync(path.join(ac._test.dir(), 'content', 'cars', 'ks_mazda_mx5_cup')));
    assert.deepEqual(ac.checks().installed, true);
    assert.equal(ac.checks().version, 'v9.9.9');
    assert.equal(await ac.install(), 'v9.9.9');
    assert.equal(downloads, 1, 'second install skips the download');
  } finally {
    ac._test.urls.release = old;
    server.close();
  }
  if (process.platform !== 'linux') assert.throws(() => ac.start(), /Linux-Server/);
});

test('install: a hanging release lookup or download ends with a clear message and releases the lock', async () => {
  const socks = new Set();
  let stallJson = true;
  const server = http.createServer((req, res) => {
    const port = server.address().port;
    if (req.url === '/latest' && !stallJson) {
      return res.end(JSON.stringify({ tag_name: 'v9.9.8', assets: [{ name: 'assetto-server-linux-x64.tar.gz', size: 1000, browser_download_url: `http://127.0.0.1:${port}/a.tar.gz` }] }));
    }
    res.writeHead(200, { 'Content-Length': 1000 });
    res.write('xx'); // then nothing
  });
  server.on('connection', s => { socks.add(s); s.on('close', () => socks.delete(s)); });
  const port = await listen(server);
  const old = ac._test.urls.release;
  const { meta, idle } = ac._test.limits;
  ac._test.urls.release = `http://127.0.0.1:${port}/latest`;
  Object.assign(ac._test.limits, { meta: 300, idle: 300 });
  try {
    await assert.rejects(ac.install(), /GitHub antwortet nicht/);
    stallJson = false;
    await assert.rejects(ac.install(), /^Error: Download hängt, bitte noch mal versuchen$/, 'not "Läuft schon": the lock was released');
    await assert.rejects(ac.install(), /Download hängt/);
    assert.ok(!fs.existsSync(path.join(ac._test.dir(), '..', 'assetto-server.tar.gz')), 'partial download removed');
  } finally {
    ac._test.urls.release = old;
    Object.assign(ac._test.limits, { meta, idle });
    for (const s of socks) s.destroy();
    server.close();
  }
});

// Builds a .zip from { relPath: content } with bsdtar.
function makeZip(files) {
  const d = tmp();
  const src = path.join(d, 'src');
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), data);
  }
  const file = path.join(d, 'mod.zip');
  execFileSync(TAR, ['-a', '-cf', file, '-C', src, '.']);
  return file;
}
const content = (...p) => path.join(ac._test.dir(), 'content', ...p);

test('mod upload: car keeps only server files and skin folders, name from sloppy ui_car.json', async () => {
  const c = 'content/cars/bmw_m4_g82/';
  const placed = await ac.content.upload(makeZip({
    [c + 'data.acd']: 'acd',
    [c + 'model.kn5']: 'big',
    [c + 'skins/red/ui_skin.json']: '{"skinname":"Red"}',
    [c + 'skins/red/preview.jpg']: 'jpg',
    [c + 'skins/blue/livery.png']: 'png',
    [c + 'ui/ui_car.json']: '{\n\t"name": "BMW M4\tG82",\n\t"brand": "BMW",\n}',
    [c + 'ui/badge.png']: 'png',
    '__MACOSX/content/cars/bmw_m4_g82/data.acd': 'x',
  }), 'BMW M4.zip');
  assert.deepEqual(placed, ['Auto: bmw_m4_g82']);
  const car = content('cars', 'bmw_m4_g82');
  assert.ok(fs.existsSync(path.join(car, 'data.acd')));
  assert.ok(fs.existsSync(path.join(car, 'skins', 'red', 'ui_skin.json')));
  assert.ok(fs.existsSync(path.join(car, 'skins', 'blue')), 'empty skin folder kept');
  for (const f of ['model.kn5', 'skins/red/preview.jpg', 'skins/blue/livery.png', 'ui/badge.png']) assert.equal(fs.existsSync(path.join(car, f)), false, f);
  assert.equal(ac.content.list().find(x => x.id === 'car:bmw_m4_g82').name, 'BMW M4 G82');
  assert.equal(ac._test.uiName(path.join(car, 'nope.json')), '');
});

test('mod upload: track with two layouts, archive without mods fails', async () => {
  const t = 'degollada/';
  const placed = await ac.content.upload(makeZip({
    [t + 'layout_a/data/surfaces.ini']: '[SURFACE_0]',
    [t + 'layout_b/data/surfaces.ini']: '[SURFACE_0]',
    [t + 'ui/layout_a/ui_track.json']: '{"name": "Degollada Kurz",}',
    [t + 'ui/layout_a/preview.png']: 'png',
    [t + 'models_layout_a.ini']: '[MODEL_0]',
    [t + 'degollada.kn5']: 'big',
  }), 'track.7z');
  assert.deepEqual(placed, ['Strecke: degollada']);
  const tr = content('tracks', 'degollada');
  assert.ok(fs.existsSync(path.join(tr, 'layout_b', 'data', 'surfaces.ini')));
  assert.ok(fs.existsSync(path.join(tr, 'models_layout_a.ini')));
  assert.equal(fs.existsSync(path.join(tr, 'degollada.kn5')), false);
  assert.equal(fs.existsSync(path.join(tr, 'ui', 'layout_a', 'preview.png')), false);
  assert.equal(fs.existsSync(content('tracks', 'layout_a')), false, 'layout is no own track');
  await assert.rejects(ac.content.upload(makeZip({ 'readme.txt': 'hi', 'stuff/a.png': 'x' }), 'x.zip'), /Kein Auto und keine Strecke/);
});

test('lineup: reads track, layouts, cars, skins and slots', () => {
  const l = ac.lineup();
  assert.equal(l.track, 'magione');
  assert.equal(l.slots, 2);
  assert.deepEqual(l.tracks.find(t => t.id === 'degollada').layouts, [{ id: 'layout_a', name: 'Degollada Kurz' }, { id: 'layout_b', name: 'layout_b' }]);
  assert.deepEqual(l.tracks.find(t => t.id === 'magione').layouts, []);
  assert.deepEqual(l.cars.find(c => c.id === 'ks_mazda_mx5_cup'), { id: 'ks_mazda_mx5_cup', name: 'ks_mazda_mx5_cup', skins: [], slots: 2 });
  assert.deepEqual(l.cars.find(c => c.id === 'bmw_m4_g82'), { id: 'bmw_m4_g82', name: 'BMW M4 G82', skins: ['blue', 'red'], slots: 0 });
});

test('setLineup: validation errors', () => {
  const ok = { track: 'degollada', layout: 'layout_a', cars: { bmw_m4_g82: 2 } };
  assert.throws(() => ac.setLineup({ ...ok, track: 'nope' }), /Strecke/);
  assert.throws(() => ac.setLineup({ ...ok, layout: 'nope' }), /Layout/);
  assert.throws(() => ac.setLineup({ ...ok, layout: '' }), /Layout/);
  assert.throws(() => ac.setLineup({ ...ok, cars: { bmw_m4_g82: 0 } }), /Mindestens ein Auto/);
  assert.throws(() => ac.setLineup({ ...ok, cars: { bmw_m4_g82: -1 } }), /Ungültige Anzahl/);
  assert.throws(() => ac.setLineup({ ...ok, cars: { bmw_m4_g82: 65 } }), /64/);
  assert.throws(() => ac.setLineup({ ...ok, cars: { foo: 1 } }), /nicht installiert/);
});

test('setLineup: patches an existing config, keeps other lines, writes entry list', () => {
  const before = fs.readFileSync(cfgFile(), 'latin1');
  const l = ac.setLineup({ track: 'degollada', layout: 'layout_b', cars: { bmw_m4_g82: 3, ks_mazda_mx5_cup: 1 } });
  const text = fs.readFileSync(cfgFile(), 'latin1');
  assert.equal(text, before.replace(/CARS=.*/, 'CARS=bmw_m4_g82;ks_mazda_mx5_cup').replace(/CONFIG_TRACK=.*/, 'CONFIG_TRACK=layout_b')
    .replace(/\nTRACK=.*/, '\nTRACK=degollada').replace(/MAX_CLIENTS=.*/, 'MAX_CLIENTS=4'));
  const entry = fs.readFileSync(path.join(ac._test.dir(), 'cfg', 'entry_list.ini'), 'latin1');
  assert.doesNotMatch(entry, /[^\r]\n/, 'CRLF only');
  assert.deepEqual([...entry.matchAll(/SKIN=(.*)\r/g)].map(m => m[1]), ['blue', 'red', 'blue', '']);
  assert.match(entry, /^\[CAR_0\]\r\nMODEL=bmw_m4_g82\r\nSKIN=blue\r\nSPECTATOR_MODE=0\r\nDRIVERNAME=\r\nTEAM=\r\nGUID=\r\nBALLAST=0\r\nRESTRICTOR=0\r\n/);
  assert.match(entry, /\[CAR_3\]\r\nMODEL=ks_mazda_mx5_cup\r\n/);
  assert.equal(l.slots, 4);
  assert.deepEqual([l.track, l.layout], ['degollada', 'layout_b']);
});

test('setLineup: not more slots than the track has pit boxes', () => {
  const ui = path.join(ac._test.dir(), 'content', 'tracks', 'magione', 'ui');
  const file = path.join(ui, 'ui_track.json');
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  fs.mkdirSync(ui, { recursive: true });
  fs.writeFileSync(file, '{"name": "Magione", "pitboxes": "2",}');
  try {
    assert.throws(() => ac.setLineup({ track: 'magione', cars: { ks_mazda_mx5_cup: 3 } }), /nur 2 Boxen/);
    ac.setLineup({ track: 'magione', cars: { ks_mazda_mx5_cup: 2 } });
  } finally { if (before) fs.writeFileSync(file, before); else fs.rmSync(file); }
});

test('setLineup: creates a default config with the panel ports and playit lobby flag', () => {
  fs.rmSync(path.join(ac._test.dir(), 'cfg'), { recursive: true, force: true });
  assert.deepEqual(ac.settingsFields().map(f => f.key), ['version'], 'version is choosable before any config exists');
  ac.setLineup({ track: 'magione', cars: { ks_mazda_mx5_cup: 2 } });
  const text = fs.readFileSync(cfgFile(), 'latin1');
  assert.doesNotMatch(text, /[^\r]\n/, 'CRLF only');
  for (const l of ['NAME=AC Server', 'CARS=ks_mazda_mx5_cup', 'TRACK=magione', 'CONFIG_TRACK=', 'MAX_CLIENTS=2', 'UDP_PORT=41234', 'TCP_PORT=41234',
    'HTTP_PORT=41235', 'REGISTER_TO_LOBBY=0', 'MAX_CONTACTS_PER_KM=-1', '[QUALIFY]', 'GRAPHICS=3_clear', 'LAP_GAIN=10']) {
    assert.match(text, new RegExp(`(^|\\n)${l.replace(/[[\]]/g, '\\$&')}\\r\\n`), l);
  }
  const f = Object.fromEntries(ac.settingsFields().map(x => [x.key, x]));
  assert.equal(f.name.value, 'AC Server');
  assert.equal(f.raceLaps.value, '5');
  assert.match(f.maxClients.hint, /2 Autos/);
});

test('PC script zip: whole AC content, odd folder names skipped, autoLineup picks first track and car', async () => {
  for (const sub of ['cars', 'tracks']) fs.rmSync(path.join(ac._test.dir(), 'content', sub), { recursive: true, force: true });
  fs.rmSync(path.join(ac._test.dir(), 'cfg'), { recursive: true, force: true });
  assert.throws(() => ac.autoLineup(), /PC-Programm/);
  const d = tmp();
  const w = (rel, data = 'x') => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), data); };
  w('content/cars/ks_bmw_m3/data.acd');
  fs.mkdirSync(path.join(d, 'content/cars/ks_bmw_m3/skins/blue'), { recursive: true });
  w('content/cars/bad car (v2)/data.acd');
  w('content/tracks/ks_nurburgring/gp/data/surfaces.ini');
  w('content/tracks/ks_nurburgring/sprint/data/surfaces.ini');
  const file = path.join(d, 'ac-server-inhalt.zip');
  execFileSync(TAR, ['-a', '-cf', file, '-C', d, 'content/cars', 'content/tracks']);
  const r = await ac.content.upload(file, 'ac-server-inhalt.zip');
  assert.deepStrictEqual(r.sort(), ['Auto: ks_bmw_m3', 'Strecke: ks_nurburgring', 'Übersprungen: bad car (v2)']);
  assert.match(ac.autoLineup(), /Rennen festgelegt/);
  const l = ac.lineup();
  assert.strictEqual(l.track, 'ks_nurburgring');
  assert.strictEqual(l.layout, 'gp');
  assert.strictEqual(l.slots, 10);
  assert.strictEqual(ac.autoLineup(), ''); // already chosen: left alone
});

test('rcon client: an empty type-0 packet before the auth reply is skipped (Source RCON)', async () => {
  const { server, got } = fakeRcon('geheim', { emptyFirst: true });
  const port = await listen(server);
  try {
    assert.equal(await ac._test.rcon(port, 'geheim', 'kick Ben'), 'ok: kick Ben');
    assert.deepEqual(got, [[3, 'geheim'], [2, 'kick Ben']]);
    await assert.rejects(ac._test.rcon(port, 'falsch', 'x'), /Passwort/);
  } finally { server.close(); }
});

test('CSP track prefix: recognised everywhere, kept when saving; active track not deletable; Standard layout', () => {
  // state from the PC script test: ks_nurburgring (layouts gp, sprint) and ks_bmw_m3, lineup chosen
  const text = fs.readFileSync(cfgFile(), 'latin1');
  fs.writeFileSync(cfgFile(), text.replace(/^TRACK=.*$/m, 'TRACK=csp/2144/../ks_nurburgring\r'), 'latin1');
  assert.strictEqual(ac.lineup().track, 'ks_nurburgring');
  assert.strictEqual(ac.autoLineup(), '', 'race counts as chosen');
  assert.strictEqual(ac.content.list().find(x => x.id === 'track:ks_nurburgring').detail, 'Strecke · aktiv');
  assert.throws(() => ac.content.remove('track:ks_nurburgring'), /fährt gerade das Rennen/);
  assert.ok(fs.existsSync(content('tracks', 'ks_nurburgring')));
  ac.setLineup({ track: 'ks_nurburgring', layout: 'sprint', cars: { ks_bmw_m3: 4 } });
  assert.match(fs.readFileSync(cfgFile(), 'latin1'), /^TRACK=csp\/2144\/\.\.\/ks_nurburgring\r$/m);
  assert.strictEqual(ac.lineup().tracks.find(t => t.id === 'ks_nurburgring').hasDefault, false);
  // a track folder that is a layout itself, plus extra layouts: "Standard" is selectable
  for (const d of ['data', 'reverse/data']) fs.mkdirSync(content('tracks', 'std_track', d), { recursive: true });
  fs.writeFileSync(content('tracks', 'std_track', 'data', 'surfaces.ini'), '[SURFACE_0]');
  fs.writeFileSync(content('tracks', 'std_track', 'reverse', 'data', 'surfaces.ini'), '[SURFACE_0]');
  const t = ac.lineup().tracks.find(x => x.id === 'std_track');
  assert.strictEqual(t.hasDefault, true);
  assert.deepStrictEqual(t.layouts.map(l => l.id), ['reverse']);
  ac.setLineup({ track: 'std_track', layout: '', cars: { ks_bmw_m3: 2 } });
  assert.strictEqual(ac.lineup().layout, '');
  ac.setLineup({ track: 'ks_nurburgring', layout: 'gp', cars: { ks_bmw_m3: 10 } });
  ac.content.remove('track:std_track'); // no longer active
  assert.ok(!fs.existsSync(content('tracks', 'std_track')));
});

test('rcon client: a packet with a size below the header fails instead of hanging', async () => {
  const server = net.createServer(sock => sock.on('data', () => { const b = Buffer.alloc(12); b.writeInt32LE(-4, 0); sock.write(b); }));
  const port = await listen(server);
  try { await assert.rejects(ac._test.rcon(port, 'x', 'y'), /ungültiges Paket/); } finally { server.close(); }
});

test('setLineup refuses folder names that would break the ini; autoLineup replaces a deleted track', () => {
  fs.mkdirSync(path.join(ac._test.dir(), 'content', 'tracks', 'a;b', 'data'), { recursive: true });
  fs.writeFileSync(path.join(ac._test.dir(), 'content', 'tracks', 'a;b', 'data', 'surfaces.ini'), '');
  assert.throws(() => ac.setLineup({ track: 'a;b', cars: { ks_bmw_m3: 1 } }), /Ungültiger Name/);
  fs.rmSync(path.join(ac._test.dir(), 'content', 'tracks', 'a;b'), { recursive: true });
  fs.rmSync(path.join(ac._test.dir(), 'content', 'tracks', 'ks_nurburgring'), { recursive: true });
  fs.mkdirSync(path.join(ac._test.dir(), 'content', 'tracks', 'other', 'data'), { recursive: true });
  fs.writeFileSync(path.join(ac._test.dir(), 'content', 'tracks', 'other', 'data', 'surfaces.ini'), '');
  assert.match(ac.autoLineup(), /Rennen festgelegt/);
  assert.strictEqual(ac.lineup().track, 'other');
});

test('extra settings: assists, damage, weather; a pack weather stays selectable', () => {
  const l = ac.lineup();
  if (!l.track) ac.autoLineup();
  ac.saveSettings({ abs: '0', tc: '2', damage: '0', fuel: '150', stability: true, weather: '7_heavy_clouds', ambient: '30' });
  const cfg = fs.readFileSync(cfgFile(), 'latin1');
  for (const line of ['ABS_ALLOWED=0', 'TC_ALLOWED=2', 'DAMAGE_MULTIPLIER=0', 'FUEL_RATE=150', 'STABILITY_ALLOWED=1', 'GRAPHICS=7_heavy_clouds', 'BASE_TEMPERATURE_AMBIENT=30']) {
    assert.ok(cfg.includes(line + '\r\n'), line);
  }
  assert.throws(() => ac.saveSettings({ damage: '101' }), /Schaden/);
  assert.throws(() => ac.saveSettings({ weather: 'sun' }), /Wetter/);
  fs.writeFileSync(cfgFile(), cfg.replace('GRAPHICS=7_heavy_clouds', 'GRAPHICS=sol_01_clear'), 'latin1');
  const w = ac.settingsFields().find(f => f.key === 'weather');
  assert.strictEqual(w.value, 'sol_01_clear');
  assert.strictEqual(w.options[0][0], 'sol_01_clear');
  ac.saveSettings({ weather: 'sol_01_clear' });
});

// Fake GitHub for the version choice: release list, latest, tags and per-tag tarballs (AssettoServer contains the tag).
function fakeGithub(list, latest = 'v0.0.55') {
  const seen = [];
  const tarballs = {};
  const tarball = tag => {
    if (tarballs[tag]) return tarballs[tag];
    const src = tmp();
    fs.writeFileSync(path.join(src, 'AssettoServer'), tag);
    const files = ['AssettoServer'];
    if (tag === 'v0.0.54') { fs.writeFileSync(path.join(src, 'libold.so'), 'x'); files.push('libold.so'); } // gone in newer releases
    const file = path.join(src, 'a.tar.gz');
    execFileSync(TAR, ['-czf', file, '-C', src, ...files]);
    return (tarballs[tag] = fs.readFileSync(file));
  };
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    const port = server.address().port;
    const rel = tag => ({ tag_name: tag, assets: [{ name: 'assetto-server-linux-x64.tar.gz', browser_download_url: `http://127.0.0.1:${port}/dl/${tag}` }] });
    if (req.url === '/releases') return res.end(JSON.stringify(list));
    if (req.url === '/latest') return res.end(JSON.stringify(rel(latest)));
    if (req.url.startsWith('/tags/')) return res.end(JSON.stringify(rel(req.url.slice(6))));
    if (req.url.startsWith('/dl/')) return res.end(tarball(req.url.slice(4)));
    res.statusCode = 404;
    res.end();
  });
  return { server, seen };
}
const linux = [{ name: 'assetto-server-linux-x64.tar.gz' }];
const RELEASES = [
  { tag_name: 'v0.0.56-pre2', prerelease: true, assets: linux },
  { tag_name: 'v0.0.57', draft: true, assets: linux },
  { tag_name: 'v0.0.56', assets: [{ name: 'assetto-server-win-x64.zip' }] },
  { tag_name: 'v0.0.55', assets: linux },
  { tag_name: 'v0.0.55-pre9', prerelease: true, assets: linux },
  { tag_name: 'v0.0.54', assets: linux },
];

test('version list: newest release (also a prerelease) recommended, older stables, linux only, cache and offline fallback', async () => {
  const cache = path.join(ac._test.dir(), '..', 'releases.json');
  const { server } = fakeGithub(RELEASES);
  const port = await listen(server);
  ac._test.urls.list = `http://127.0.0.1:${port}/releases`;
  try {
    await ac._test.refreshReleases();
  } finally {
    ac._test.urls.list = 'http://127.0.0.1:1/releases';
    server.close();
  }
  const opts = ac._test.versionOptions();
  assert.deepEqual(opts, [
    ['latest', 'Immer die neueste (empfohlen, zurzeit v0.0.56-pre2)'],
    ['v0.0.56-pre2', 'v0.0.56-pre2 (neueste, empfohlen)'],
    ['v0.0.55', 'v0.0.55'],
    ['v0.0.54', 'v0.0.54 (stable)'],
  ]);
  // offline with a stale cache: the background refresh fails quietly, the cached list stays
  fs.writeFileSync(cache, JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, 'utf8')), at: 0 }));
  await assert.rejects(ac._test.refreshReleases());
  assert.deepEqual(ac._test.versionOptions(), opts);
  // offline without any cache: the two fixed choices
  fs.rmSync(cache);
  assert.deepEqual(ac._test.versionOptions(), [['latest', 'Immer die neueste (empfohlen)'], ['v0.0.54', 'v0.0.54 (stable)']]);
});

test('version choice: invalid tags rejected, fixed tag, latest = newest from the list, stable fallback offline', async () => {
  for (const v of ['../x', 'v9.9.10', 'v0.0.54/../../x', '']) assert.throws(() => ac.saveSettings({ version: v }), /Unbekannte AssettoServer-Version/, v);
  ac.saveSettings({ version: 'v0.0.54' });
  assert.equal(ac.checks().wanted, 'v0.0.54');
  assert.equal(ac.settingsFields()[0].value, 'v0.0.54');
  assert.match(ac.settingsFields()[0].hint, /Installiert: v9\.9\.9\. Zum Wechseln/);
  const { server, seen } = fakeGithub(RELEASES);
  const port = await listen(server);
  const old = { ...ac._test.urls };
  Object.assign(ac._test.urls, { release: `http://127.0.0.1:${port}/latest`, tag: `http://127.0.0.1:${port}/tags/` });
  const bin = () => fs.readFileSync(path.join(ac._test.dir(), 'AssettoServer'), 'utf8');
  try {
    assert.equal(await ac.install(), 'v0.0.54');
    assert.equal(bin(), 'v0.0.54');
    assert.ok(fs.existsSync(path.join(ac._test.dir(), 'libold.so')));
    assert.deepEqual(seen, ['/tags/v0.0.54', '/dl/v0.0.54']);
    assert.ok(fs.existsSync(cfgFile()), 'config kept when switching versions');
    assert.doesNotMatch(ac.settingsFields()[0].hint, /Zum Wechseln/);
    ac.saveSettings({ version: 'latest' });
    ac._test.urls.list = `http://127.0.0.1:${port}/releases`;
    seen.length = 0;
    assert.equal(await ac.install(), 'v0.0.56-pre2');
    assert.deepEqual(seen, ['/releases', '/tags/v0.0.56-pre2', '/dl/v0.0.56-pre2']);
    assert.equal(bin(), 'v0.0.56-pre2');
    assert.equal(fs.existsSync(path.join(ac._test.dir(), 'libold.so')), false, 'file of the old release removed');
    assert.ok(fs.existsSync(cfgFile()) && fs.existsSync(path.join(ac._test.dir(), 'content')), 'cfg and content stay');
    seen.length = 0;
    assert.equal(await ac.install(), 'v0.0.56-pre2');
    assert.deepEqual(seen, ['/tags/v0.0.56-pre2'], 'cached list, same version: no download');
    // no list and no cache: GitHub's latest stable
    fs.rmSync(path.join(ac._test.dir(), '..', 'releases.json'));
    ac._test.urls.list = 'http://127.0.0.1:1/releases';
    const steps = [];
    seen.length = 0;
    assert.equal(await ac.install(() => {}, s => steps.push(s)), 'v0.0.55');
    assert.deepEqual(seen, ['/latest', '/dl/v0.0.55']);
    assert.ok(steps.some(s => /Versionsliste nicht erreichbar/.test(s)));
    assert.equal(ac.checks().version, 'v0.0.55');
  } finally {
    Object.assign(ac._test.urls, old);
    server.close();
  }
});

test('setLineup: skin folder names that would break entry_list.ini are left out', () => {
  const car = path.join(ac._test.dir(), 'content', 'cars', 'skin_test');
  for (const d of ['skins/blue', 'skins/aa[CAR_9]', 'skins/ab;x']) fs.mkdirSync(path.join(car, d), { recursive: true });
  fs.writeFileSync(path.join(car, 'data.acd'), 'acd');
  try {
    const t = ac.lineup().tracks[0];
    ac.setLineup({ track: t.id, layout: t.layouts[0]?.id || '', cars: { skin_test: 2 } });
    const entry = fs.readFileSync(path.join(ac._test.dir(), 'cfg', 'entry_list.ini'), 'latin1');
    assert.deepEqual([...entry.matchAll(/SKIN=(.*)\r/g)].map(m => m[1]), ['blue', 'blue']);
  } finally { fs.rmSync(car, { recursive: true }); }
});

test('settings: a form rejected for another field does not change the chosen version', () => {
  ac.saveSettings({ version: 'latest' });
  assert.throws(() => ac.saveSettings({ version: 'v0.0.54', name: '' }), /darf nicht leer/);
  assert.equal(ac.checks().wanted, 'latest');
  ac.saveSettings({ version: 'v0.0.54' });
  assert.equal(ac.checks().wanted, 'v0.0.54');
  ac.saveSettings({ version: 'latest' });
});

test('updateHint: newer release, prerelease with newest stable, up to date, empty list', () => {
  const base = path.join(process.env.MXB_DATA, 'games', 'assetto');
  fs.mkdirSync(base, { recursive: true });
  const set = (version, list) => {
    fs.writeFileSync(path.join(base, 'assetto.json'), JSON.stringify({ version }));
    fs.writeFileSync(path.join(base, 'releases.json'), JSON.stringify({ at: Date.now(), list }));
    return ac.updateHint();
  };
  const rel = [{ tag: 'v0.0.56', pre: false }, { tag: 'v0.0.54', pre: false }];
  let h = set('v0.0.54', rel);
  assert.deepEqual([h.have, h.latest, h.newer], ['v0.0.54', 'v0.0.56', true]);
  assert.match(h.note, /Neuere Version verfügbar: v0\.0\.56/);
  h = set('v0.0.54', [{ tag: 'v0.0.57-pre1', pre: true }, ...rel]);
  assert.match(h.note, /Vorabversion.*v0\.0\.57-pre1.*Neueste stabile Version: v0\.0\.56/);
  assert.equal(set('v0.0.56', rel).newer, false);
  assert.equal(set('v0.0.54', []).newer, false);
  fs.rmSync(path.join(base, 'assetto.json')); fs.rmSync(path.join(base, 'releases.json'));
});

test('install: a release file from a foreign host or with a wrong SHA-256 is not installed', async () => {
  const d = tmp();
  const src = path.join(d, 'src');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'AssettoServer'), 'bin');
  execFileSync(TAR, ['-czf', path.join(d, 'a.tar.gz'), '-C', src, 'AssettoServer']);
  const tarball = fs.readFileSync(path.join(d, 'a.tar.gz'));
  const good = require('crypto').createHash('sha256').update(tarball).digest('hex');
  let asset, downloads = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/latest') return res.end(JSON.stringify({ tag_name: 'v9.9.7', assets: [asset(server.address().port)] }));
    downloads++;
    res.end(tarball);
  });
  const port = await listen(server);
  const old = ac._test.urls.release;
  ac._test.urls.release = `http://127.0.0.1:${port}/latest`;
  const mk = extra => p => ({ name: 'assetto-server-linux-x64.tar.gz', browser_download_url: `http://127.0.0.1:${p}/a.tar.gz`, ...extra });
  try {
    asset = p => mk({ browser_download_url: 'http://192.168.1.2/a.tar.gz' })(p);
    await assert.rejects(ac.install(), /gehört nicht zu GitHub/);
    asset = mk({ digest: 'sha256:' + '0'.repeat(64) });
    await assert.rejects(ac.install(), /Prüfsumme/);
    assert.notEqual(ac.checks().version, 'v9.9.7', 'nothing was installed from the bad file');
    asset = mk({ digest: 'sha256:' + good });
    assert.equal(await ac.install(), 'v9.9.7');
    asset = mk({}); // GitHub shows no digest for some releases: installs without
    assert.equal(downloads, 2);
  } finally { ac._test.urls.release = old; server.close(); }
});

test('busyPorts: finds ports something already listens on (TCP and UDP), free ports and duplicates are fine', async () => {
  const net = require('net');
  const dgram = require('dgram');
  const tcp = net.createServer();
  await new Promise(r => tcp.listen(0, r));
  const udp = dgram.createSocket('udp4');
  await new Promise(r => udp.bind(0, r));
  const t = tcp.address().port, u = udp.address().port;
  try {
    assert.deepEqual(await ac._test.busyPorts({ udp: u, tcp: t, http: t }), [{ proto: 'udp', port: u }, { proto: 'tcp', port: t }]); // same TCP port twice: reported once
    tcp.close(); udp.close();
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(await ac._test.busyPorts({ udp: u, tcp: t, http: t }), []);
  } finally { try { tcp.close(); } catch {} try { udp.close(); } catch {} }
});

test('setLineup keeps GUID, ballast and name of slots that stay; remove() refuses a car in the lineup', () => {
  const l0 = ac.lineup();
  const track = l0.track, layout = l0.layout, car = l0.cars[0].id;
  ac.setLineup({ track, layout, cars: { [car]: 2 } });
  const file = path.join(ac._test.dir(), 'cfg', 'entry_list.ini');
  fs.writeFileSync(file, fs.readFileSync(file, 'latin1').replace('GUID=', 'GUID=7656119').replace('BALLAST=0', 'BALLAST=30').replace('DRIVERNAME=', 'DRIVERNAME=Ben'), 'latin1');
  ac.setLineup({ track, layout, cars: { [car]: 3 } });
  const e = fs.readFileSync(file, 'latin1');
  assert.match(e, /\[CAR_0\]\r\nMODEL=\w+\r\nSKIN=\w*\r\nSPECTATOR_MODE=0\r\nDRIVERNAME=Ben\r\nTEAM=\r\nGUID=7656119\r\nBALLAST=30/);
  assert.match(e, /\[CAR_2\]/);
  assert.throws(() => ac.content.remove(`car:${car}`), /Startliste/);
});

test('laps: AssettoServer console line becomes a lap; best time ignores laps with cuts', () => {
  const p = ac._test.parseLap;
  assert.deepEqual({ ...p('[18:59:33 INF] Lap completed by Ben, 0 cuts, laptime 01:23.4567') , at: 0 }, { name: 'Ben', cuts: 0, ms: 83457, at: 0 });
  assert.equal(p('[18:59:33 INF] Lap completed by A B, 2 cuts, laptime 00:01:05.0000000').ms, 65000);
  assert.equal(p('[18:59:33 INF] Lap rejected by Ben, race over'), null);
  assert.equal(p('[18:59:33 INF] CHAT: Ben (0): Lap completed by Ben, 0 cuts, laptime 00:01.0000'), null);
  fs.rmSync(path.join(ac._test.dir(), '..', 'laps.json'), { force: true });
  ac.proc.events.emit('log', '[18:59:33 INF] Lap completed by Ben, 0 cuts, laptime 01:30.0000');
  ac.proc.events.emit('log', '[18:59:33 INF] Lap completed by Ben, 1 cuts, laptime 01:10.0000');
  ac.proc.events.emit('log', '[18:59:33 INF] Lap completed by Anna, 0 cuts, laptime 01:25.5000');
  const l = ac.laps.list();
  assert.deepEqual(l.best.map(r => [r.name, r.ms]), [['Anna', 85500], ['Ben', 90000]]);
  assert.equal(l.last.length, 3);
  ac.laps.clear();
  assert.deepEqual(ac.laps.list(), { best: [], last: [] });
});

test('mod upload: an extra folder around a track is not the track', async () => {
  const placed = await ac.content.upload(makeZip({
    'wrap_v1/huelle/data/surfaces.ini': '[SURFACE_0]',
    'wrap_v1/huelle/ui/ui_track.json': '{"name": "Huelle"}',
  }), 'wrapped.zip');
  assert.deepEqual(placed, ['Strecke: huelle']);
  const two = await ac.content.upload(makeZip({ 'pack/eins/data/surfaces.ini': 'x', 'pack/zwei/data/surfaces.ini': 'x' }), 'two.zip');
  assert.deepEqual(two.sort(), ['Strecke: eins', 'Strecke: zwei']);
});

test('ping: one whois per connected car by its position, only the ping comes out', async () => {
  const srv = http.createServer((req, res) => res.end(JSON.stringify({ Cars: [{ IsConnected: false }, { IsConnected: true, DriverName: 'Ben' }, { IsConnected: true, DriverName: 'Anna' }] })));
  const port = await listen(srv), asked = [];
  try {
    const out = await ac._test.pingsOf(port, async cmd => { asked.push(cmd); if (cmd === 'whois 2') throw new Error('weg'); return 'IP: 1.2.3.4\r\nProfile: x\nPing: 41ms\r\nPosition: 0'; });
    assert.deepEqual(asked, ['whois 1', 'whois 2']);
    assert.deepEqual(out, [{ name: 'Ben', ms: 41 }, { name: 'Anna', ms: null }]);
  } finally { srv.close(); }
});

test('lineup: saving keeps keys set by hand in entry_list.ini', () => {
  const l = ac.lineup(), file = path.join(ac._test.dir(), 'cfg', 'entry_list.ini');
  const car = l.cars[0].id, t = l.tracks.find(x => x.hasDefault || x.layouts.length);
  const set = () => ac.setLineup({ track: t.id, layout: t.hasDefault ? '' : t.layouts[0].id, cars: { [car]: 1 } });
  set();
  fs.writeFileSync(file, fs.readFileSync(file, 'latin1').replace('MODEL=', 'AI=fixed\r\nMODEL='), 'latin1');
  set();
  assert.match(fs.readFileSync(file, 'latin1'), /^AI=fixed\r?$/m);
});

test('backup restore with playit on: the tunnel ports stay, playit off brings the own ones back', async () => {
  const text = () => fs.readFileSync(cfgFile(), 'latin1');
  ac.usePlayit(false);
  fs.writeFileSync(cfgFile(), SERVER_CFG, 'latin1');
  const own = await ac.backups.create('manuell');
  ac.usePlayit(true); ac.applyPublicPorts({ game: 40000, http: 40001 });
  const tunneled = await ac.backups.create('manuell');
  for (const name of [own, tunneled]) {
    await ac.backups.restore(name);
    assert.match(text(), /TCP_PORT=40000/);
    assert.match(text(), /HTTP_PORT=40001/);
    assert.match(text(), /REGISTER_TO_LOBBY=0/);
  }
  ac.usePlayit(false);
  assert.match(text(), /TCP_PORT=9600/);
  assert.match(text(), /REGISTER_TO_LOBBY=1/);
});
