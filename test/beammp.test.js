const fs = require('fs');
const path = require('path');
process.env.MXB_DATA = require('./tmp')('mxbs-bm-');

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { TAR } = require('../server/files');
const bm = require('../server/games/beammp');

const KEY = '01234567-89ab-cdef-0123-456789abcdef';
const base = path.join(process.env.MXB_DATA, 'games', 'beammp');
const toml = () => { bm._test.writeConfig(); return fs.readFileSync(path.join(bm._test.dir(), 'ServerConfig.toml'), 'utf8'); };
const field = k => bm.settingsFields().find(f => f.key === k);

test('settings: checked, written to ServerConfig.toml, the AuthKey never comes back', () => {
  assert.throws(() => bm.saveSettings({ authKey: 'kurz' }), /36 Zeichen/);
  assert.throws(() => bm.saveSettings({ name: 'a\nPort = 1' }), /Zeilenumbrüche/);
  assert.throws(() => bm.saveSettings({ maxPlayers: '0' }), /1–100/);
  assert.throws(() => bm.saveSettings({ map: '/levels/gibtsnicht/info.json' }), /Unbekannte Karte/);
  bm.saveSettings({ authKey: KEY, name: 'Bens "Server" ä', maxPlayers: '12', maxCars: '2', guests: 'false', listed: 'true', map: '/levels/italy/info.json' });
  bm.saveSettings({ authKey: '', description: 'x' }); // empty = keep
  const t = toml();
  for (const line of [`AuthKey = "${KEY}"`, 'Name = "Bens \\"Server\\" ä"', 'MaxPlayers = 12', 'AllowGuests = false', 'Private = false', 'Port = 30814', 'Map = "/levels/italy/info.json"']) assert.ok(t.includes(line + '\n'), line);
  assert.match(t, /^LogChat = true$/m);
  assert.match(t, /^Debug = false$/m);
  bm.saveSettings({ logChat: 'false', debug: 'true' });
  assert.match(toml(), /^LogChat = false$/m);
  assert.match(toml(), /^Debug = true$/m);
  assert.ok(!JSON.stringify(bm.settingsFields()).includes(KEY));
  assert.match(field('maxPlayers').hint, /12 Spielern und 2 Autos .* 24–45 Mbit/);
});

test('playit: one TCP+UDP tunnel to the fixed local port, server private', () => {
  assert.deepEqual(bm.tunnels().map(t => [t.portType, t.localPort]), [['both', 30814]]);
  bm.usePlayit(true);
  assert.match(toml(), /^Private = true$/m);
  bm.usePlayit(false);
  assert.match(toml(), /^Private = false$/m);
  assert.match(bm.connectHint('abc.playit.gg:12345'), /IP abc\.playit\.gg und als Port 12345/);
});

test('mods: ZIP stays packed, its map can be chosen, removing the active map falls back', async () => {
  const d = require('./tmp')('mxbs-bmz-');
  fs.mkdirSync(path.join(d, 'src', 'levels', 'my_map'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src', 'levels', 'my_map', 'info.json'), '{}');
  const zip = path.join(d, 'up.zip');
  execFileSync(TAR, ['-a', '-cf', zip, '-C', path.join(d, 'src'), 'levels']);
  await assert.rejects(bm.content.upload(zip, 'karte.rar'), /\.zip/);
  assert.match((await bm.content.upload(zip, '../Meine Karte.zip'))[0], /Karte: my_map/);
  assert.deepEqual(bm.content.list(), [{ id: 'Meine_Karte.zip', name: 'Meine_Karte.zip', detail: 'Karte: my_map · 1 MB' }]);
  assert.match(bm.guide()[0].name, /^Mods: 1 \(1 MB\)$/);
  const lua = () => { bm._test.writeConfig(); return fs.readFileSync(path.join(bm._test.dir(), 'Resources', 'Server', 'PanelHelper', 'main.lua'), 'utf8'); };
  assert.ok(!lua().includes('onPlayerAuth'), 'download brake is off by default');
  bm.saveSettings({ modQueue: 'true' });
  assert.match(lua(), /"onPlayerAuth", "panelAuth"/);
  fs.truncateSync(path.join(bm._test.dir(), 'Resources', 'Client', 'Meine_Karte.zip'), 600e6);
  assert.match(bm.content.list()[0].detail, /600 MB · sehr groß/);
  bm.saveSettings({ map: '/levels/my_map/info.json' });
  assert.throws(() => bm.content.remove('../settings.json'), /gibt es nicht/);
  bm.content.remove('Meine_Karte.zip');
  assert.equal(field('map').value, '/levels/gridmap_v2/info.json');
  assert.deepEqual(bm.content.list(), []);
  assert.ok(!lua().includes('onPlayerAuth'), 'nothing to brake without mods');
  fs.writeFileSync(zip, 'kein zip');
  await assert.rejects(bm.content.upload(zip, 'kaputt.zip'), /keine lesbare ZIP/);
});

test('mods from beamng.com: browse, search, link, install, and clear words when the site refuses', async () => {
  const { _test: { site, cache } } = require('../server/beamng');
  const d = require('./tmp')('mxbs-bmr-');
  fs.mkdirSync(path.join(d, 'levels', 'repo_map'), { recursive: true });
  fs.writeFileSync(path.join(d, 'levels', 'repo_map', 'info.json'), '{}');
  execFileSync(TAR, ['-a', '-cf', path.join(d, 'r.zip'), '-C', d, 'levels']);
  const zip = fs.readFileSync(path.join(d, 'r.zip'));
  const item = (id, name) => `<li class="resourceListItem visible" id="resource-1"><a href="resources/${id}/" class="resourceIcon"><img src="data/resource_icons/1/1.jpg?1" alt="" /></a>
    <h3 class="title"><a href="resources/categories/land.3/?prefix_id=4" class="prefixLink"><span>Beta</span></a><a
    href="resources/${id}/">${name}</a></h3><div class="tagLine"> Ein &quot;Test&quot; </div><dt>Downloads:</dt> <dd>1,234</dd></li>`;
  let mode = '', asked = [];
  const srv = http.createServer((req, res) => {
    asked.push(req.url);
    if (mode === 'crowdsec') return res.end('<script>window.__crowdsecChallengeStatus</script>');
    const page = req.url.match(/^\/resources\/categories\/terrains-levels-maps\.9\/\?order=download_count&page=(\d+)$/)?.[1];
    if (page) return res.end(`<div data-last="9"></div>${item(`karte-${page}.${page}`, `Karte &amp; ${page} <b>x</b>`)}`);
    if (req.url === '/resources/karte-7.7/') return res.end('<h1><span class="prefix">Beta</span> Karte 7 <span>1.0</span></h1><a href="resources/karte-7.7/download?version=70" class="inner">Download <small>3 MB .zip</small></a>');
    if (req.url === '/resources/fremd.8/') return res.end('<h1>Fremd</h1><a href="https://anderswo.example/x.zip">Go to download</a>');
    if (req.url === '/files/repo%20map.zip?sig=1') return res.end(zip); // as the file storage does: no file name in the headers
    if (req.url === '/resources/karte-7.7/download?version=70') {
      if (mode === 'moved') { res.writeHead(303, { Location: '/files/repo%20map.zip?sig=1' }); return res.end(); }
      res.setHeader('Content-Disposition', 'attachment; filename="../repo map.zip"');
      if (mode === 'short') { res.setHeader('Content-Length', zip.length + 10); res.write(zip); return setTimeout(() => res.destroy(), 20); }
      res.setHeader('Content-Length', zip.length);
      return res.end(zip);
    }
    res.statusCode = 404; res.end('');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const old = site.url;
  Object.assign(site, { url: `http://127.0.0.1:${srv.address().port}/`, test: true });
  try {
    const c = bm.content, opts = { category: 'maps', sort: 'downloads' };
    const r = await c.search('', 0, opts);
    assert.deepEqual([r.hits.length, r.total, r.next], [1, 9, 1]);
    assert.deepEqual([r.hits[0].id, r.hits[0].name, r.hits[0].description, r.hits[0].installed], ['karte-1.1', 'Karte & 1 x', 'Ein "Test" · 1.234 Downloads', false]);
    const s = await c.search('karte 7', 0, opts);
    assert.deepEqual([s.hits.length, s.next], [0, 5], 'five pages at a time');
    const s2 = await c.search('KARTE 7', s.next, opts);
    assert.deepEqual([s2.hits.map(h => h.id), s2.next], [['karte-7.7'], 9]);
    asked = []; await c.search('karte 7', 0, opts); assert.equal(asked.length, 0, 'cached');
    const l = await c.search('https://www.beamng.com/resources/karte-7.7/updates');
    assert.deepEqual([l.hits[0].name, l.hits[0].description, l.hits[0].file], ['Karte 7', '3 MB', undefined]);

    mode = 'short';
    await assert.rejects(c.install('karte-7.7'), /abgebrochen/);
    assert.deepEqual(c.list(), []);
    mode = '';
    assert.match((await c.install('karte-7.7'))[0], /Karte: repo_map/);
    assert.deepEqual(c.list().map(m => m.id), ['repo_map.zip']);
    assert.equal((await c.search('karte 7', 5, opts)).hits[0].installed, true);
    c.remove('repo_map.zip');
    assert.equal((await c.search('karte 7', 5, opts)).hits[0].installed, false);
    assert.deepEqual(fs.readdirSync(require('../server/store').paths.tmp).filter(f => f.startsWith('dl-')), []);

    mode = 'moved';
    assert.match((await c.install('karte-7.7'))[0], /Karte: repo_map/);
    c.remove('repo_map.zip');
    mode = '';

    await assert.rejects(c.install('fremd.8'), /nicht direkt auf beamng/);
    await assert.rejects(c.install('../../x'), /kein Link/);
    await assert.rejects(c.install('weg.9'), /nicht \(mehr\)/);
    mode = 'crowdsec'; cache.clear();
    await assert.rejects(c.search('', 0, opts), /lässt das Panel gerade nicht rein/);
  } finally { Object.assign(site, { url: old, test: false }); cache.clear(); srv.close(); srv.closeAllConnections(); }
});

test('players: read from the information packet, a silent port gives none', async () => {
  const srv = net.createServer(s => s.once('data', c => {
    assert.equal(String(c), 'I');
    const body = Buffer.from(JSON.stringify({ players: '2', playerslist: 'Anna;Jörg;' }));
    const len = Buffer.alloc(4); len.writeInt32LE(body.length);
    s.end(Buffer.concat([len, body]));
  }));
  const port = await new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  assert.deepEqual(bm._test.playerList(await bm._test.info(port)), [{ name: 'Anna' }, { name: 'Jörg' }]);
  await new Promise(r => srv.close(r));
  assert.deepEqual(bm._test.playerList(await bm._test.info(port)), []);
});

test('install: oldest Ubuntu build, checksum required and checked', { skip: !['x64', 'arm64'].includes(process.arch) }, async () => {
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
  const bin = Buffer.from('programm');
  let digest = `sha256:${'0'.repeat(64)}`;
  const srv = http.createServer((req, res) => {
    if (req.url !== '/release') return res.end(req.url === '/dl/22' ? bin : 'falsch');
    const at = `http://127.0.0.1:${srv.address().port}/dl/`;
    res.end(JSON.stringify({ tag_name: 'v9.9.9', assets: [
      { name: `BeamMP-Server.ubuntu.24.04.${arch}`, digest, browser_download_url: `${at}24` },
      { name: `BeamMP-Server.ubuntu.22.04.${arch}`, digest, browser_download_url: `${at}22` },
      { name: `debuginfo.ubuntu.22.04.${arch}`, digest, browser_download_url: `${at}debug` }] }));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const old = { ...bm._test.urls };
  bm._test.urls.release = `http://127.0.0.1:${srv.address().port}/release`;
  try {
    await assert.rejects(bm.install(), /gehört nicht zu BeamMP/);
    bm._test.urls.download = `http://127.0.0.1:${srv.address().port}/dl/`;
    await assert.rejects(bm.install(), /Prüfsumme/);
    assert.equal(bm.checks().installed, false);
    digest = null;
    await assert.rejects(bm.install(), /keine Prüfsumme/);
    digest = `sha256:${crypto.createHash('sha256').update(bin).digest('hex')}`;
    assert.equal(await bm.install(), 'v9.9.9');
    assert.deepEqual([bm.checks().installed, bm.checks().version], [true, 'v9.9.9']);
    assert.equal(fs.readFileSync(path.join(bm._test.dir(), 'BeamMP-Server'), 'utf8'), 'programm');
  } finally { Object.assign(bm._test.urls, old); srv.close(); srv.closeAllConnections(); }
});

test('backup: settings.json only, the Discord attachment has no AuthKey', async () => {
  const { events } = require('../server/backups');
  let sent;
  events.once('backup', e => { sent = e; });
  const name = await bm.backups.create('manuell');
  assert.ok(fs.existsSync(path.join(base, 'backups', name)));
  assert.match(sent.attachment.text, /authKey/);
  assert.ok(!sent.attachment.text.includes(KEY));
});

test('guide and update hint', async () => {
  assert.deepEqual(bm.guide().map(s => s.ok), [true, true, false]);
  const old = bm._test.urls.release;
  const srv = http.createServer((req, res) => res.end('{"tag_name":"v10.0.0"}'));
  bm._test.urls.release = `http://127.0.0.1:${await new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)))}/`;
  try {
    assert.equal(bm.updateHint().newer, false, 'installed just now');
    await require('./until')(() => bm.updateHint().newer);
    assert.match(bm.updateHint().note, /v10\.0\.0 \(installiert: v9\.9\.9\)/);
  } finally { bm._test.urls.release = old; srv.close(); srv.closeAllConnections(); }
});

test('kick: only a player who is online, only kick', async () => {
  await assert.rejects(bm.admin.action('kick', 'Niemand'), /nicht online/);
  await assert.rejects(bm.admin.action('op', 'Anna'), /Unbekannte Aktion/);
});

test('start without Linux or AuthKey says why', { skip: process.platform === 'linux' && 'Windows message' }, () => {
  assert.throws(() => bm.start(), /nur auf dem Linux-Server/);
});
