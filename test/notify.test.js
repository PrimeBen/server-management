const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const EventEmitter = require('events');

process.env.MXB_DATA = require('./tmp')('mxbp-nt-');
const notify = require('../server/notify');
const supervisor = require('../server/supervisor');

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789';
const URL_OK = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;

// local stand-in for Discord: records bodies, answers with the next status of `script`
async function fakeDiscord(script = []) {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      got.push(JSON.parse(b));
      const st = script.shift() ?? 204;
      res.writeHead(st, { 'Content-Type': 'application/json' });
      res.end(st === 429 ? '{"retry_after":0.01}' : '');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  srv.unref(); // a failing test never reaches close(): the run must end with the error, not hang
  const base = `http://127.0.0.1:${srv.address().port}/hook`;
  return { got, base, close: () => srv.close() };
}
const make = (d, over = {}) => notify.createNotifier({
  get: () => ({ webhook: URL_OK, events: { ...notify.EVENTS }, seen: {} }),
  fetchFn: (u, o) => fetch(d.base, o), gapMs: 5, log: () => {}, ...over,
});
const fakeGame = (name = 'Spiel') => {
  const g = { name, stopped: false, running: false, proc: { events: new EventEmitter() } };
  g.proc.status = () => ({ running: g.running });
  g.proc.wasStopped = () => g.stopped;
  g.set = r => { g.running = r; g.proc.events.emit('status', { running: r }); };
  return g;
};

test('webhook URL: only Discord hosts over https', () => {
  const ok = [URL_OK, `https://ptb.discord.com/api/webhooks/12345678/${TOKEN}`, `https://canary.discordapp.com/api/webhooks/12345678/${TOKEN}`, `https://discordapp.com/api/webhooks/12345678/${TOKEN}`];
  for (const u of ok) assert.ok(notify.valid(u), u);
  const bad = [`http://discord.com/api/webhooks/12345678/${TOKEN}`, `https://discord.com.evil.com/api/webhooks/12345678/${TOKEN}`,
    `https://discord.com@evil.com/api/webhooks/12345678/${TOKEN}`, `https://evil.com/api/webhooks/12345678/${TOKEN}`,
    `https://evil.com/https://discord.com/api/webhooks/12345678/${TOKEN}`, `https://user:pw@discord.com/api/webhooks/12345678/${TOKEN}`,
    `https://discord.com/api/webhooks/12345678/${TOKEN}/../x`, `https://discord.com/api/webhooks/12345678/${TOKEN}?x=1`, `https://localhost/api/webhooks/1/x`, '', null, 5];
  for (const u of bad) assert.ok(!notify.valid(u), String(u));
});

test('save and view: the URL never comes back, empty removes, missing keeps', () => {
  assert.deepEqual(notify.view().set, false);
  assert.throws(() => notify.save({ webhook: 'http://x' }), /Discord/);
  let v = notify.save({ webhook: URL_OK, events: { join: true, start: false } });
  assert.equal(v.set, true);
  assert.equal(v.hint, '…6789');
  assert.ok(!JSON.stringify(v).includes(TOKEN));
  assert.equal(v.events.join, true);
  assert.equal(v.events.start, false);
  assert.equal(notify.save({ events: { stop: false } }).set, true); // no webhook field: kept
  assert.equal(notify.save({ webhook: '' }).set, false);
});

test('clean: mentions, markdown, line breaks, length', () => {
  const c = notify.clean('@everyone <@123> **fett** _x_ `c`\nzwei');
  assert.ok(!/@(?!\u200b)/.test(c) && !/\n/.test(c));
  assert.ok(c.includes('\\*\\*fett\\*\\*'));
  assert.ok(notify.clean('x'.repeat(500)).length <= 40);
});

test('delivery: body format, content cap, redirect:error, no send without webhook', async () => {
  const d = await fakeDiscord();
  let opts;
  const n = make(d, { fetchFn: (u, o) => { opts = o; return fetch(d.base, o); } });
  n.event('start', 'x'.repeat(1000));
  await n.idle();
  assert.equal(opts.redirect, 'error');
  assert.deepEqual(d.got[0].allowed_mentions, { parse: [] });
  assert.equal(d.got[0].username, 'Server Management');
  assert.ok(d.got[0].content.length <= 300);
  const off = make(d, { get: () => ({ webhook: '', events: { start: true } }) });
  off.event('start', 'nichts');
  await off.idle();
  const disabled = make(d);
  disabled.event('join', 'aus');
  await disabled.idle();
  assert.equal(d.got.length, 1);
  d.close();
});

test('wiring: start, stop and crash of a game', async () => {
  const d = await fakeDiscord();
  const n = make(d), g = fakeGame('MX Bikes');
  n.wire({ mxbikes: g }, { restartOn: () => false });
  g.set(true); g.stopped = true; g.set(false);
  g.stopped = false; g.set(true); g.set(false); // not asked for, no supervisor
  await n.idle();
  assert.deepEqual(d.got.map(x => x.content), ['MX Bikes: Server gestartet', 'MX Bikes: Server gestoppt', 'MX Bikes: Server gestartet', 'MX Bikes: Server ist abgestürzt']);
  d.close();
});

test('supervisor reports restart attempt and give-up', async () => {
  const d = await fakeDiscord();
  const n = make(d), g = fakeGame('Minecraft');
  const hooks = n.wire({ minecraft: g }, { restartOn: () => true });
  supervisor.set('minecraft', { restart: true });
  supervisor.watch({ minecraft: { events: g.proc.events, status: g.proc.status, wasStopped: g.proc.wasStopped, start() {}, push() {} } }, { restartDelay: 1, bootDelay: 1, onCrash: hooks.crash });
  for (let i = 0; i < 4; i++) { g.running = true; g.set(false); }
  await n.idle();
  const texts = d.got.map(x => x.content).filter(t => /abgestürzt/.test(t));
  assert.deepEqual(texts, ['Minecraft: Server ist abgestürzt und wird neu gestartet (Versuch 1 von 3)', 'Minecraft: Server ist abgestürzt und wird neu gestartet (Versuch 2 von 3)',
    'Minecraft: Server ist abgestürzt und wird neu gestartet (Versuch 3 von 3)', 'Minecraft: Server ist 3-mal in 10 Minuten abgestürzt, kein automatischer Neustart mehr']);
  d.close();
});

test('join and leave from the live rider list (MX Bikes), baseline stays quiet', async () => {
  const d = await fakeDiscord();
  const n = make(d, { get: () => ({ webhook: URL_OK, events: { join: true } }) });
  const g = fakeGame('MX Bikes');
  let riders = { 1: { num: '1', name: 'Anna' } };
  g.liveState = () => ({ connected: true, riders });
  const realNow = Date.now; let t = realNow();
  Date.now = () => t;
  try {
    n.wire({ mxbikes: g });
    g.proc.events.emit('live');
    t += 6000;
    riders = { 1: riders[1], 2: { num: '2', name: '@everyone *Max*' } };
    g.proc.events.emit('live');
    delete riders[1];
    g.proc.events.emit('live');
    await n.idle();
  } finally { Date.now = realNow; }
  assert.equal(d.got.length, 2);
  assert.match(d.got[0].content, /^MX Bikes: @\u200beveryone \\\*Max\\\* ist beigetreten \(2 Fahrer\)$/);
  assert.match(d.got[1].content, /Anna hat den Server verlassen \(1 Fahrer\)/);
  d.close();
});

test('429: retry once after retry_after, then drop; failures do not throw', async () => {
  const d = await fakeDiscord([429, 204, 429, 429]);
  const logs = [];
  const n = make(d, { log: m => logs.push(m) });
  n.event('start', 'eins');
  n.event('start', 'zwei');
  await n.idle();
  assert.equal(d.got.length, 4); // eins: 429 + retry ok; zwei: 429 + 429 -> dropped
  assert.equal(logs.length, 1);
  assert.match(logs[0], /HTTP 429/);
  d.close();
  const dead = make(d, { fetchFn: () => Promise.reject(Object.assign(new Error('fetch failed https://discord.com/api/webhooks/1/secret'), { cause: { code: 'ECONNREFUSED' } })), log: m => logs.push(m) });
  assert.doesNotThrow(() => dead.event('crash', 'x'));
  await dead.idle();
  assert.match(logs[1], /ECONNREFUSED/);
  assert.ok(!logs.join().includes('secret'));
  await assert.rejects(() => dead.test(URL_OK), /nicht erreichbar/);
});

test('coalescing: more than 10 queued become one message, rate limited', async () => {
  const d = await fakeDiscord();
  const n = make(d, { gapMs: 2 });
  for (let i = 0; i < 25; i++) n.event('start', `m${i}`);
  await n.idle();
  assert.equal(d.got[0].content, 'm0');
  assert.match(d.got[1].content, /^Mehrere Ereignisse \(24\)/);
  assert.equal(d.got.length, 2);
  d.close();
});

test('update hint: once per version and game', async () => {
  const d = await fakeDiscord();
  notify.save({ webhook: URL_OK, events: { update: true } }); // the store-backed config remembers the version
  const n = make(d, { get: undefined });
  const g = { name: 'Minecraft', updateHint: () => ({ newer: true, latest: '1.22', have: '1.21' }) };
  n.updateCheck('minecraft', g);
  n.updateCheck('minecraft', g);
  await n.idle();
  assert.equal(d.got.length, 1);
  assert.match(d.got[0].content, /Neue Version verfügbar \(1\.22, installiert: 1\.21\)/);
  d.close();
});

test('playit problems: each message once, also when the error comes and goes', async () => {
  const d = await fakeDiscord();
  const n = make(d, { get: () => ({ webhook: URL_OK, events: { ...notify.EVENTS, playit: true }, seen: {} }) });
  const got = [];
  n.listen(text => got.push(text));
  let state = {};
  const playit = { events: new EventEmitter(), status: () => state };
  n.wire({}, { playit });
  for (const s of [{ agentError: 'x' }, {}, { agentError: 'y' }, { problem: 'Tunnel fehlt.' }, {}, { problem: 'Tunnel fehlt.' }]) { state = s; playit.events.emit('change'); }
  await n.idle();
  assert.deepEqual(got, ['playit: Der Tunnel-Agent hat ein Problem, Details stehen im Panel', 'Erreichbarkeit: Tunnel fehlt.']);
  d.close();
});
