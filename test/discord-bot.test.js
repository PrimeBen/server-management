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
  assert.deepStrictEqual(cmds.map(c => c.name), ['server', 'mxbikes', 'minecraft', 'assetto']);
  const subs = n => cmds.find(c => c.name === n).options.map(o => o.name);
  assert.deepStrictEqual(subs('minecraft'), ['status', 'start', 'stop', 'restart', 'spieler']);
  assert.deepStrictEqual(subs('mxbikes'), ['status', 'start', 'stop', 'restart', 'spieler', 'session', 'kick', 'nachricht']);
  assert.deepStrictEqual(subs('assetto'), ['status', 'start', 'stop', 'restart', 'spieler', 'runden']);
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
