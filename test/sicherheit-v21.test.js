// V2.1 security re-check (docs/sicherheit.md): every /api route needs the login, mutating routes refuse other origins,
// no GET answer (or stderr) ever carries a planted secret, the Discord bot routes do not exist without the switch.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startPanel } = require('./panel-harness');

const SERVER = path.join(__dirname, '..', 'server');
const ROUTES = [];
for (const f of fs.readdirSync(SERVER).filter(x => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(SERVER, f), 'utf8');
  for (const m of src.matchAll(/app\.(get|post|put|delete)\(\s*'(\/api\/[^']*)'/g)) ROUTES.push({ method: m[1].toUpperCase(), path: m[2], file: f });
}
const fill = p => p.replace(/:id/g, 'minecraft').replace(/:\w+/g, 'x');
const PUBLIC = new Set(['POST /api/login', 'POST /api/logout', 'GET /api/me']);
const BOT = /^\/api\/discord-bot/;
// would reach real third parties (GitHub, playit.gg, Modrinth/Fabric): never from a test
const NETWORK = /^\/api\/(update|playit\/(ping|tunnels)|g\/:id\/(search|version|check))/;

const TOKEN = 'SECRETBOTTOKENPART01XYZ.Gxyz12.SECRETBOTTOKENPART3ABCDEFGHIJKLMNOPQRST';
const WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/SECRETWEBHOOKTOKENabcdefghijkl';
const PLAYIT = 'deadbeefdeadbeefdeadbeefcafe0123';
const SECRETS = ['SECRETBOTTOKENPART01XYZ', 'SECRETBOTTOKENPART3', 'SECRETWEBHOOKTOKEN', PLAYIT];

function plant(data) {
  const f = path.join(data, 'panel.json');
  const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  p.notify = { webhook: WEBHOOK, events: {} };
  p.discordBot = { enabled: false, token: TOKEN, allowedUsers: ['123456789012345678'], allowedRoles: [] };
  fs.writeFileSync(f, JSON.stringify(p));
  fs.mkdirSync(path.join(data, 'playit'), { recursive: true });
  fs.writeFileSync(path.join(data, 'playit', 'playit.toml'), `secret_key = "${PLAYIT}"\n`);
}

test('route list is found', () => assert.ok(ROUTES.length > 80, String(ROUTES.length)));

for (const bot of [false, true]) {
  test(`api: login needed everywhere, other origins refused, no secret in any GET (bot ${bot ? 'on' : 'off'})`, async () => {
    const p = await startPanel({ env: bot ? { MXB_DISCORD_BOT: '1' } : {}, setup: plant });
    try {
      const cookie = await p.login();
      const hdr = { 'Content-Type': 'application/json' };
      for (const r of ROUTES) {
        const key = `${r.method} ${r.path}`;
        const url = fill(r.path);
        if (PUBLIC.has(key)) continue;
        if (r.path === '/api/events') { assert.equal((await p.request('GET', url)).status, 401); continue; }
        const body = r.method === 'GET' ? undefined : '{}';
        // 1. without the login
        const anon = await p.request(r.method, url, { headers: hdr, body });
        const expected = 401; // the auth gate sits before every route, existing or not
        assert.equal(anon.status, expected, `${key} without login: ${anon.status}`);
        // 2. with the login but from another site
        if (r.method !== 'GET' && !/update\/run|playit\/reset/.test(r.path)) {
          for (const h of [{ 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://evil.example' }]) {
            const x = await p.request(r.method, url, { cookie, headers: { ...hdr, ...h }, body });
            assert.equal(x.status, 403, `${key} with ${Object.keys(h)[0]}: ${x.status}`);
          }
          const t = await p.request(r.method, url, { cookie, headers: { 'Content-Type': 'text/plain' }, body: 'x' });
          assert.ok(t.status === 415 || r.path.includes('/upload') || (r.method === 'PUT' && /\/(import|files)$/.test(r.path)), `${key} text/plain: ${t.status}`);
        }
        // 3. secrets in answers
        if (r.method === 'GET' && !NETWORK.test(r.path) && !/backups\/:name|results\/file|\/api\/mxb\/:kind/.test(r.path)) {
          const ok = await p.request('GET', url, { cookie });
          for (const s of SECRETS) assert.ok(!ok.text.includes(s), `${key} leaks a secret`);
          assert.ok(!ok.text.includes('passwordHash') && !/\$2[aby]\$|scrypt/i.test(ok.text), `${key} leaks the hash`);
        }
      }
      // bot routes: absent (404) without the switch, present with it
      const g = await p.request('GET', '/api/discord-bot', { cookie });
      assert.equal(g.status, bot ? 200 : 404);
      if (bot) {
        assert.equal(g.json().tokenSet, true);
        assert.ok(!g.text.includes('SECRETBOTTOKEN'));
        const set = await p.json('POST', '/api/discord-bot', { statusPublic: false }, { cookie });
        assert.ok(!set.text.includes('SECRETBOTTOKEN'));
      }
      // the session token and the cookie never appear in the log
      const c = cookie.split('=')[1];
      for (const s of [...SECRETS, c]) assert.ok(!p.output().includes(s), 'secret on stderr');
      const mode = fs.statSync(path.join(p.data, 'panel.json')).mode & 0o777;
      if (process.platform !== 'win32') assert.equal(mode, 0o600);
    } finally { await p.stop(); }
  });
}

// ---- world page: hostile level.dat and console command construction ----
test('NBT reader: hostile files end in an error, not in a crash or a hang', () => {
  const zlib = require('zlib');
  process.env.MXB_DATA = process.env.MXB_DATA || fs.mkdtempSync(path.join(require('os').tmpdir(), 'mxbp-v21-'));
  const { parseNbt } = require('../server/games/mc-settings');
  const i32 = n => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
  const head = Buffer.from([10, 0, 0]);
  const deepLists = n => Buffer.concat([head, Buffer.from([9, 0, 1, 'a'.charCodeAt(0)]), ...Array.from({ length: n }, () => Buffer.concat([Buffer.from([9]), i32(1)])), Buffer.from([0])]);
  const deepComps = n => Buffer.concat([head, ...Array.from({ length: n }, () => Buffer.from([10, 0, 1, 97])), Buffer.alloc(n + 1)]);
  assert.throws(() => parseNbt(deepLists(100000)), /NBT/);
  assert.throws(() => parseNbt(deepComps(100000)), /NBT/);
  const hugeList = Buffer.concat([head, Buffer.from([9, 0, 1, 97, 8]), i32(2 ** 31 - 1)]);
  assert.throws(() => parseNbt(hugeList), /NBT/);
  assert.throws(() => parseNbt(Buffer.concat([head, Buffer.from([7, 0, 1, 97]), i32(2 ** 31 - 1)])), /NBT/);
  assert.throws(() => parseNbt(Buffer.concat([head, Buffer.from([7, 0, 1, 97]), i32(-5)])), /NBT/);
  assert.throws(() => parseNbt(zlib.gzipSync(Buffer.alloc(200 << 20))), /./); // gzip bomb: capped at 64 MB
});

test('world page: a datapack name from the file cannot become a console command', () => {
  const zlib = require('zlib');
  const fs2 = require('fs'), p2 = require('path'), os2 = require('os');
  const data = fs2.mkdtempSync(p2.join(os2.tmpdir(), 'mxbp-v21w-'));
  const S = s => { const b = Buffer.from(s); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
  const tag = (t, name, payload) => Buffer.concat([Buffer.from([t]), S(name), payload]);
  const i32 = n => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
  const comp = (name, ...k) => tag(10, name, Buffer.concat([...k, Buffer.from([0])]));
  const strList = (name, a) => tag(9, name, Buffer.concat([Buffer.from([8]), i32(a.length), ...a.map(S)]));
  const evil = ['x" run say hi', 'a\nstop', 'file/ok', 'back\\slash', 'ü', 'a\u0000b'];
  const dir = p2.join(data, 'server');
  fs2.mkdirSync(p2.join(dir, 'world'), { recursive: true });
  fs2.writeFileSync(p2.join(dir, 'world', 'level.dat'), zlib.gzipSync(comp('', comp('Data', comp('DataPacks', strList('Enabled', evil), strList('Disabled', []))))));
  const written = [];
  const EventEmitter = require('events');
  const w = require('../server/games/mc-settings').create({
    serverDir: () => dir, readProps: () => 'level-name=world\n', parseProps: () => ({ 'level-name': 'world' }), patchProps: () => '', propsFile: () => p2.join(dir, 'server.properties'),
    proc: { events: new EventEmitter(), status: () => ({ running: true }), write: c => written.push(c) }, state: () => ({ mcVersion: '26.1' }),
  });
  for (const name of evil.filter(n => n !== 'file/ok')) assert.throws(() => w.save({ datapack: { name, enable: false } }), /Datapack/, JSON.stringify(name));
  w.save({ datapack: { name: 'file/ok', enable: false } });
  assert.deepEqual(written, ['datapack disable "file/ok"']);
  for (const bad of [JSON.parse('{"__proto__":true}'), { 'keep_inventory\nstop': true }, { keep_inventory: 'true\nstop' }, { random_tick_speed: '3 4' }, { random_tick_speed: -1 }])
    assert.throws(() => w.save({ rules: bad }), /./, JSON.stringify(bad));
  assert.throws(() => w.save({ props: { motd: 'x', 'level-seed': 'x' } }), /Unbekannt/);
  assert.deepEqual(written, ['datapack disable "file/ok"']);
});
