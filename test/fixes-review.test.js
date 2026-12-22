// Fixes from the code review: Discord transport against a fake discord.js, redirect with a broken Location.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const Module = require('module');
const { safeGet } = require('../server/safeget');

test('safeGet: a broken Location header is a rejection, not an uncaught exception', async () => {
  const srv = http.createServer((req, res) => { res.writeHead(302, { Location: 'http://[x' }); res.end(); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try { await assert.rejects(safeGet(`http://127.0.0.1:${srv.address().port}/`, { allowPrivate: true }), /Weiterleitungs-Link/); } finally { srv.close(); }
});

function fakeDjs(opts = {}) {
  const made = [];
  class Client {
    constructor() { this.h = {}; this.destroyed = false; this.user = { id: '1' }; made.push(this); }
    on(e, f) { this.h[e] = f; } once(e, f) { this.h[e] = f; }
    async login() { if (opts.loginError) throw opts.loginError; setImmediate(() => this.h.ready?.()); }
    async destroy() { this.destroyed = true; }
  }
  class REST { setToken() { return this; } async put() { if (opts.putError) throw opts.putError; } }
  return { made, mod: { Client, REST, GatewayIntentBits: { Guilds: 1 }, Routes: { applicationCommands: () => '/x' } } };
}
function withFake(mod, fn) {
  const orig = Module._load;
  Module._load = function (req, ...a) { return req === 'discord.js' ? mod : orig.call(this, req, ...a); };
  return fn().finally(() => { Module._load = orig; });
}

test('discord-transport: a failure after login destroys the client and a bad token is permanent', async () => {
  const { connect } = require('../server/discord-transport');
  const f = fakeDjs({ putError: new Error('429') });
  await withFake(f.mod, () => assert.rejects(connect({ token: 't', onInteraction() {}, commands: [] }), /429/));
  assert.ok(f.made[0].destroyed);
  const g = fakeDjs({ loginError: Object.assign(new Error('An invalid token was provided.'), { code: 'TokenInvalid' }) });
  await withFake(g.mod, () => assert.rejects(connect({ token: 't', onInteraction() {}, commands: [] }), e => e.permanent === true));
});

test('discord-transport: error listener stays, slow commands are deferred, long text is cut, commands get no DM', async () => {
  const { connect } = require('../server/discord-transport');
  const f = fakeDjs();
  let put;
  f.mod.REST = class { setToken() { return this; } async put(_, o) { put = o.body; } };
  await withFake(f.mod, async () => {
    await connect({ token: 't', onInteraction: () => new Promise(r => setTimeout(() => r({ content: 'x'.repeat(5000) }), 2300)), commands: [{ name: 'a' }] });
    const c = f.made[0];
    assert.strictEqual(put[0].dm_permission, false);
    assert.doesNotThrow(() => c.h.error(new Error('gateway'))); // handler exists after ready
    const calls = [];
    const i = { isChatInputCommand: () => true, isButton: () => false, user: {}, commandName: 'a', channelId: 'c', deferred: false,
      deferReply: async () => { calls.push('defer'); }, editReply: async b => { calls.push('edit:' + b.content.length); }, reply: async () => calls.push('reply') };
    await c.h.interactionCreate(i);
    assert.deepStrictEqual(calls, ['defer', 'edit:1990']);
  });
});
