const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ini = require('../server/ini');
const { parseDownloads, trackCategory } = require('../server/mxbmods');
const { placeTree, listInstalled, removeMod } = require('../server/files');

test('ini: parse/serialize keeps unknown keys', () => {
  const cfg = ini.parse('[connection]\nname = A\nfoo = bar\n\n[event]\ntrack = X\n');
  ini.set(cfg, 'connection', 'name', 'B');
  const out = ini.serialize(cfg);
  assert.match(out, /name = B/);
  assert.match(out, /foo = bar/);
  assert.equal(ini.get(ini.parse(out), 'event', 'track'), 'X');
});

test('ini: rotation writes [event] track and [events] track2..n', () => {
  const cfg = ini.defaultConfig();
  ini.setRotation(cfg, ['A', 'B', 'C']);
  assert.deepEqual(ini.getRotation(cfg), ['A', 'B', 'C']);
  assert.equal(ini.get(cfg, 'events', 'track3'), 'C');
  ini.setRotation(cfg, ['Z']);
  assert.deepEqual(ini.getRotation(cfg), ['Z']);
  assert.equal(ini.get(cfg, 'events', 'track2'), undefined);
  assert.throws(() => ini.setRotation(cfg, Array(11).fill('x')));
});

test('mxb-mods: download block parsing marks server versions', () => {
  const html = `<div id="link1" class="download-container container-highq"><div class="filename">MEGA: Player Version</div><a href="https://mega.nz/file/abc#key" target="_blank">x</a></div>
  <div id="link2" class="download-container container-serverq"><div class="filename">Mediafire: Server Version</div><a href="https://www.mediafire.com/file/x/TrackServer.pkz/file">y</a></div>`;
  const { links, shop } = parseDownloads(html);
  assert.equal(shop, false);
  assert.deepEqual(links.map(l => [l.host, l.server]), [['mega', false], ['mediafire', true]]);
  assert.equal(parseDownloads('<a href="https://mxbikes-shop.com/downloads/x/">Shop</a>').shop, true);
});

test('mxb-mods: track type to folder', () => {
  assert.equal(trackCategory(['compound', 'motocross']), 'motocross');
  assert.equal(trackCategory(['arenacross']), 'supercross');
  assert.equal(trackCategory(['endurocross']), 'enduro');
  assert.equal(trackCategory([]), 'motocross');
});

test('files: archive layout is sorted into mods folders', () => {
  const tmp = require('./tmp')('mxbp-');
  const src = path.join(tmp, 'src'), mods = path.join(tmp, 'mods');
  const mk = (p, c = 'x') => { fs.mkdirSync(path.dirname(path.join(src, p)), { recursive: true }); fs.writeFileSync(path.join(src, p), c); };
  mk('Pack/Track.pkz'); mk('Pack/TrackServer.pkz'); mk('Pack/tyres/mytyre.pkz');
  placeTree(src, 'track', 'supercross', mods);
  assert.ok(fs.existsSync(path.join(mods, 'tracks/supercross/TrackServer.pkz')));
  assert.ok(!fs.existsSync(path.join(mods, 'tracks/supercross/Track.pkz')), 'player version skipped when server version exists');
  assert.ok(fs.existsSync(path.join(mods, 'tyres/mytyre.pkz')));

  fs.rmSync(src, { recursive: true, force: true });
  mk('MyBike/bike.edf');
  placeTree(src, 'bike', null, mods);
  const inst = listInstalled(mods);
  assert.deepEqual(inst.bikes.map(b => b.name), ['MyBike']);
  assert.deepEqual(inst.tracks.map(t => t.name), ['TrackServer']);

  assert.throws(() => removeMod(mods, 'bike', null, '../x'));
  removeMod(mods, 'bike', null, 'MyBike');
  assert.equal(listInstalled(mods).bikes.length, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('ini: files are written as latin1 for the Windows game and old UTF-8 files still read', () => {
  const p = path.join(require('./tmp')('mxbp-'), 'x.ini');
  ini.writeFile(p, ini.parse('[connection]\nname = Spaß Fahrer\n'));
  assert.equal(fs.readFileSync(p).includes(Buffer.from('Spa\xdf', 'latin1')), true);
  assert.equal(ini.get(ini.readFile(p), 'connection', 'name'), 'Spaß Fahrer');
  fs.writeFileSync(p, '[connection]\nname = Größe\n', 'utf8');
  assert.equal(ini.get(ini.readFile(p), 'connection', 'name'), 'Größe');
});

test('ini: line breaks in values, keys or sections cannot add lines (rotation, allowed bikes, config form)', () => {
  const cfg = ini.parse('[connection]\npassword = geheim\n');
  ini.setRotation(cfg, ['Track\n[connection]\npassword=']);
  ini.set(cfg, 'event', 'allowed_bikes', 'A/B\r\nadmin_password=x');
  ini.set(cfg, 'conn]\n[x', 'na=me\nfoo', 'v');
  const back = ini.parse(ini.serialize(cfg));
  assert.equal(ini.get(back, 'connection', 'password'), 'geheim');
  assert.equal(ini.get(back, 'event', 'admin_password'), undefined);
  assert.equal(back.filter(s => s.name.toLowerCase() === 'connection').length, 1);
  assert.equal(ini.serialize(cfg).split('\n').filter(l => l.startsWith('[')).length, 3);
});

test('packs: bikes from one download are grouped, single mods and unknown files are not', () => {
  const { groupPacks } = require('../server/modsources');
  const page = 'https://mxb-mods.com/oem-pack/';
  const src = {
    KTM_450: { title: 'MX OEM Bike Pack – v0.19.1', link: page, url: 'https://mega.nz/a', image: 'i.jpg' },
    Honda_450: { title: 'MX OEM Bike Pack – v0.19.1', link: page, url: 'https://mega.nz/a', image: 'i.jpg' },
    Yamaha_250: { title: 'MX OEM Bike Pack – v0.19.1', link: page, url: 'https://mega.nz/b' },
    Solo: { title: 'Solo Bike', link: 'https://mxb-mods.com/solo/', url: 'https://x/solo.pkz' },
  };
  const bikes = ['KTM_450', 'Honda_450', 'Yamaha_250', 'Solo', 'Handmade'].map(file => ({ name: file, file }));
  const packs = groupPacks(bikes, src);
  assert.equal(packs.length, 1, 'the second link of the page has only one bike: no pack');
  assert.deepEqual(packs[0].files, ['KTM_450', 'Honda_450']);
  assert.equal(packs[0].title, 'MX OEM Bike Pack – v0.19.1');
  assert.equal(packs[0].image, 'i.jpg');
  assert.deepEqual(bikes.map(b => b.pack || ''), [packs[0].key, packs[0].key, '', '', '']);
  // old entries without url: one pack per page
  const old = { A: { link: page, title: 'P' }, B: { link: page, title: 'P' } };
  assert.equal(groupPacks([{ file: 'A' }, { file: 'B' }], old).length, 1);
});

test('packs: a second download from the same page does not delete the first (B3), a new version does', () => {
  const { superseded } = require('../server/modsources');
  const page = 'https://mxb-mods.com/two-packs/';
  const src = {
    'KTM.pkz': { link: page, url: 'https://mega.nz/ktm' },
    'Honda.pkz': { link: page, url: 'https://mega.nz/honda-v1' },
    'Other.pkz': { link: 'https://mxb-mods.com/other/', url: 'https://mega.nz/o' },
    'Legacy.pkz': { link: page },
  };
  const offered = ['https://mega.nz/ktm', 'https://mega.nz/honda-v2'];
  // Honda installed after KTM from the same page: KTM stays
  assert.deepEqual(superseded(src, { postUrl: page, url: 'https://mega.nz/honda-v1', offered: ['https://mega.nz/ktm', 'https://mega.nz/honda-v1'], placed: ['Honda.pkz'] }), []);
  // Honda v2 under a new link: Honda v1 is no longer offered and goes; KTM stays; legacy entry kept (two links)
  assert.deepEqual(superseded(src, { postUrl: page, url: 'https://mega.nz/honda-v2', offered, placed: ['Honda2.pkz'] }), ['Honda.pkz']);
  // page with a single link: the legacy entry without url is the old version
  assert.deepEqual(superseded({ 'Legacy.pkz': { link: page } }, { postUrl: page, url: 'u', offered: ['u'], placed: ['New.pkz'] }), ['Legacy.pkz']);
});

test('stock tracks: read from <gameDir>/tracks (folders, .pkz, category folders), nothing if missing', () => {
  const { stockTracks } = require('../server/files');
  const game = require('./tmp')('mxbg-');
  assert.deepEqual(stockTracks(game), []);
  assert.deepEqual(stockTracks(''), []);
  const mk = p => { fs.mkdirSync(path.dirname(path.join(game, p)), { recursive: true }); fs.writeFileSync(path.join(game, p), 'x'); };
  mk('tracks/Practice/terrain.hmp');
  mk('tracks/MXB Club.pkz');
  mk('tracks/supercross/Straight Rhythm.pkz');
  mk('tracks/readme.txt');
  mk('mods/tracks/motocross/ModTrack.pkz');
  assert.deepEqual(stockTracks(game).map(t => t.name), ['MXB Club', 'Practice', 'Straight Rhythm']);
  fs.rmSync(game, { recursive: true, force: true });
});

test('ini: saving the rotation keeps layout and paint of tracks that stay (B11)', () => {
  const cfg = ini.parse('[event]\ntrack = A\ntrack_layout = short\n\n[events]\ntrack2 = B\ntrack2_layout = long\ntrack2_paint = night\ntrack3 = C\ntrack3_layout = x\n');
  ini.setRotation(cfg, ['B', 'A', 'D']);
  assert.deepEqual(ini.getRotation(cfg), ['B', 'A', 'D']);
  assert.equal(ini.get(cfg, 'event', 'track_layout'), 'long');
  assert.equal(ini.get(cfg, 'event', 'track_paint'), 'night');
  assert.equal(ini.get(cfg, 'events', 'track2_layout'), 'short');
  assert.equal(ini.get(cfg, 'events', 'track2_paint'), undefined);
  assert.equal(ini.get(cfg, 'events', 'track3_layout'), '');
  ini.setRotation(cfg, ['A']);
  assert.equal(ini.get(cfg, 'event', 'track_layout'), 'short');
  assert.equal(ini.get(cfg, 'event', 'track_paint'), '');
});

test('ini: comment lines survive parse/serialize and do not count as keys (B35)', () => {
  const text = '; made by hand\n[event]\n; my rotation\ntrack = A\n# old: track = B\n';
  const cfg = ini.parse(text);
  assert.equal(ini.get(cfg, 'event', 'track'), 'A');
  ini.set(cfg, 'event', 'track', 'C');
  ini.setRotation(cfg, ['C', 'D']);
  const out = ini.serialize(cfg);
  assert.match(out, /^; made by hand\n/);
  assert.match(out, /; my rotation\ntrack = C/);
  assert.match(out, /# old: track = B/);
  assert.deepEqual(ini.getRotation(ini.parse(out)), ['C', 'D']);
});

test('game swap: mods, config and results move over; a cut-off swap is finished next time (B16)', () => {
  const { swapGameFolder, recoverGameSwap } = require('../server/files');
  const root = require('./tmp')('mxbs-');
  const base = path.join(root, 'game'), fresh = base + '-neu';
  const put = (p, c = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
  const keep = ['mods', 'dedicated.ini', 'results'];
  put(path.join(base, 'MX Bikes/mxbikes.exe'), 'old');
  put(path.join(base, 'MX Bikes/mods/tracks/motocross/A.pkz'));
  put(path.join(base, 'MX Bikes/dedicated.ini'), 'cfg');
  put(path.join(base, 'MX Bikes/results/race.html'));
  put(path.join(fresh, 'mxbikes.exe'), 'new');
  const now = swapGameFolder(base, fresh, path.join(base, 'MX Bikes'), keep);
  assert.equal(now, base);
  assert.equal(fs.readFileSync(path.join(base, 'mxbikes.exe'), 'utf8'), 'new');
  for (const f of ['mods/tracks/motocross/A.pkz', 'dedicated.ini', 'results/race.html']) assert.ok(fs.existsSync(path.join(base, f)), f);
  assert.ok(!fs.existsSync(base + '-alt') && !fs.existsSync(fresh));

  // cut after "game -> game-alt": the old game comes back
  fs.renameSync(base, base + '-alt');
  assert.equal(recoverGameSwap(base, keep), base);
  assert.ok(fs.existsSync(path.join(base, 'mods/tracks/motocross/A.pkz')));
  // cut after the new folder was in place, before the mods moved: they are moved now
  fs.renameSync(base, base + '-alt');
  put(path.join(base, 'mxbikes.exe'), 'newer');
  assert.equal(recoverGameSwap(base, keep), base);
  assert.equal(fs.readFileSync(path.join(base, 'mxbikes.exe'), 'utf8'), 'newer');
  assert.ok(fs.existsSync(path.join(base, 'results/race.html')));
  assert.ok(!fs.existsSync(base + '-alt'));
  assert.equal(recoverGameSwap(base, keep), '', 'nothing to do');
  fs.rmSync(root, { recursive: true, force: true });
});

test('packs: a page that renews both links does not delete the mod that was not updated', () => {
  const { superseded } = require('../server/modsources');
  const src = { 'KTM_v1.pkz': { link: 'p', url: 'k1' }, 'Honda.pkz': { link: 'p', url: 'h1' } };
  assert.deepEqual(superseded(src, { postUrl: 'p', url: 'k2', offered: ['k2', 'h2'], placed: ['KTM_v2.pkz'] }), ['KTM_v1.pkz']);
});

test('packs: numbers in names are not versions, and reinstalling a current mod deletes nothing', () => {
  const { superseded } = require('../server/modsources');
  const two = { 'KTM_250.pkz': { link: 'p', url: 'a1' }, 'KTM_450.pkz': { link: 'p', url: 'b1' } };
  assert.deepEqual(superseded(two, { postUrl: 'p', url: 'a2', offered: ['a2', 'b2'], placed: ['KTM_250_v2.pkz'] }), ['KTM_250.pkz']);
  const cur = { 'KTM_v2.pkz': { link: 'p', url: 'k2' }, 'Honda.pkz': { link: 'p', url: 'h1' } };
  assert.deepEqual(superseded(cur, { postUrl: 'p', url: 'k2', offered: ['k2', 'h2'], placed: ['KTM_v2.pkz'] }), []);
});
