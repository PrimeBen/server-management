// Discord bot: only fakes, never Discord. The routes test starts the panel with its own data folder (test/panel-harness.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MXB_DATA = require('./tmp')('mxbp-bot-');
const bot = require('../server/discord-bot');
const transport = require('../server/discord-transport');
const { startPanel } = require('./panel-harness');

const U = '111111111111111111', U2 = '222222222222222222', ROLE = '333333333333333333';
const TOKEN = 'MTAwMDAwMDAwMDAwMDAwMDAw.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789';
const GAMES = { mxbikes: { name: 'MX Bikes' }, minecraft: { name: 'Minecraft' }, assetto: { name: 'Assetto Corsa' } };

function make(cfg = {}, over = {}) {
  const running = new Set(), calls = [], logs = [];
  let t = 1e6;
  const b = bot.createBot({
    games: GAMES, log: m => logs.push(m), now: () => t, sleep: async () => {}, cooldownMs: 5000, capPerMin: 4,
    config: () => ({ statusPublic: true, allowedUsers: [], allowedRoles: [], ...cfg }),
    startGame: async id => { calls.push(['start', id]); running.add(id); },
    stopGame: async id => { calls.push(['stop', id]); running.delete(id); },
    status: id => ({ running: running.has(id), since: t - 125 * 60e3, players: id === 'mxbikes' ? 2 : null, riders: id === 'mxbikes' ? ['Anna', 'Bob*'] : null }),
    ...over,
  });
  const cmd = (user, name, sub, spiel, roles = []) => b.handle({ type: 'command', user: { id: user }, roles, name, sub, options: { spiel } });
  return { b, cmd, running, calls, logs, tick: ms => { t += ms; } };
}

test('Befehle: jedes Spiel hat einen eigenen Befehl mit eigenen Unterbefehlen', () => {
  const cmds = make().b.commands();
  assert.deepStrictEqual(cmds.map(c => c.name), ['backup', 'server', 'panel', 'gratis', 'ping', 'mxbikes', 'minecraft', 'assetto']);
  const subs = n => cmds.find(c => c.name === n).options.map(o => o.name);
  assert.deepStrictEqual(subs('minecraft'), ['status', 'start', 'stop', 'restart', 'spieler', 'adresse', 'backup', 'whitelist']);
  assert.deepStrictEqual(subs('mxbikes'), ['status', 'start', 'stop', 'restart', 'spieler', 'adresse', 'strecke', 'session', 'kick', 'nachricht']);
  assert.deepStrictEqual(subs('assetto'), ['status', 'start', 'stop', 'restart', 'spieler', 'adresse', 'runden']);
});

test('Spiel-Befehle: /assetto start, /mxbikes status, /assetto runden', async () => {
  const m = make({ allowedUsers: [U] }, { laps: async id => (id === 'assetto' ? [{ name: 'Anna', ms: 83457 }, { name: 'Ben', ms: 90000 }] : null) });
  const run = (name, sub) => m.b.handle({ type: 'command', user: { id: U }, roles: [], name, sub, options: {} });
  assert.match((await run('assetto', 'start')).content, /Assetto Corsa wird gestartet/);
  assert.deepStrictEqual(m.calls, [['start', 'assetto']]);
  m.tick(6000); assert.match((await run('mxbikes', 'status')).content, /^MX Bikes: gestoppt$/);
  m.tick(6000); assert.match((await run('assetto', 'runden')).content, /1\. Anna 1:23\.457\n2\. Ben 1:30\.000/);
  m.tick(6000); assert.match((await run('minecraft', 'runden')).content, /keine Rundenzeiten/);
  m.tick(6000); assert.match((await run('minecraft', 'session')).content, /Unbekannter Befehl/);
});

test('Rechte: Status je nach statusPublic, Steuern nur für Erlaubte, leere Listen sperren alles', async () => {
  const open = make();
  assert.match((await open.cmd(U, 'server', 'status')).content, /MX Bikes: gestoppt/);
  const r = await open.cmd(U, 'server', 'start', 'mxbikes');
  assert.strictEqual(r.ephemeral, true);
  assert.deepStrictEqual(open.calls, []);
  const closed = make({ statusPublic: false });
  assert.strictEqual((await closed.cmd(U, 'server', 'status')).ephemeral, true);
  assert.strictEqual((await closed.cmd(U, 'spieler', '', 'mxbikes')).ephemeral, true);
  const byUser = make({ statusPublic: false, allowedUsers: [U] });
  assert.match((await byUser.cmd(U, 'server', 'status')).content, /MX Bikes/);
  byUser.tick(6000);
  assert.match((await byUser.cmd(U, 'server', 'start', 'mxbikes')).content, /wird gestartet/);
  const byRole = make({ allowedRoles: [ROLE] });
  assert.strictEqual((await byRole.cmd(U2, 'server', 'start', 'mxbikes')).ephemeral, true);
  byRole.tick(6000);
  assert.match((await byRole.cmd(U2, 'server', 'start', 'mxbikes', [ROLE])).content, /wird gestartet/);
  const junk = make({ allowedUsers: ['alle', '12'], allowedRoles: ['*'] });
  assert.strictEqual((await junk.cmd('alle', 'server', 'start', 'mxbikes')).ephemeral, true);
  assert.deepStrictEqual(junk.calls, []);
});

test('Abkühlzeit pro Person und globale Grenze', async () => {
  const m = make({ allowedUsers: [U, U2] });
  assert.match((await m.cmd(U, 'server', 'status')).content, /MX Bikes/);
  assert.match((await m.cmd(U, 'server', 'status')).content, /kurz warten/);
  assert.match((await m.cmd(U2, 'server', 'status')).content, /MX Bikes/); // other person unaffected
  m.tick(6000);
  for (const g of ['mxbikes', 'minecraft', 'assetto']) { await m.cmd(U, 'server', 'start', g); m.tick(6000); }
  await m.cmd(U, 'server', 'stop', 'mxbikes'); // confirmation only, not counted
  const stop = m.calls.length;
  m.tick(6000);
  assert.strictEqual(stop, 3);
  const r = await m.b.handle({ type: 'button', user: { id: U }, roles: [], customId: `bot:stop:mxbikes:${U}` });
  assert.match(r.content, /gestoppt/); // 4th counted action still fits
  m.tick(6000);
  await m.cmd(U, 'server', 'start', 'mxbikes');
  assert.strictEqual(m.calls.length, 4, 'fifth action within a minute is refused: ' + JSON.stringify(m.calls));
});

test('Stoppen: erst Rückfrage mit Knöpfen, erst der Knopf stoppt', async () => {
  const m = make({ allowedUsers: [U, U2] });
  m.running.add('minecraft');
  const q = await m.cmd(U, 'server', 'stop', 'minecraft');
  assert.deepStrictEqual(m.calls, []);
  assert.deepStrictEqual(q.components[0].components.map(c => c.label), ['Ja, stoppen', 'Abbrechen']);
  const [yes, no] = q.components[0].components.map(c => c.custom_id);
  const press = (user, customId, roles = []) => m.b.handle({ type: 'button', user: { id: user }, roles, customId });
  assert.strictEqual((await press(U2, yes)).ephemeral, true, 'someone else may not press it');
  assert.strictEqual((await press('999999999999999999', yes)).ephemeral, true);
  assert.deepStrictEqual(m.calls, []);
  assert.match((await press(U, no)).content, /Abgebrochen/);
  assert.deepStrictEqual(m.calls, []);
  const r = await press(U, yes);
  assert.deepStrictEqual(m.calls, [['stop', 'minecraft']]);
  assert.strictEqual(r.update, true);
  assert.match(m.logs.join('\n'), new RegExp(`${U} stoppt minecraft`));
});

test('Neustart stoppt, wartet, startet; eine Aktion pro Spiel', async () => {
  const m = make({ allowedUsers: [U] });
  m.running.add('mxbikes');
  const r = await m.cmd(U, 'server', 'restart', 'mxbikes');
  assert.match(r.content, /neu gestartet/);
  await new Promise(r => setImmediate(r));
  assert.deepStrictEqual(m.calls, [['stop', 'mxbikes'], ['start', 'mxbikes']]);
  m.tick(6000);
  assert.match((await m.cmd(U, 'server', 'start', 'mxbikes')).content, /läuft schon/);
});

test('Status und Spieler: lesbar, ohne Geheimnisse, keine Erwähnungen', async () => {
  const m = make({ allowedUsers: [U], token: TOKEN });
  m.running.add('mxbikes');
  const s = await m.cmd(U, 'server', 'status');
  assert.match(s.content, /MX Bikes: läuft seit 2 Std. 5 Min., 2 Fahrer/);
  assert.match(s.content, /Minecraft: gestoppt/);
  assert.deepStrictEqual(s.allowed_mentions, { parse: [] });
  assert.doesNotMatch(s.content, /!|token|passwort|\d+\.\d+\.\d+\.\d+|[\\/]\w+/i);
  m.tick(6000);
  assert.match((await m.cmd(U, 'spieler', '', 'mxbikes')).content, /2 Fahrer: Anna, Bob\\\*/);
  m.tick(6000);
  m.running.add('minecraft');
  assert.match((await m.cmd(U, 'spieler', '', 'minecraft')).content, /keine Spielerliste/);
  m.tick(6000);
  assert.match((await m.cmd(U, 'server', 'start', '__proto__')).content, /Unbekanntes Spiel/);
});

test('Fehler beim Start: keine Interna in der Antwort, Details im Log', async () => {
  const m = make({ allowedUsers: [U] }, { startGame: async () => { throw new Error('C:\\geheim\\mxbikes.exe fehlt'); } });
  const r = await m.cmd(U, 'server', 'start', 'mxbikes');
  assert.doesNotMatch(r.content, /geheim/);
  assert.match(m.logs.join('\n'), /geheim/);
});

test('Prüfung von IDs, Token und Speichern', () => {
  assert.ok(bot.validToken(TOKEN));
  for (const t of ['', 'abc', 'a.b.c', TOKEN + 'x'.repeat(40), 'x'.repeat(60)]) assert.ok(!bot.validToken(t), t);
  assert.ok(bot.SNOWFLAKE.test(U) && !bot.SNOWFLAKE.test('1234') && !bot.SNOWFLAKE.test('12345678901234567890123'));
  bot.save({ token: TOKEN, allowedUsers: `${U}, ${U2}`, enabled: true });
  assert.deepStrictEqual(bot.config().allowedUsers, [U, U2]);
  assert.throws(() => bot.save({ allowedRoles: 'admin' }), /keine Discord-ID/);
  assert.throws(() => bot.save({ token: 'quatsch' }), /Token/);
  bot.save({ statusPublic: false });
  assert.strictEqual(bot.config().token, TOKEN, 'fehlendes Feld behält den Token');
  assert.strictEqual(bot.config().statusPublic, false);
  bot.save({ token: '', enabled: false });
  assert.strictEqual(bot.config().token, '');
});

test('Dienst: ausgeschaltet kein Verbindungsversuch, Fehler wird höchstens einmal pro Minute wiederholt, ohne discord.js kein Wiederholen', async () => {
  let n = 0, cfg = { enabled: false, token: TOKEN };
  const svc = bot.createService({ getConfig: () => cfg, retryMs: 20, log: () => {}, connect: async () => { n++; throw new Error(`kaputt ${TOKEN}`); } });
  assert.strictEqual(await svc.start(), 'aus');
  assert.strictEqual(n, 0);
  cfg = { enabled: true, token: '' };
  assert.strictEqual(await svc.start(), 'aus');
  cfg = { enabled: true, token: TOKEN };
  assert.strictEqual(await svc.start(), 'fehler');
  assert.doesNotMatch(svc.status().error, new RegExp(TOKEN.slice(10, 30)));
  await new Promise(r => setTimeout(r, 70));
  assert.ok(n >= 2, 'retries');
  await svc.stop();
  const seen = n;
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(n, seen, 'stopped: no more attempts');
  let m = 0;
  const perm = bot.createService({ getConfig: () => cfg, retryMs: 10, log: () => {}, connect: async () => { m++; throw Object.assign(new Error('x'), { permanent: true }); } });
  await perm.start(); await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(m, 1);
  const ok = bot.createService({ getConfig: () => ({ enabled: false, token: TOKEN }), log: () => {}, connect: async () => ({ destroy: async () => { ok.destroyed = true; } }) });
  assert.deepStrictEqual(await ok.test(), { ok: true, state: 'bereit', error: '' });
  assert.strictEqual(ok.destroyed, true, 'test while disabled disconnects again');
});

test('Transport ohne discord.js: deutscher Hinweis', async () => {
  if (transport.installed()) return;
  await assert.rejects(transport.connect({ token: TOKEN, onInteraction() {}, commands: [] }), e => e.permanent && /npm install discord\.js/.test(e.message));
});

test('MXB_DISCORD_BOT=0: keine Route (404); sonst wird der Token nie ausgeliefert', async () => {
  const off = await startPanel({ env: { MXB_DISCORD_BOT: '0' } });
  try {
    const cookie = await off.login();
    assert.strictEqual((await off.json('GET', '/api/discord-bot', undefined, { cookie })).status, 404);
    assert.strictEqual((await off.json('POST', '/api/discord-bot/test', {}, { cookie })).status, 404);
  } finally { await off.stop(); }
  const on = await startPanel();
  try {
    const cookie = await on.login();
    assert.strictEqual((await on.json('GET', '/api/discord-bot')).status, 401);
    let r = await on.json('POST', '/api/discord-bot', { token: TOKEN, allowedUsers: U }, { cookie });
    assert.strictEqual(r.status, 200, r.text);
    assert.ok(!r.text.includes(TOKEN.slice(8, 40)));
    assert.strictEqual(r.json().tokenSet, true);
    assert.strictEqual(r.json().tokenHint, '…' + TOKEN.slice(-4));
    assert.strictEqual(r.json().enabled, false);
    assert.strictEqual(r.json().state, 'aus');
    r = await on.json('GET', '/api/discord-bot', undefined, { cookie });
    assert.ok(!r.text.includes(TOKEN.slice(8, 40)));
    assert.deepStrictEqual(r.json().allowedUsers, [U]);
    assert.strictEqual((await on.json('POST', '/api/discord-bot', { allowedUsers: 'x' }, { cookie })).status, 400);
    assert.strictEqual((await on.json('POST', '/api/discord-bot', { token: 'zu kurz' }, { cookie })).status, 400);
    assert.ok(!on.output().includes(TOKEN.slice(8, 40)));
  } finally { await on.stop(); }
});

test('MX-Admin-Befehle: nur Erlaubte, nur bei laufendem Server, feste Befehle, geprüfte Eingaben', async () => {
  const sent = [];
  const m = make({ allowedUsers: [U] }, { admin: async (...a) => { sent.push(a); } });
  const run = (name, options) => m.b.handle({ type: 'command', user: { id: U }, roles: [], name, sub: '', options });
  const other = make({}, { admin: async () => { sent.push('nope'); } });
  other.running.add('mxbikes');
  assert.strictEqual((await other.b.handle({ type: 'command', user: { id: U }, roles: [], name: 'kick', sub: '', options: { fahrer: '7' } })).ephemeral, true);
  assert.match((await run('session', { sitzung: 'race1' })).content, /läuft nicht/);
  m.running.add('mxbikes');
  m.tick(6000); assert.match((await run('session', { sitzung: 'race1' })).content, /Session race1 wird gestartet/);
  m.tick(6000); assert.match((await run('session', { sitzung: 'evil; rm' })).content, /nicht verstanden/);
  m.tick(6000); assert.match((await run('kick', { fahrer: '12' })).content, /#12/);
  m.tick(6000); assert.match((await run('kick', { fahrer: '12 !admin' })).content, /nicht verstanden/);
  m.tick(6000); assert.match((await run('nachricht', { text: '!restart' })).content, /nicht verstanden/);
  m.tick(6000); assert.match((await run('nachricht', { text: 'Hallo\nwelt' })).content, /Nachricht gesendet/);
  assert.deepStrictEqual(sent, [['session', 'race1'], ['kick', '12'], ['message', 'Hallo welt']]);
});

test('Statuskanal: Meldungen gehen nur an den gespeicherten Kanal und nur bei bereitem Bot; ID wird geprüft', async () => {
  const sent = [];
  let cfg = { enabled: true, token: TOKEN, statusChannel: '' };
  const svc = bot.createService({ getConfig: () => cfg, log: () => {}, connect: async () => ({ send: async (ch, t) => { sent.push([ch, t]); }, destroy: async () => {} }) });
  svc.post('vor dem Start');
  await svc.start();
  svc.post('kein Kanal');
  cfg = { ...cfg, statusChannel: '123456789012345678' };
  svc.post('MX Bikes: Server gestartet');
  assert.deepStrictEqual(sent, [['123456789012345678', 'MX Bikes: Server gestartet']]);
  assert.throws(() => bot.save({ statusChannel: 'abc' }), /keine Discord-ID/);
  const { createNotifier } = require('../server/notify');
  const n = createNotifier({ get: () => ({ webhook: '', events: { start: true, stop: false }, seen: {} }) });
  const got = [];
  const off = n.listen(t => got.push(t));
  n.event('start', 'a'); n.event('stop', 'b'); off(); n.event('start', 'c');
  assert.deepStrictEqual(got, ['a']);
});

test('Statusmeldung als Karte: Titel ist das Spiel, Farbe nach Art', () => {
  const start = bot.statusMessage('MX Bikes: Server gestartet', 'start', 0).embeds[0];
  assert.deepStrictEqual([start.title, start.description, start.color], ['MX Bikes', 'Server gestartet', 0x3ba55d]);
  assert.strictEqual(bot.statusMessage('Server: a: b', 'crash').embeds[0].description, 'a: b');
  assert.strictEqual(bot.statusMessage('ohne Doppelpunkt', 'unbekannt').embeds[0].title, 'Server-Status');
});

test('Gestartet/gestoppt: nach zwei Stunden gelöscht, auch nach einem Neustart; Fehlschlag wird wiederholt', async () => {
  let st = {}, t = 0, fail = null; const removed = [];
  const conn = { send: async () => 'm1', remove: async (c, id) => { if (fail) throw fail; removed.push([c, id]); }, destroy: async () => {} };
  const make = () => bot.createExpiry({ svc: { live: () => conn }, now: () => t, getState: () => st, setState: p => { st = { ...st, ...p }; } });
  const svc = bot.createService({ getConfig: () => ({ enabled: true, token: TOKEN, statusChannel: 'c1' }), log: () => {}, connect: async () => conn });
  await svc.start();
  svc.post('MX Bikes: Server gestartet', make().add);
  await new Promise(setImmediate);
  t = 2 * 3600e3 - 1; await make().sweep();
  assert.deepEqual(removed, []);
  t++; fail = new Error('offline'); await make().sweep();
  assert.equal(st.expiring.length, 1, 'kept for the next try');
  fail = null; await make().sweep();
  assert.deepEqual(removed, [['c1', 'm1']]);
  assert.deepEqual(st.expiring, []);
  make().add('c1', 'm2'); t += 2 * 3600e3; fail = Object.assign(new Error('Unknown Message'), { code: 10008 });
  await make().sweep();
  assert.deepEqual(st.expiring, [], 'deleted by hand: not tried again');
});

test('Befehlskanäle: nur in den eingetragenen Kanälen, leer heißt überall', async () => {
  const C1 = '111111111111111111', C2 = '222222222222222222';
  const run = (cfg, channel) => {
    const m = make({ allowedUsers: [U], ...cfg });
    return m.b.handle({ type: 'command', user: { id: U }, roles: [], name: 'mxbikes', sub: 'status', options: {}, channel });
  };
  assert.match((await run({ commandChannels: [] }, C2)).content, /MX Bikes/);
  assert.match((await run({ commandChannels: [C1] }, C1)).content, /MX Bikes/);
  assert.match((await run({ commandChannels: [C1] }, C2)).content, /keine Befehle an/);
  assert.match((await run({ commandChannels: [C1] }, undefined)).content, /keine Befehle an/);
  assert.throws(() => bot.save({ commandChannels: 'abc' }), /keine Discord-ID/);
});

test('neue Befehle: adresse, panel, gratis, minecraft backup und whitelist', async () => {
  const mcCalls = [];
  const m = make({ allowedUsers: [U] }, {
    address: async id => (id === 'assetto' ? 'Assetto Corsa: 1.2.3.4:5000' : null),
    panel: async () => 'Panel läuft seit 1 Min.',
    gratis: async () => ({ games: [{ store: 'Epic', title: 'Spiel', url: 'https://x.test/a', endsAt: 1e12 }], errors: [] }),
    mc: { backup: async () => mcCalls.push('backup'), whitelist: async (a, n) => mcCalls.push([a, n]) },
  });
  const run = (user, name, sub, options = {}) => { m.tick(6000); return m.b.handle({ type: 'command', user: { id: user }, roles: [], name, sub, options }); };
  assert.match((await run('9', 'assetto', 'adresse')).content, /1\.2\.3\.4:5000/);
  assert.match((await run('9', 'mxbikes', 'adresse')).content, /noch keine öffentliche Adresse/);
  assert.match((await run('9', 'panel', 'status')).content, /Panel läuft/);
  assert.match((await run('9', 'gratis', '')).content, /Epic: Spiel/);
  assert.match((await run('9', 'minecraft', 'backup')).content, /nicht|darfst/);
  assert.deepEqual(mcCalls, []);
  assert.match((await run(U, 'minecraft', 'backup')).content, /Backup/);
  m.tick(6000);
  assert.match((await run(U, 'minecraft', 'whitelist', { aktion: 'add', name: 'Steve_1' })).content, /Whitelist/);
  m.tick(6000);
  assert.match((await run(U, 'minecraft', 'whitelist', { aktion: 'add', name: 'a b;' })).content, /nicht verstanden/);
  assert.deepEqual(mcCalls, ['backup', ['add', 'Steve_1']]);
});

test('Übersicht: neue zuerst, alte gelöscht; "Panel aus" beim Beenden', async () => {
  let st = {}; const sent = [], removed = [], edited = [];
  const conn = { send: async (c, p) => (sent.push(p), 'm' + sent.length), remove: async (c, id) => removed.push(id), edit: async (c, id, p) => edited.push([id, p]) };
  const ov = bot.createOverview({ svc: { live: () => conn }, getConfig: () => ({ statusChannel: '123456789012345678' }), games: { assetto: { name: 'Assetto Corsa' } }, status: () => ({ running: true, since: 0 }), now: () => 5000, getState: () => st, setState: p => { st = { ...st, ...p }; } });
  await ov.post(); await ov.post();
  assert.equal(sent.length, 2);
  assert.deepEqual(removed, ['m1']);
  await ov.goodbye();
  assert.equal(edited[0][0], 'm2');
  assert.match(edited[0][1].embeds[0].description, /Panel aus/);
});

test('Gratisspiele: jedes Spiel nur einmal, nur im eingestellten Kanal', async () => {
  let st = {}; const sent = [];
  const g = { key: 'epic:1:9', store: 'Epic', title: 'Spiel', url: 'https://x.test/a', endsAt: 9e12, regular: '9,99 €' };
  const fg = bot.createFreeGames({ svc: { live: () => ({ send: async (c, p) => sent.push([c, p]) }) }, getConfig: () => ({ freeGamesChannel: '123456789012345678' }), current: async () => ({ games: [g], errors: [] }), now: () => 1, getState: () => st, setState: p => { st = { ...st, ...p }; } });
  await fg.poll(); await fg.poll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].embeds[0].title, 'Spiel');
  const off = bot.createFreeGames({ svc: { live: () => ({ send: async () => sent.push(1) }) }, getConfig: () => ({ freeGamesChannel: '' }), current: async () => ({ games: [g] }) });
  await off.poll();
  assert.equal(sent.length, 1);
  assert.throws(() => bot.save({ freeGamesChannel: 'abc' }), /keine Discord-ID/);
});

test('BeamMP: kick und nachricht, nur Erlaubte, nur bei laufendem Server', async () => {
  const sent = [];
  const m = make({ allowedUsers: [U] }, { games: { beammp: { name: 'BeamMP' } }, bm: { kick: async n => { if (n !== 'Anna B') throw new Error('Dieser Spieler ist nicht online'); sent.push(['kick', n]); }, say: async t => { sent.push(['say', t]); } } });
  const run = (sub, options, user = U) => { m.tick(6000); return m.b.handle({ type: 'command', user: { id: user }, roles: [], name: 'beammp', sub, options }); };
  assert.deepStrictEqual(m.b.commands().at(-1).options.map(o => o.name).slice(-2), ['kick', 'nachricht']);
  assert.match((await run('kick', { spieler: 'Anna B' })).content, /läuft nicht/);
  m.running.add('beammp');
  assert.match((await run('kick', { spieler: 'Anna B' }, '99999999999999999')).content, /darfst du nicht/);
  assert.match((await run('kick', { spieler: 'Anna B' })).content, /Anna B wird rausgeworfen/);
  assert.match((await run('kick', { spieler: 'Anna' })).content, /nicht online/);
  m.tick(61000);
  assert.match((await run('nachricht', { text: 'Hallo\nexit' })).content, /gesendet/);
  assert.match((await run('nachricht', { text: ' ' })).content, /nicht verstanden/);
  assert.deepStrictEqual(sent, [['kick', 'Anna B'], ['say', 'Hallo exit']]);
});

test('/ping: the drivers with their ping, only for who may see the status', async () => {
  const m = make({}, { pings: async () => [{ name: 'Anna', ms: 34 }, { name: 'Ben', ms: null }] });
  const ping = () => m.b.handle({ type: 'command', user: { id: U }, roles: [], name: 'ping', sub: '', options: {} });
  assert.match((await ping()).content, /gestoppt/);
  m.running.add('assetto'); m.tick(6000);
  assert.strictEqual((await ping()).content, 'Ping Assetto Corsa:\nAnna: 34 ms\nBen: unbekannt');
  assert.strictEqual((await make({ statusPublic: false }).b.handle({ type: 'command', user: { id: U }, roles: [], name: 'ping', sub: '', options: {} })).ephemeral, true);
});

test('Beitritts-Kanal: one message per game, a new start replaces only that one, a stop says aus', async () => {
  const sent = [], edited = [], removed = [], up = new Set();
  let n = 0, st = {};
  const started = { mxbikes: 1, minecraft: 1 };
  const conn = { send: async (ch, p) => { sent.push(p.embeds[0].fields[0].value); return `m${++n}`; }, edit: async (ch, m, p) => edited.push([m, p.embeds[0].title]), remove: async (ch, m) => removed.push(m) };
  const j = bot.createJoinPosts({ svc: { live: () => conn }, getConfig: () => ({ joinChannel: U }), games: GAMES, status: id => ({ running: up.has(id), since: started[id] }),
    address: async id => ({ address: `${id}:1` }), getState: () => st, setState: p => { st = { ...st, ...p }; } });
  up.add('mxbikes'); await j.sync('mxbikes'); await j.sync('mxbikes'); // a second status event posts nothing
  up.add('minecraft'); await j.sync('minecraft');
  up.delete('mxbikes'); await j.sync('mxbikes');
  started.mxbikes = 2; up.add('mxbikes'); await j.sync('mxbikes');
  assert.deepStrictEqual(sent, ['mxbikes', 'minecraft', 'mxbikes'].map(id => '```\n' + id + ':1\n```'));
  assert.deepStrictEqual(edited, [['m1', '🏍️  MX Bikes ist gerade aus']]);
  assert.deepStrictEqual(removed, ['m1']);
  await j.goodbye();
  assert.deepStrictEqual(edited.slice(1).map(e => e[0]), ['m3', 'm2']);
  await j.sync('mxbikes'); // panel shutdown: the game still counts as running, but nothing new is posted
  assert.strictEqual(sent.length, 3);
  started.minecraft = 9; await j.sync('minecraft'); // restarted without the stop having been seen
  assert.strictEqual(sent.length, 4);
});

test('Beitritts-Kanal: the card says what to type where', () => {
  const values = c => c.fields.map(f => f.value.replace(/`|\n/g, ''));
  assert.deepStrictEqual(values(bot.joinCard('beammp', 'BeamMP', { address: 'a.ply.gg:123' })), ['a.ply.gg', '123']);
  assert.deepStrictEqual(values(bot.joinCard('mxbikes', 'MX Bikes', { address: 'a.ply.gg:5', link: 'steam://run/655500//-directconnect%201.2.3.4:5/' })), ['a.ply.gg:5', 'steam://run/655500//-directconnect%201.2.3.4:5/', '-directconnect 1.2.3.4:5']);
  assert.match(bot.joinCard('assetto', 'Assetto Corsa', { address: 'h:1', link: 'https://x/y' }).description, /\(https:\/\/x\/y\)/);
  assert.match(bot.joinCard('minecraft', 'Minecraft', {}).description, /kennt das Panel nicht/);
});

test('Beitritts-Kanal: over ZeroTier the card carries the .bat, also without the right to attach files', async () => {
  let way = 'zerotier', refuse = false, st = {}, since = 1, address = '10.0.0.1:54210';
  const posted = [];
  const post = p => { if (refuse && p.files) throw Object.assign(new Error('Missing Permissions'), { code: 50013 }); posted.push(p); return 'm1'; };
  const j = bot.createJoinPosts({ svc: { live: () => ({ send: async (c, p) => post(p), edit: async (c, m, p) => post(p), remove: async () => {} }) }, getConfig: () => ({ joinChannel: U }),
    games: GAMES, status: () => ({ running: true, since }), address: async () => ({ way, address, note: way === 'zerotier' ? 'Nur mit ZeroTier' : '' }), log: () => {}, getState: () => st, setState: p => { st = { ...st, ...p }; } });
  await j.sync('mxbikes');
  assert.strictEqual(posted[0].files[0].name, 'ZeroTier-Vorrang.bat');
  assert.match(posted[0].embeds[0].description, /ZeroTier-Vorrang\.bat\*\* unten/);
  way = 'playit'; address = 'a.ply.gg:5'; await j.sync('mxbikes'); // the way changes while running: the file goes
  assert.deepStrictEqual([posted[1].attachments, posted[1].files], [[], undefined]);
  way = 'zerotier'; address = '10.0.0.1:54210'; refuse = true; since = 2; await j.sync('mxbikes');
  assert.strictEqual(posted[2].files, undefined);
  assert.match(posted[2].embeds[0].description, /aus dem Panel/);
});

test('/beammp strecke: a list while typing, the pick switches the map and restarts a running server', async () => {
  const options = [['/levels/gridmap_v2/info.json', 'Grid Map V2'], ['/levels/utah/info.json', 'Utah'], ['/levels/small_island/info.json', 'Small Island'], ['/levels/smallgrid/info.json', 'Small Grid']];
  let value = options[0][0], running = false, restarted = 0;
  const b = bot.createBot({ games: { beammp: { name: 'BeamMP' } }, config: () => ({ allowedUsers: [U], allowedRoles: [] }), cooldownMs: 0, log: () => {}, sleep: async () => {},
    status: () => ({ running }), stopGame: async () => { running = false; }, startGame: async () => { running = true; restarted++; },
    bm: { maps: () => ({ value, options }), setMap: m => { value = m; } } });
  const ask = (type, strecke, user = U) => b.handle({ type, user: { id: user }, roles: [], name: 'beammp', sub: 'strecke', options: { strecke } });
  assert.deepStrictEqual((await ask('autocomplete', 'small')).choices.map(c => c.name), ['Small Island', 'Small Grid']);
  assert.strictEqual((await ask('autocomplete', '')).choices[0].name, 'Grid Map V2 (gewählt)');
  assert.deepStrictEqual((await ask('autocomplete', '', U2)).choices, []);
  assert.match((await ask('command', 'utah', U2)).content, /nicht/);
  assert.match((await ask('command', 'small')).content, /Mehrere/);
  assert.match((await ask('command', options[1][0])).content, /Utah.*nächsten Start/);
  assert.strictEqual(value, options[1][0]);
  running = true;
  assert.match((await ask('command', options[2][0])).content, /Small Island.*neu gestartet/);
  await new Promise(r => setImmediate(r));
  assert.deepStrictEqual([value, restarted], [options[2][0], 1]);
});

test('/mxbikes strecke: lists installed and stock tracks, puts the pick first in the rotation', async t => {
  const fs = require('fs'), path = require('path'), ini = require('../server/ini'), store = require('../server/store');
  const mx = require('../server/games/mxbikes');
  const gameDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mx-strecke-')), before = store.get().gameDir;
  store.save({ gameDir });
  t.after(() => { store.save({ gameDir: before }); fs.rmSync(gameDir, { recursive: true, force: true }); });
  const dir = path.join(store.paths.modsDir(), 'tracks', 'motocross');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'walnut.pkz'), '');
  const write = tracks => { const c = ini.defaultConfig(); ini.setRotation(c, tracks); ini.writeFile(store.paths.configPath(), c); };
  const rotation = () => ini.getRotation(ini.readFile(store.paths.configPath()));
  let running = true, starts = 0;
  const b = bot.createBot({ games: { mxbikes: { name: 'MX Bikes' } }, config: () => ({ allowedUsers: [U], allowedRoles: [] }), cooldownMs: 0, log: () => {}, sleep: async () => {},
    status: () => ({ running }), stopGame: async () => { running = false; }, startGame: async () => { running = true; starts++; }, mx: { maps: mx.trackList, setMap: mx.setTrack } });
  const ask = (type, strecke, user = U) => b.handle({ type, user: { id: user }, roles: [], name: 'mxbikes', sub: 'strecke', options: { strecke } });
  write(['Maryland']);
  assert.deepStrictEqual((await ask('autocomplete', 'wal')).choices, [{ name: 'walnut', value: 'walnut' }]);
  assert.deepStrictEqual((await ask('autocomplete', 'mary')).choices.map(c => c.name), ['Maryland (gewählt)']);
  assert.match((await ask('command', 'walnut', U2)).content, /nicht/);
  assert.match((await ask('command', 'Maryland')).content, /schon gewählt/);
  assert.match((await ask('command', 'walnut')).content, /walnut.*neu gestartet/);
  await new Promise(r => setImmediate(r));
  assert.deepStrictEqual([rotation(), starts], [['walnut', 'Maryland'], 1]);
  running = false;
  assert.match((await ask('command', 'Maryland')).content, /nächsten Start/); // turns the rotation, nothing is lost
  assert.deepStrictEqual(rotation(), ['Maryland', 'walnut']);
  write(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']);
  assert.match((await ask('command', 'walnut')).content, /j fällt dafür aus der Rotation/);
  assert.deepStrictEqual(rotation(), ['walnut', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
});

test('Beitritts-Kanal: Assetto shows the HTTP port Content Manager asks for', () => {
  const ac = require('../server/games/assetto');
  const shown = bot.cardAddress('assetto', ac, 'h.example:9600');
  assert.notStrictEqual(shown, 'h.example:9600');
  assert.ok(ac.connectHint('h.example:9600').includes(shown), 'same address as on the panel page');
  assert.strictEqual(bot.cardAddress('minecraft', ac, 'h.example:25565'), 'h.example:25565');
});
