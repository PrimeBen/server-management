// Fixes from the second full check after 2.9.4: restore without level.dat, mod folders that were dropped,
// packs with a twin file name, BeamMP map, crash restart.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const tmp = require('./tmp');

process.env.MXB_DATA = tmp('mxbp-f295-');
const files = require('../server/files');
const modsources = require('../server/modsources');

const w = (p, d = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
const tree = list => { const d = tmp('mxbp-f295z-'); for (const f of list) w(path.join(d, f), f); return d; };
const place = (list, kind = 'track') => { const mods = tmp('mxbp-f295m-'); return files.placeTree(tree(list), kind, 'motocross', mods, 'Zip').map(p => path.relative(mods, p).replace(/\\/g, '/')).sort(); };

test('a track in a folder called Bonus is not thrown away with the archive', () => {
  assert.deepEqual(place(['A.pkz', 'Bonus/terrain.hmp']), ['tracks/motocross/A.pkz', 'tracks/motocross/Bonus']);
  assert.deepEqual(place(['A.pkz', 'Source/model.fbx']), ['tracks/motocross/A.pkz']);
});

test('a preview picture in a category folder does not turn it into one track', () => {
  assert.deepEqual(place(['motocross/preview.tga', 'motocross/TrackA/a.trh', 'motocross/TrackB/b.trh']), ['tracks/motocross/TrackA', 'tracks/motocross/TrackB']);
});

test('two files of the same name are never deleted together as a pack', () => {
  const src = { 'a.pkz': { link: 'p', url: 'u' }, 'b.pkz': { link: 'p', url: 'u' } };
  const items = [{ file: 'a.pkz' }, { file: 'a.pkz' }, { file: 'b.pkz' }];
  assert.deepEqual(modsources.groupPacks(items, src), []); // only b.pkz is certain: no pack of one
  assert.equal(items[0].pack, undefined);
});

test('minecraft: a world without level.dat comes back as it was, also in a subfolder', async () => {
  const mc = require('../server/games/minecraft');
  const S = path.join(process.env.MXB_DATA, 'games', 'minecraft', 'server');
  const inner = path.join(S, 'worlds', 'main', 'data', 'sub', 'level.dat'), region = path.join(S, 'worlds', 'main', 'region', 'r.mca');
  w(inner, 'tief'); w(region, 'alt');
  w(path.join(S, 'server.properties'), 'level-name=worlds/main\n');
  const name = await mc.backups.create('hand');
  w(region, 'neu');
  await mc.backups.restore(name);
  assert.equal(fs.readFileSync(region, 'utf8'), 'alt');
  assert.equal(fs.readFileSync(inner, 'utf8'), 'tief');
  assert.ok(!fs.existsSync(path.join(S, 'worlds', 'main', 'main')));
});

test('a crash restart that fails is tried again, three times at most', async () => {
  const supervisor = require('../server/supervisor');
  supervisor.set('f295', { restart: true });
  let starts = 0;
  const events = new EventEmitter(), log = [];
  const s = { events, wasStopped: () => false, status: () => ({ running: false }), push: l => log.push(l), start: () => { starts++; throw new Error('gerade belegt'); } };
  supervisor.watch({ f295: s }, { restartDelay: 1, bootDelay: 60000 });
  events.emit('status', { running: false });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(starts, 3);
  assert.match(log.at(-1), /Kein automatischer Neustart mehr/);
});

test('BeamMP: the map stays while another mod brings it, and goes back to the standard when none does', async () => {
  const beammp = require('../server/games/beammp');
  const zip = list => { const out = path.join(tmp('mxbp-f295b-'), 'x.zip'); execFileSync(files.TAR, ['-a', '-cf', out, '-C', tree(list), ...new Set(list.map(f => f.split('/')[0]))]); return out; };
  const S = path.join(process.env.MXB_DATA, 'games', 'beammp');
  const map = () => JSON.parse(fs.readFileSync(path.join(S, 'settings.json'), 'utf8')).map;
  await beammp.content.upload(zip(['levels/foo/info.json']), 'foo_v1.zip');
  await beammp.content.upload(zip(['levels/foo/info.json']), 'foo_v2.zip');
  w(path.join(S, 'settings.json'), JSON.stringify({ map: '/levels/foo/info.json' }));
  beammp.content.remove('foo_v1.zip');
  assert.equal(map(), '/levels/foo/info.json');
  await beammp.content.upload(zip(['vehicles/a.txt']), 'foo_v2.zip');
  assert.notEqual(map(), '/levels/foo/info.json');
});
