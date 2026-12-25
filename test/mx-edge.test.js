// Edge cases found by the MX Bikes bug hunt (scripts/smoke-mx.mjs): garbled packets, odd ini files, pack grouping.
process.env.MXB_DATA = require('./tmp')('mxbp-edge-data-'); // the supervisor writes there: never into the real data folder
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ini = require('../server/ini');
const { LiveTiming } = require('../server/live');
const { groupPacks, superseded } = require('../server/modsources');
const files = require('../server/files');

test('live timing: garbled packets do not make "undefined" riders or NaN times', () => {
  const live = new LiveTiming(54931, 'x');
  live.close();
  live.parse(['LAP', '']); // no fields
  live.parse(['ENTRY', '', '']);
  live.parse(['LAP', '5', '0', 'abc', 'xyz', '']);
  live.parse(['LASTLAP', '5', 'q', 'zz', '']);
  live.parse(['EVENT', 'RACE', '']); // cut off after the type
  assert.deepStrictEqual(Object.keys(live.state.riders), ['5']);
  const r = live.state.riders[5];
  assert.deepStrictEqual([r.laps, r.last, r.best, r.lastLapAt], [1, 0, 0, 0]);
  assert.strictEqual(live.state.event.track, '');
  live.parse(['ENTRY', '__proto__', 'x', 'y', '']);
  assert.strictEqual(Object.getPrototypeOf(live.state.riders), null);
});

test('ini: BOM, CRLF, duplicate keys, odd spacing, spaces in track ids', () => {
  const cfg = ini.parse('\uFEFF[Event]\r\n  Track   =   Hawkstone Park  \r\ntrack=second\r\n[events]\r\ntrack2\t=\tMy Track 2\r\n');
  assert.strictEqual(ini.get(cfg, 'event', 'track'), 'Hawkstone Park'); // first of two duplicates wins
  assert.deepStrictEqual(ini.getRotation(cfg), ['Hawkstone Park', 'My Track 2']);
  ini.setRotation(cfg, ['A b', 'C']);
  assert.match(ini.serialize(cfg), /track = A b\n/i);
  assert.doesNotMatch(ini.serialize(cfg), /second/); // the duplicate key is gone
  assert.strictEqual(ini.patch('\uFEFF[mods]\r\nfolder=a\r\n', 'mods', 'folder', 'Z:\\x'), '\uFEFF[mods]\r\nfolder=Z:\\x\r\n');
});

test('ini: more than 10 tracks in the file are read up to 10, saving keeps layouts of the kept ones', () => {
  const lines = ['[event]', 'track=t1', 'track_layout=L1', '[events]'];
  for (let i = 2; i <= 14; i++) lines.push(`track${i}=t${i}`, `track${i}_layout=L${i}`);
  const cfg = ini.parse(lines.join('\n'));
  assert.strictEqual(ini.getRotation(cfg).length, 10);
  ini.setRotation(cfg, ['t3', 't1']);
  assert.strictEqual(ini.get(cfg, 'event', 'track_layout'), 'L3');
  assert.strictEqual(ini.get(cfg, 'events', 'track2_layout'), 'L1');
});

test('packs: old sources.json entries without url group by page, mod names with unicode and spaces', () => {
  const items = ['Bike ä 1.pkz', 'Bike ä 2.pkz', 'Solo.pkz', 'NoSource.pkz'].map(file => ({ file, name: file.replace('.pkz', '') }));
  const src = {
    'Bike ä 1.pkz': { title: 'Pack', link: 'https://x/p/' }, 'Bike ä 2.pkz': { title: 'Pack', link: 'https://x/p/' },
    'Solo.pkz': { title: 'Solo', link: 'https://x/s/', url: 'u' },
  };
  const packs = groupPacks(items, src);
  assert.strictEqual(packs.length, 1);
  assert.deepStrictEqual(packs[0].files, ['Bike ä 1.pkz', 'Bike ä 2.pkz']);
  assert.ok(!items[2].pack && !items[3].pack);
  // a new single-link version replaces old url-less files only when the page has one download
  const placed = ['New.pkz'];
  assert.deepStrictEqual(superseded(src, { postUrl: 'https://x/p/', url: 'u2', offered: ['u2'], placed }), ['Bike ä 1.pkz', 'Bike ä 2.pkz']);
  assert.deepStrictEqual(superseded(src, { postUrl: 'https://x/p/', url: 'u2', offered: ['u2', 'u3'], placed }), []);
});

test('files: stock track ids with spaces, missing tracks folder, listInstalled on an empty mods folder', () => {
  const root = require('./tmp')('mxbp-edge-');
  assert.deepStrictEqual(files.stockTracks(root), []); // no tracks/ folder
  fs.mkdirSync(path.join(root, 'tracks', 'Big Hill'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tracks', 'Old Track.pkz'), '');
  assert.deepStrictEqual(files.stockTracks(root).map(t => t.name), ['Big Hill', 'Old Track']);
  assert.deepStrictEqual(files.listInstalled(path.join(root, 'nope')), { tracks: [], bikes: [] });
  fs.rmSync(root, { recursive: true, force: true });
});

test('files: a ZIP with several tracks keeps all of them, only a player version with a server twin is left out', () => {
  const tmp = require('./tmp')('mxbp-zip-');
  const src = path.join(tmp, 'src'), mods = path.join(tmp, 'mods');
  for (const f of ['Mods/Strecke Ä1.pkz', 'Mods/Strecke Ä1 Server.pkz', 'Mods/Other.pkz', 'Mods/._junk.pkz']) {
    fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true });
    fs.writeFileSync(path.join(src, f), 'x');
  }
  files.placeTree(src, 'track', 'motocross', mods);
  assert.deepStrictEqual(fs.readdirSync(path.join(mods, 'tracks', 'motocross')).sort(), ['Other.pkz', 'Strecke Ä1 Server.pkz']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('startup: game-alt left by an interrupted game swap is restored, game-neu is removed', async () => {
  const { startPanel } = require('./panel-harness');
  let game;
  const p = await startPanel({ setup: d => {
    game = path.join(d, 'game');
    fs.mkdirSync(path.join(d, 'game-alt', 'mods'), { recursive: true });
    fs.writeFileSync(path.join(d, 'game-alt', 'mxbikes.exe'), '');
    fs.mkdirSync(path.join(d, 'game-neu'), { recursive: true });
    const f = path.join(d, 'panel.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), gameDir: game }));
  } });
  try {
    const cookie = await p.login();
    const c = (await p.request('GET', '/api/setup', { cookie })).json();
    assert.strictEqual(path.resolve(c.game), path.resolve(game));
    assert.ok(fs.existsSync(path.join(game, 'mxbikes.exe')));
    assert.ok(!fs.existsSync(game + '-alt') && !fs.existsSync(game + '-neu'));
  } finally { await p.stop(); }
});

test('supervisor: after 3 crashes in 10 minutes there is no restart any more and the user is told', async () => {
  const EventEmitter = require('events');
  const supervisor = require('../server/supervisor');
  const s = { events: new EventEmitter(), starts: 0, lines: [], status: () => ({ running: false }), wasStopped: () => false, push: l => s.lines.push(l), start: () => { s.starts++; } };
  supervisor.set('loop', { restart: true });
  const given = [];
  supervisor.watch({ loop: s }, { restartDelay: 10, bootDelay: 0, onCrash: (id, i) => given.push(i) });
  for (let i = 0; i < 5; i++) { s.events.emit('status', { running: false }); await new Promise(r => setTimeout(r, 30)); }
  assert.strictEqual(s.starts, 3);
  assert.ok(given.some(g => g.giveup));
  assert.ok(s.lines.some(l => /3-mal in 10 Minuten/.test(l)));
});

test('server form: "Standard" (empty) removes the key, other values and unknown keys stay', async () => {
  const { startPanel } = require('./panel-harness');
  let game;
  const p = await startPanel({ setup: d => {
    game = path.join(d, 'game');
    fs.mkdirSync(game, { recursive: true });
    fs.writeFileSync(path.join(game, 'mxbikes.exe'), '');
    fs.writeFileSync(path.join(game, 'dedicated.ini'), '[connection]\nname = Test\nmaxclient = 12\n\n[weather]\nconditions = 2\ntemperature = 18\nsomething_else = keep\nwind_speed = 4\n\n[reset]\ntype = 1\n\n[event]\ntrack = Practice\n');
    const f = path.join(d, 'panel.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), gameDir: game }));
  } });
  try {
    const cookie = await p.login();
    const r = await p.json('POST', '/api/config', { values: { 'weather.conditions': '', 'weather.temperature': '', 'weather.wind_speed': '', 'reset.type': '', 'race.quick_race': '1', 'connection.maxclient': '20' } }, { cookie });
    assert.ok(r.status < 300, JSON.stringify(r));
    const text = fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
    assert.ok(!/^\s*conditions\s*=/m.test(text), 'conditions is gone: ' + text);
    assert.ok(!/^\s*temperature\s*=/m.test(text), 'temperature is gone');
    assert.ok(!/^\s*(wind_speed|type)\s*=/m.test(text), 'wind and reset type are gone');
    assert.match(text, /quick_race\s*=\s*1/);
    assert.match(text, /maxclient\s*=\s*20/);
    assert.match(text, /something_else\s*=\s*keep/);
    assert.match(text, /name\s*=\s*Test/);
  } finally { await p.stop(); }
});

test('admin: makeadmin needs a rider number, then goes through the same "server must run" gate as the other commands', async () => {
  const { startPanel } = require('./panel-harness');
  const p = await startPanel();
  try {
    const cookie = await p.login();
    const post = body => p.json('POST', '/api/admin', body, { cookie });
    assert.match((await post({ action: 'makeadmin', rider: 'abc' })).json().error, /Unbekannte Aktion/);
    assert.match((await post({ action: 'makeadmin', rider: '7' })).json().error, /Server läuft nicht/);
    assert.match((await post({ action: 'session', session: 'race1' })).json().error, /Server läuft nicht/);
  } finally { await p.stop(); }
});

test('admin: prototype names are no actions; a session switch without live data says "not checkable"', async () => {
  const { startPanel } = require('./panel-harness');
  const p = await startPanel();
  try {
    const cookie = await p.login();
    const post = body => p.json('POST', '/api/admin', body, { cookie });
    for (const action of ['constructor', 'toString', '__proto__']) assert.match((await post({ action })).json().error, /Unbekannte Aktion/, action);
  } finally { await p.stop(); }
});

test('ini: characters outside latin1 become "?" instead of a wrong letter', () => {
  const ini = require('../server/ini');
  const f = path.join(require('./tmp')('mxbp-ini-'), 'a.ini');
  const cfg = ini.parse('[connection]\nname=x\n');
  ini.set(cfg, 'connection', 'name', 'Café € ł');
  ini.writeFile(f, cfg);
  assert.match(fs.readFileSync(f, 'latin1'), /name\s*=\s*Café \? \?/);
});

test('mods: a bike archive with a "tracks" folder does not crash; "Foo2" is not the twin of "Foo Server"', () => {
  const files = require('../server/files');
  const mk = names => { const d = require('./tmp')('mxbp-pt-'); for (const n of names) { fs.mkdirSync(path.dirname(path.join(d, 'in', n)), { recursive: true }); fs.writeFileSync(path.join(d, 'in', n), 'x'); } return d; };
  const a = mk(['tracks/Foo.pkz']);
  assert.doesNotThrow(() => files.placeTree(path.join(a, 'in'), 'bike', undefined, path.join(a, 'mods')));
  const b = mk(['Foo Server.pkz', 'Foo.pkz', 'Foo2.pkz']);
  const placed = files.placeTree(path.join(b, 'in'), 'track', 'motocross', path.join(b, 'mods')).map(p => path.basename(p)).sort();
  assert.deepEqual(placed, ['Foo Server.pkz', 'Foo2.pkz']);
});
