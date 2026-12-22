// Config backups (MX Bikes, Assetto), their Discord reports and the race result from the live timing. Fakes only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
process.env.MXB_DATA = require('./tmp')('mxbp-bk-');
const { createBackups, events } = require('../server/backups');
const { redactConfig } = require('../server/logs');
const bot = require('../server/discord-bot');
const { LiveTiming } = require('../server/live');

const tmp = () => require('./tmp')('mxbp-bkg-');
function fakeGame(over = {}) {
  const root = tmp(), cfg = path.join(root, 'cfg'), ran = { v: false };
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'server_cfg.ini'), '[SERVER]\r\nNAME=Süd Server\r\nADMIN_PASSWORD=my secret pw\r\nPASSWORD=\r\nRCON_PASSWORD=x y\r\n', 'latin1');
  const RE = /^cfg\/([\w.-]+\.ini)$/;
  const game = {
    id: 'g', label: 'Spiel', dir: () => path.join(root, 'backups'), running: () => ran.v,
    targets: () => Object.fromEntries(fs.readdirSync(cfg).map(f => [`cfg/${f}`, path.join(cfg, f)])),
    resolve: n => (RE.test(n) ? path.join(cfg, n.slice(4)) : null), ...over,
  };
  return { game, b: createBackups(game), cfg, ran, root };
}
const collect = () => { const got = []; const f = e => got.push(e); events.on('backup', f); return { got, stop: () => events.off('backup', f) }; };

test('redactConfig: the whole value goes, spaces and empty values included, the next line stays', () => {
  const t = redactConfig('[SERVER]\nNAME=Mein Server\nADMIN_PASSWORD=my secret pw\nPASSWORD=\nRCON_PASSWORD=x y\n"password": "a b",\nTRACK=monza\nwelcome=hallo ä');
  assert.ok(!/secret|x y|a b/.test(t), t);
  assert.match(t, /^NAME=Mein Server$/m);
  assert.match(t, /^RCON_PASSWORD=/m);
  assert.match(t, /^TRACK=monza$/m);
  assert.match(t, /ä/);
});

test('backups: create, list, change, restore round trip, safety backup, bad names refused', async () => {
  const { b, cfg } = fakeGame(), c = collect();
  try {
    const name = await b.create('manuell');
    assert.match(name, /^konfig-.*-manuell\.tar\.gz$/);
    assert.equal(b.list().length, 1);
    const created = c.got.find(e => e.kind === 'created');
    assert.ok(created.attachment.text.includes('Süd Server'), 'attachment has the config');
    assert.ok(!/my secret pw|x y/.test(created.attachment.text), 'no secret in the attachment');
    assert.equal(fs.readFileSync(path.join(cfg, 'server_cfg.ini'), 'latin1').includes('my secret pw'), true, 'the backup file itself stays complete');
    fs.writeFileSync(path.join(cfg, 'server_cfg.ini'), 'kaputt');
    await b.restore(name);
    assert.match(fs.readFileSync(path.join(cfg, 'server_cfg.ini'), 'latin1'), /my secret pw/);
    assert.ok(b.list().some(x => /vor-wiederherstellung/.test(x.name)), 'safety backup');
    assert.ok(c.got.some(e => e.kind === 'restored'));
    await assert.rejects(async () => b.file('../x.tar.gz'), /nicht gefunden/);
    b.remove(name);
    assert.ok(c.got.some(e => e.kind === 'removed'));
  } finally { c.stop(); }
});

test('backups: restore refused while the server runs; names outside the allowlist are not written', async () => {
  const f = fakeGame(), c = collect();
  try {
    const name = await f.b.create('manuell');
    f.ran.v = true;
    await assert.rejects(f.b.restore(name), /Stoppe zuerst/);
    f.ran.v = false;
    const f2 = fakeGame({ resolve: () => null }); // nothing allowed
    const n2 = await f2.b.create('x');
    await assert.rejects(f2.b.restore(n2), /keine Konfiguration/);
    assert.ok(c.got.some(e => e.kind === 'failed'));
  } finally { c.stop(); }
});

test('backups: the daily tick only runs when the config changed, and only 10 automatic ones stay', async () => {
  const { b, cfg } = fakeGame(), c = collect();
  try {
    const at = new Date(2026, 0, 5, 5, 0);
    await b.tick(at);
    assert.equal(b.list().length, 1);
    await b.tick(at);
    assert.equal(b.list().length, 1, 'unchanged: no new backup');
    for (let i = 0; i < 12; i++) { fs.writeFileSync(path.join(cfg, 'server_cfg.ini'), 'v' + i); await b.create('auto'); }
    assert.equal(b.list().filter(x => /-auto/.test(x.name)).length, 10);
  } finally { c.stop(); }
});

function reports(cfg = { resultsChannel: '123456789012345678' }) {
  let st = {}; const sent = [];
  const r = bot.createReports({ svc: { live: () => ({ send: async (ch, p) => sent.push([ch, p]) }) }, getConfig: () => cfg, now: () => Date.UTC(2026, 0, 5, 12), log: () => {}, getState: () => st, setState: p => { st = { ...st, ...p }; } });
  return { r, sent };
}

test('Bot-Berichte: Backup mit geschwärztem Anhang, Fehler nur einmal pro Tag, Warnung nur einmal bis sie endet, ohne Kanal nichts', async () => {
  const { r, sent } = reports();
  await r.backup({ game: 'g', label: 'Spiel', kind: 'created', name: 'a.tar.gz', size: 2048, reason: 'auto', attachment: { name: 'g.txt', text: 'x' } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].files[0].name, 'g.txt');
  assert.match(sent[0][1].embeds[0].description, /automatisch/);
  const fail = { game: 'g', label: 'Spiel', kind: 'failed', reason: 'auto', error: 'Platte voll' };
  await r.backup(fail); await r.backup(fail);
  assert.equal(sent.length, 2, 'the same failure once a day');
  const warn = { game: 'g', label: 'Spiel', kind: 'warn', key: 'disk', text: 'Nur noch 1 GB' };
  await r.backup(warn); await r.backup(warn);
  assert.equal(sent.length, 3);
  await r.backup({ game: 'g', kind: 'ok', key: 'disk' }); await r.backup(warn);
  assert.equal(sent.length, 4, 'after it ended, a new one is reported again');
  const none = reports({});
  await none.r.backup({ game: 'g', kind: 'created', name: 'a', size: 1 });
  assert.equal(none.sent.length, 0);
});

test('Bot-Berichte: eigener Backup-Kanal, Rennergebnisse bleiben im Ergebnis-Kanal', async () => {
  const { r, sent } = reports({ resultsChannel: '1', backupChannel: '2' });
  await r.backup({ game: 'g', kind: 'created', name: 'a', size: 1 });
  await r.backup({ game: 'g', kind: 'warn', key: 'disk', text: 'voll' });
  await r.race('MX Bikes', { session: { name: 'race1' }, riders: [{ num: '1', name: 'Anna', laps: 1, best: 1, lastLapAt: 1 }] });
  assert.deepEqual(sent.map(s => s[0]), ['2', '2', '1']);
  const only = reports({ backupChannel: '2' });
  await only.r.race('MX Bikes', { session: { name: 'race1' }, riders: [{ num: '1', name: 'Anna', laps: 1, best: 1, lastLapAt: 1 }] });
  assert.equal(only.sent.length, 0);
});

test('Bot-Berichte: Rennergebnis nach Runden, sonst nach bester Runde', async () => {
  const { r, sent } = reports();
  const riders = [{ num: '1', name: 'Anna', laps: 5, best: 70000, lastLapAt: 400000 }, { num: '2', name: 'Bob', laps: 5, best: 69000, lastLapAt: 390000 }, { num: '3', name: 'Cem', laps: 4, best: 60000, lastLapAt: 300000 }];
  await r.race('MX Bikes', { session: { name: 'race1' }, riders });
  assert.match(sent[0][1].embeds[0].description, /1\. Bob.*\n2\. Anna.*\n3\. Cem/);
  await r.race('MX Bikes', { session: { name: 'practice' }, riders });
  assert.match(sent[1][1].embeds[0].description, /1\. Cem.*\n2\. Bob.*\n3\. Anna/);
  await r.race('MX Bikes', { session: { name: 'race1' }, riders: [] });
  assert.equal(sent.length, 2, 'nobody rode: nothing posted');
});

test('/backup: nur Erlaubte, anlegen und liste', async () => {
  const calls = [];
  const b = bot.createBot({ games: { mxbikes: { name: 'MX Bikes' } }, log: () => {}, now: () => 1e6, cooldownMs: 0, config: () => ({ statusPublic: true, allowedUsers: ['111111111111111111'], allowedRoles: [] }),
    startGame: async () => {}, stopGame: async () => {}, status: () => ({ running: false }),
    backup: { list: async () => [{ name: 'k.tar.gz', size: 3000, date: new Date(0).toISOString() }], create: async id => { calls.push(id); return 'k2.tar.gz'; } } });
  const run = (user, sub) => b.handle({ type: 'command', user: { id: user }, roles: [], name: 'backup', sub, options: { spiel: 'mxbikes' } });
  assert.match((await run('9', 'anlegen')).content, /darfst/);
  assert.match((await run('111111111111111111', 'anlegen')).content, /k2\.tar\.gz/);
  assert.deepEqual(calls, ['mxbikes']);
  assert.match((await run('111111111111111111', 'liste')).content, /k\.tar\.gz \(3 KB\)/);
});

test('Live-Timing: Ende der Session meldet die Fahrer genau einmal und setzt die Runden zurück', () => {
  const live = new LiveTiming(1, 'x'); const got = [];
  live.on('sessionEnd', r => got.push(r));
  live.apply('SESSION', ['race1', 'in progress']);
  live.apply('ENTRY', ['7', 'Anna', 'KTM']);
  live.apply('LAP', ['7', '0', '60000', '61000']);
  live.apply('END', []);
  live.apply('SESSION', ['race2', 'x']);
  assert.equal(got.length, 1);
  assert.equal(got[0].session.name, 'race1');
  assert.equal(got[0].riders[0].laps, 1);
  assert.equal(live.state.riders['7'].laps, 0);
  live.close(); // its socket would keep the test process alive
});

test('Review-Fixes: weitere Schlüsselnamen geschwärzt, Fahrer der vor dem Ende geht zählt, Aufräumen nach Absturz', () => {
  const t = redactConfig('RCON_PW=x\npwd=x\nCLIENT_PW = x\nadmin=hunter2\n"adminPw": "a b",\nrcon = 123\nTRACK=monza');
  assert.ok(!/x\b|hunter2|a b|123/.test(t.replace('TRACK=monza', '')), t);
  assert.match(t, /TRACK=monza/);
  const live = new LiveTiming(1, 'x'); const got = [];
  live.on('sessionEnd', r => got.push(r));
  live.apply('SESSION', ['race1', 'x']); live.apply('ENTRY', ['7', 'Anna', 'KTM']); live.apply('LAP', ['7', '0', '1', '60000']);
  live.apply('ENTRYREMOVE', ['7']); live.finish();
  live.close();
  assert.equal(got[0].riders[0].name, 'Anna');
  const f = fakeGame();
  fs.mkdirSync(path.join(f.root, 'backups', '.stage-x'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'backups', 'a.tar.gz.tmp'), 'x');
  const timer = f.b.startDailyBackups(); // (its first tick may make a real backup after 4 o'clock)
  clearInterval(timer);
  const left = fs.readdirSync(path.join(f.root, 'backups'));
  assert.ok(!left.includes('.stage-x') && !left.includes('a.tar.gz.tmp'), left.join()); // (the tick may be making a real backup meanwhile)
});
