// Bugs found in the review of 2.6.0.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = require('./tmp');
process.env.MXB_DATA = tmp('mxbp-f260-');
const files = require('../server/files');
const bot = require('../server/discord-bot');
const { normalize } = require('../server/discord-transport');
const { startPanel } = require('./panel-harness');

const put = (root, rel, data = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

test('routes: Exaroton import takes over the server files; MX Bikes join file is not "unknown game"', async t => {
  const p = await startPanel();
  t.after(p.stop);
  const cookie = await p.login();
  const src = tmp('mxbp-f260-src-');
  put(src, 'server.properties', 'motd=hi\n'); put(src, 'whitelist.json', '[{"name":"a"}]');
  const zip = path.join(tmp('mxbp-f260-zip-'), 'i.zip');
  execFileSync(files.TAR, ['--format', 'zip', '-cf', zip, '-C', src, '.']);
  const up = await p.request('PUT', '/api/g/minecraft/import?name=i.zip', { cookie, body: fs.readFileSync(zip), headers: { 'Content-Type': 'application/octet-stream' } });
  assert.strictEqual(up.status, 200, up.text);
  const done = await p.json('POST', '/api/g/minecraft/import/apply', { server: true }, { cookie });
  assert.strictEqual(done.status, 200, done.text);
  assert.deepStrictEqual(done.json().server.sort(), ['server.properties', 'whitelist.json']);
  const join = await p.request('GET', '/api/g/mxbikes/join-file', { cookie });
  assert.match(join.text, /öffentliche Adresse/); // no tunnel here: the game's own message
});

test('discord: every option a command declares reaches the bot', () => {
  const b = bot.createBot({ games: { mxbikes: { name: 'M' }, minecraft: { name: 'C' }, assetto: { name: 'A' }, beammp: { name: 'B' } }, config: () => ({}) });
  const names = b.commands().flatMap(c => (c.options || []).flatMap(s => s.options || [])).map(o => o.name);
  assert.ok(names.includes('spieler'));
  const seen = normalize({ options: { getString: n => `v-${n}` } }).options;
  for (const n of names) assert.strictEqual(seen[n], `v-${n}`, n);
});

test('mods: a pack with only new paints keeps the rest of the bike folder', () => {
  for (const rel of ['bikes/KTM/paints/new.pnt', 'KTM/paints/new.pnt']) {
    const mods = tmp('mxbp-f260-mods-'), src = tmp('mxbp-f260-pack-');
    put(mods, 'bikes/KTM/bike.cfg'); put(mods, 'bikes/KTM/paints/old.pnt');
    put(src, rel);
    files.placeTree(src, 'bike', null, mods);
    for (const f of ['bike.cfg', 'paints/old.pnt', 'paints/new.pnt']) assert.ok(fs.existsSync(path.join(mods, 'bikes', 'KTM', f)), `${rel}: ${f}`);
  }
});

test('mods: a later version of a merged paint pack does not delete the bike', async () => {
  // download and mod page are stubbed before the routes load them
  let next;
  require('../server/download').download = async () => {
    const d = tmp('mxbp-f260-dl-'), src = tmp('mxbp-f260-src-');
    put(src, next);
    execFileSync(files.TAR, ['--format', 'zip', '-cf', path.join(d, 'p.zip'), '-C', src, '.']);
    return path.join(d, 'p.zip');
  };
  require('../server/mxbmods').details = async () => ({ links: [{ url: next, host: 'x' }] });
  const store = require('../server/store');
  store.save({ gameDir: tmp('mxbp-f260-inst-') });
  fs.mkdirSync(store.paths.tmp, { recursive: true });
  const mods = store.paths.modsDir();
  put(mods, 'bikes/KTM/bike.cfg');

  const handlers = {}, states = [];
  const app = { get() {}, put() {}, delete() {}, post: (p, h) => { handlers[p] = h; } };
  require('../server/mxbikes-routes')(app, { wrap: fn => fn, jobs: new Map(), job: (id, s) => states.push(s), broadcast() {} });
  for (const rel of ['bikes/KTM/paints/v1.pnt', 'bikes/Other/paints/v2.pnt']) { // the page replaces its pack
    next = rel; states.length = 0;
    await handlers['/api/mxb-install']({ body: { postUrl: 'https://page', url: rel, kind: 'bike' } });
    while (!states.some(s => s.state === 'fertig' || s.state === 'fehler')) await new Promise(r => setTimeout(r, 50));
    assert.strictEqual(states.at(-1).state, 'fertig', states.at(-1).error);
  }
  assert.ok(fs.existsSync(path.join(mods, 'bikes', 'KTM', 'bike.cfg')));
});
