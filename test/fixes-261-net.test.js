// 2.6.1 review, network part: join card, bot commands, playit, install scripts. Fakes only, no Discord and no playit.
const fs = require('fs');
const path = require('path');
const http = require('http');
const Module = require('module');
const test = require('node:test');
const assert = require('node:assert');
process.env.MXB_DATA = require('./tmp')('mxbs-net-');
const bot = require('../server/discord-bot');
const playit = require('../server/playit');
const { createNotifier } = require('../server/notify');

const U = '123456789012345678';
const wait = ms => new Promise(r => setTimeout(r, ms));
const mem = () => { let st = {}; return { getState: () => st, setState: p => { st = { ...st, ...p }; } }; };
const root = path.join(__dirname, '..');

test('Discord restart waits longer than Minecraft needs to stop', async () => {
  let running = true, left = 55, started = 0;
  const b = bot.createBot({ games: { minecraft: { name: 'MC' } }, startGame: async () => { started++; }, stopGame: async () => {}, status: () => ({ running }),
    config: () => ({ allowedUsers: [U] }), sleep: async () => { if (--left <= 0) running = false; }, log() {} });
  await b.handle({ type: 'command', name: 'minecraft', sub: 'restart', user: { id: U }, roles: [] });
  await wait(50);
  assert.equal(started, 1);
});

test('join card: follows a changed address, retries a failed "off", goes off with the channel cleared', async () => {
  const sent = [], edited = [];
  let up = true, info = null, ch = U, fail = false;
  const s = mem();
  const conn = { send: async () => { sent.push(1); return 'm'; }, edit: async (c, m, p) => { if (fail) throw new Error('503'); edited.push(p.embeds[0]); } };
  const j = bot.createJoinPosts({ svc: { live: () => conn }, getConfig: () => ({ joinChannel: ch }), games: { minecraft: { name: 'MC' } },
    status: () => ({ running: up, since: 1 }), address: async () => info, log() {}, ...s });
  await j.sync('minecraft');
  info = { address: 'a.ply.gg:1' }; await j.sync('minecraft'); await j.sync('minecraft');
  assert.equal(sent.length, 1);
  assert.equal(edited.length, 1);
  assert.match(edited[0].fields[0].value, /a\.ply\.gg:1/);
  info = null; await j.sync('minecraft'); // a failed lookup keeps the card
  assert.equal(edited.length, 1);
  ch = ''; up = false; fail = true; await j.sync('minecraft');
  assert.equal(s.getState().joinPosts.minecraft.up, true);
  fail = false; await j.sync('minecraft');
  assert.match(edited.at(-1).title, /gerade aus/);
});

test('join card: a lasting Discord error is logged once', async () => {
  const lines = [];
  const j = bot.createJoinPosts({ svc: { live: () => ({ send: async () => { throw new Error('Missing Permissions'); } }) }, getConfig: () => ({ joinChannel: U }),
    games: { minecraft: { name: 'MC' } }, status: () => ({ running: true, since: 1 }), address: async () => null, log: m => lines.push(m), ...mem() });
  for (let i = 0; i < 3; i++) await j.sync('minecraft');
  assert.equal(lines.length, 1);
});

test('MX card does not blame the password for every missing link', () => {
  assert.match(bot.joinCard('mxbikes', 'MX', { address: 'h:1' }).description, /gerade nicht erstellen/);
});

test('bot test button keeps the error when the bot is switched off', async () => {
  const svc = bot.createService({ connect: async () => { throw Object.assign(new Error('falscher Token'), { permanent: true }); }, getConfig: () => ({ enabled: false, token: 'x' }), log() {} });
  assert.equal((await svc.test()).error, 'falscher Token');
});

test('one refused free game does not block the others', async () => {
  const posted = [];
  const free = bot.createFreeGames({ svc: { live: () => ({ send: async (c, p) => { if (p.embeds[0].title === 'bad') throw new Error('Invalid Form Body'); posted.push(p.embeds[0].title); } }) },
    getConfig: () => ({ freeGamesChannel: U }), current: async () => ({ games: [{ key: '1', title: 'bad' }, { key: '2', title: 'good' }] }), log() {}, ...mem() });
  await free.poll();
  assert.deepStrictEqual(posted, ['good']);
});

test('two backups failing at once are both remembered', async () => {
  const s = mem();
  const rep = bot.createReports({ svc: { live: () => ({ send: async () => {} }) }, getConfig: () => ({ resultsChannel: U }), ...s });
  await Promise.all(['a', 'b'].map(game => rep.backup({ kind: 'failed', reason: 'auto', game, error: 'x' })));
  assert.deepStrictEqual(Object.keys(s.getState().backupFailDay).sort(), ['a', 'b']);
});

test('update message reaches a panel with the bot only; nothing is marked as seen while nobody listens', () => {
  const got = [];
  let online = false;
  const n = createNotifier({ get: () => ({ webhook: '', events: { update: true }, seen: {} }) });
  n.listen(t => got.push(t), () => online);
  const g = { name: 'MC', updateHint: () => ({ newer: true, latest: '2', have: '1' }) };
  n.updateCheck('mc', g);
  assert.equal(got.length, 0);
  online = true; n.updateCheck('mc', g);
  assert.equal(got.length, 1);
});

test('a slow private answer does not become visible to everyone', async () => {
  const calls = [], on = {};
  class Client { on(e, f) { on[e] = f; } once(e, f) { if (e === 'ready') f(); } async login() {} async destroy() {} user = { id: '1' }; }
  const fake = { Client, GatewayIntentBits: {}, REST: class { setToken() { return this; } async put() {} }, Routes: { applicationCommands() {} } };
  const load = Module._load;
  Module._load = (request, ...a) => (request === 'discord.js' ? fake : load.call(Module, request, ...a));
  try {
    await require('../server/discord-transport').connect({ token: 't', commands: [], onInteraction: async () => { await wait(2100); return { content: 'nein', ephemeral: true }; } });
    await on.interactionCreate({ isChatInputCommand: () => true, isButton: () => false, deferReply: async () => calls.push('defer'),
      deleteReply: async () => calls.push('delete'), followUp: async b => calls.push(`followUp ${b.flags}`), editReply: async () => calls.push('edit') });
  } finally { Module._load = load; }
  assert.deepStrictEqual(calls, ['defer', 'delete', 'followUp 64']);
});

test('playit: two list calls make one tunnel, a tunnel removed meanwhile stays removed; a restart that dies is retried', async t => {
  let tunnels = [], n = 0, slow = {};
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', async () => {
      const b = JSON.parse(body);
      await wait(slow[req.url] || 5);
      let data = {};
      if (req.url === '/v1/agents/rundata') data = { agent_id: 'a', tunnels, pending: [] };
      if (req.url === '/tunnels/create') tunnels.push({ id: `t${++n}`, name: b.name, display_address: `x.ply.gg:${1000 + n}`, agent_config: { fields: [{ name: 'local_port', value: String(b.origin.data.local_port) }] } });
      if (req.url === '/tunnels/delete') tunnels = tunnels.filter(x => x.id !== b.tunnel_id);
      res.end(JSON.stringify({ status: 'success', data }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const dir = path.join(process.env.MXB_DATA, 'playit');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'playit.toml'), 'secret_key = "abc123"\n');
  Object.assign(playit.cfg, { api: `http://127.0.0.1:${srv.address().port}`, pollMs: 5 });

  await playit.customAdd({ name: 'map', proto: 'tcp', port: 8100 });
  tunnels = [];
  await Promise.all([playit.tunnelList(), playit.tunnelList()]);
  assert.equal(tunnels.length, 1);

  slow = { '/v1/agents/rundata': 60 };
  const listing = playit.tunnelList();
  await wait(10);
  slow = {};
  await playit.customRemove('map');
  await listing;
  await playit.tunnelList();
  assert.equal(tunnels.length, 0);

  // agent: runs while the flag file exists at launch, else it ends at once
  const flag = path.join(dir, 'ok'), stub = path.join(dir, 'stub.js');
  fs.writeFileSync(flag, '');
  fs.writeFileSync(stub, `if (require('fs').existsSync(${JSON.stringify(flag)})) setTimeout(() => process.exit(1), 900); else process.exit(1);`);
  let launches = 0;
  playit.agent.events.on('status', s => { if (s.running) launches++; });
  Object.assign(playit.cfg, { command: [process.execPath, [stub]], startCheckMs: 500, restartMs: 50 });
  await playit.startAgent();
  fs.rmSync(flag);
  for (let i = 0; i < 200 && !/3-mal/.test(playit.status().agentError); i++) await wait(50);
  assert.equal(launches, 4);
});

test('install scripts: password not in the sudo command line, ufw asked in English', { skip: require('child_process').spawnSync('bash', ['--version']).status !== 0 && 'bash missing' }, () => {
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const line = read('install.sh').split('\n').find(l => l.includes('PANEL_PASSWORD="$PW"'));
  const out = require('child_process').spawnSync('bash', ['-c', `sudo() { echo "sudo $*"; }; runuser() { echo "runuser $* env=$PANEL_PASSWORD"; }; RUN_USER=u APP_DIR=/a PW=geheim123; ${line}`], { encoding: 'utf8' }).stdout;
  assert.match(out, /^runuser -u u .*env=geheim123/s);
  assert.equal(out.match(/geheim123/g).length, 1); // only the environment, no argument
  for (const f of ['install.sh', 'uninstall.sh']) assert.doesNotMatch(read(f), /(?<!LANGUAGE= LC_ALL=C )ufw status/, f);
});
