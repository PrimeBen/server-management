const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('../server/files');
const ini = require('../server/ini');
const { bikeClass, CLASSES } = require('../server/bikeclass');
const { tagClass } = require('../server/mxbmods');
const { groupPacks } = require('../server/modsources');

const game = layout => {
  const root = require('./tmp')('mxbs-');
  for (const f of layout) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), 'x'); }
  return root;
};

test('stock tracks: several install layouts', () => {
  const names = l => files.stockScan(game(l));
  assert.deepEqual(names(['Tracks/Practice/a.hmp']).tracks.map(t => t.name), ['Practice']); // other case
  assert.deepEqual(names(['mxbikes/tracks/motocross/Maryland.pkz']), { tracks: [{ name: 'Maryland', file: 'Maryland.pkz' }], folder: 'mxbikes/tracks' });
  assert.equal(names(['a/b/tracks/Assen.pkz']).tracks.length, 1); // depth 3
  assert.equal(names(['a/b/c/tracks/Assen.pkz']).tracks.length, 0); // too deep
  assert.equal(names(['mods/tracks/motocross/Mod.pkz', 'game-alt/tracks/Old.pkz']).tracks.length, 0); // mods and backups skipped
  assert.deepEqual(names(['tracks/Enduro.pkz', 'tracks/supercross/Mantua/x']).tracks.map(t => t.name), ['Enduro', 'Mantua']);
  assert.equal(names([]).folder, '');
});

test('stock fallback names survive the ini rotation with spaces', () => {
  const cfg = ini.parse('[event]\ntrack = x\n');
  ini.setRotation(cfg, files.STOCK_FALLBACK.slice(4, 14));
  const back = ini.getRotation(ini.parse(ini.serialize(cfg)));
  assert.deepEqual(back, files.STOCK_FALLBACK.slice(4, 14));
  assert.ok(back.includes('Winchester MXoN') && back.includes('Nevada 2013'));
});

test('bike class heuristic', () => {
  const t = {
    'BBR Super Pro CRF50 Minibike': 'mini', '2021 dual exhaust 450r': 'c450', 'Yamaha 250 Anaheim': 'c250', 'Honda Monkey': 'mini',
    'Surron V3': 'electric', 'Talaria Sting (Fixed)': 'electric', 'The Snocross Pack V.5.0': 'snocross', '1981 YZ250 2T': 'vintage',
    'SM OEM Bike Pack': 'supermoto', 'Enduro OEM Bike Pack': 'enduro', 'Freeride OEM Bike Pack': 'freeride', '435HP RMZ450 [MX/SM]': 'c450',
    'MX OEM Bike Pack': 'pack', '2002-2006 Honda CR fleet': 'pack', 'Horse (NOT JOKING)': 'other', 'MX2 Team Bike': 'mx2',
  };
  for (const [title, cls] of Object.entries(t)) assert.equal(bikeClass(title), cls, title);
  assert.ok(CLASSES.some(c => c[0] === bikeClass('anything')));
});

test('a paint folder next to a bike\'s pkz is not a second bike', () => {
  const fs = require('fs'), path = require('path');
  const mods = require('./tmp')('mxbp-oem-');
  fs.mkdirSync(path.join(mods, 'bikes', 'MX1OEM_A', 'paints'), { recursive: true });
  fs.mkdirSync(path.join(mods, 'bikes', 'Unpacked'));
  fs.writeFileSync(path.join(mods, 'bikes', 'MX1OEM_A.pkz'), 'x');
  assert.deepEqual(require('../server/files').listInstalled(mods).bikes.map(b => b.file).sort(), ['MX1OEM_A.pkz', 'Unpacked']);
});

test('bike lists get a class, track lists do not', () => {
  const b = tagClass('x/bikes.json', [{ title: 'Surron' }, { title: 'x', cls: 'mx1' }]);
  assert.deepEqual(b.map(i => i.cls), ['electric', 'mx1']);
  assert.equal(tagClass('x/tracks.json', [{ title: 'Surron' }])[0].cls, undefined);
});

test('packs keep one entry; its bikes share the class of their post', () => {
  const items = [{ file: 'a.pkz', cls: 'c250' }, { file: 'b.pkz', cls: 'c250' }];
  const src = { 'a.pkz': { link: 'https://mxb-mods.com/p/', url: 'u' }, 'b.pkz': { link: 'https://mxb-mods.com/p/', url: 'u' } };
  assert.equal(groupPacks(items, src).length, 1);
});

test('deleting a bike by hand takes its paint folder along, an update does not', () => {
  const fs = require('fs'), path = require('path');
  const { removeMod, listInstalled } = require('../server/files');
  const mods = require('./tmp')('mxbp-paint-'), dir = path.join(mods, 'bikes');
  for (const n of ['A', 'B']) { fs.mkdirSync(path.join(dir, n, 'paints'), { recursive: true }); fs.writeFileSync(path.join(dir, n + '.pkz'), 'x'); }
  removeMod(mods, 'bike', null, 'A.pkz', { paints: true });
  removeMod(mods, 'bike', null, 'B.pkz');
  assert.ok(!fs.existsSync(path.join(dir, 'A')));
  assert.deepEqual(listInstalled(mods).bikes.map(b => b.name), ['B']);
});
