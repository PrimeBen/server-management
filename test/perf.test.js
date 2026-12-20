const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mxb = require('../server/mxbmods');
const createSessions = require('../server/sessions');
const createJobs = require('../server/jobs');

test('mxb-mods cache: parsed once, re-read when the file changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbs-'));
  const file = path.join(dir, 'tracks.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 1 }]));
  const a = mxb.cached('track', dir);
  assert.deepEqual(a, [{ id: 1 }]);
  assert.equal(mxb.cached('track', dir), a, 'same object while the file is unchanged');
  fs.writeFileSync(file, JSON.stringify([{ id: 2 }]));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(mxb.cached('track', dir), [{ id: 2 }]);
  assert.deepEqual(mxb.cached('bike', dir), [], 'missing file');
});

test('sessions: sliding expiry and a cap that drops the least recently used', () => {
  let t = 0;
  const s = createSessions({ ttl: 100, max: 3, now: () => t });
  s.add('a'); s.add('b'); s.add('c');
  t = 50; assert.ok(s.has('a')); // a is now the most recent
  s.add('d');
  assert.ok(!s.has('b'), 'b was least recently used');
  assert.ok(s.has('a') && s.has('c') && s.has('d'));
  t = 140; assert.ok(s.has('a'), 'use renews the expiry');
  t = 260; assert.ok(!s.has('a'), 'expired after ttl without use');
  assert.ok(!s.has(undefined));
  s.add('e'); assert.equal(s.size, 1, 'expired tokens are pruned on login');
  s.add('f'); s.keepOnly('f'); assert.deepEqual([s.has('e'), s.has('f')], [false, true]);
});

test('jobs: progress ticks are throttled, state changes always go out, old finished jobs are pruned', async () => {
  const sent = [];
  const { jobs, job } = createJobs((type, j) => sent.push({ ...j }), { every: 30, keep: 2 });
  job('a', { id: 'a', state: 'lädt', progress: 0 });
  for (let i = 1; i <= 100; i++) job('a', { progress: i / 100 });
  assert.equal(sent.length, 1, 'ticks right after a send wait');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].progress, 1, 'the latest progress arrives');
  job('a', { state: 'fertig' });
  assert.equal(sent.at(-1).state, 'fertig');
  job('b', { id: 'b', state: 'fehler' });
  job('c', { id: 'c', state: 'lädt' });
  job('d', { id: 'd', state: 'lädt' });
  assert.deepEqual([...jobs.keys()], ['c', 'd'], 'finished jobs dropped first, running ones kept');
});

test('login lockout: parallel wrong logins are all counted, the 6th is locked, it lifts after 15 minutes', async () => {
  let t = 0;
  const lock = require('../server/lockout')({ now: () => t });
  // as in the login route: count, then the slow async password check
  const login = async () => { const a = lock.attempt('1.2.3.4'); await new Promise(r => setTimeout(r, 5)); return a; };
  const out = await Promise.all(Array.from({ length: 8 }, login));
  assert.deepStrictEqual(out.slice(0, 5).map(a => a.left), [4, 3, 2, 1, 0]);
  assert.ok(out.slice(5).every(a => a.lockedMs > 0));
  assert.ok(lock.attempt('5.6.7.8').left === 4); // other IPs are not affected
  t += 15 * 60e3 + 1;
  assert.strictEqual(lock.attempt('1.2.3.4').left, 4);
  lock.success('1.2.3.4');
  assert.strictEqual(lock.attempt('1.2.3.4').left, 4);
});

test('GET /api/installed: cached while nothing changed, rebuilt after every kind of change', async () => {
  const { spawn, execFileSync } = require('child_process');
  const http = require('http');
  const INDEX = path.join(__dirname, '..', 'server', 'index.js');
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-inst-'));
  const port = 19000 + Math.floor(Math.random() * 900);
  const game = path.join(DATA, 'game'), mods = path.join(game, 'mods');
  for (const d of ['tracks/motocross', 'bikes']) fs.mkdirSync(path.join(mods, d), { recursive: true });
  fs.mkdirSync(path.join(game, 'tracks', 'motocross', 'stock_a'), { recursive: true });
  fs.writeFileSync(path.join(game, 'mxbikes.exe'), '');
  fs.writeFileSync(path.join(game, 'dedicated.ini'), '[event]\ncategory=MX1\nallowed_bikes=\nrotation=\n\n[connection]\nname=T\n');
  fs.writeFileSync(path.join(mods, 'tracks', 'motocross', 'one.pkz'), '');
  fs.writeFileSync(path.join(mods, 'bikes', 'b1.pkz'), '');
  fs.writeFileSync(path.join(DATA, 'sources.json'), JSON.stringify({ 'one.pkz': { title: 'Eins', link: 'https://mxb-mods.com/a/', url: 'u', installedAt: '2026-01-01T00:00:00.000Z' } }));
  const list = modified => JSON.stringify([{ id: 1, title: 'A', link: 'https://mxb-mods.com/a/', date: '2026-01-01T00:00:00', modified, types: [], image: '' }]);
  fs.mkdirSync(path.join(DATA, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'cache', 'tracks.json'), list('2026-03-01T00:00:00'));
  fs.writeFileSync(path.join(DATA, 'cache', 'bikes.json'), '[]');
  const env = { ...process.env, MXB_DATA: DATA, PORT: String(port) };
  execFileSync(process.execPath, [INDEX, '--set-password', 'geheim123'], { env });
  const pj = path.join(DATA, 'panel.json');
  fs.writeFileSync(pj, JSON.stringify({ ...JSON.parse(fs.readFileSync(pj, 'utf8')), gameDir: game }));
  // Everything the answer depends on looks old (the cache does not trust mtimes from the last 2 s), each time a different age.
  let age = 10;
  const backdate = () => {
    age += 10;
    const t = new Date(Date.now() - age * 1000);
    for (const p of [path.join(DATA, 'sources.json'), path.join(DATA, 'cache', 'tracks.json'), path.join(DATA, 'cache', 'bikes.json'), path.join(game, 'dedicated.ini'), game, path.join(game, 'tracks'), path.join(game, 'tracks', 'motocross'),
      path.join(mods, 'tracks', 'motocross'), path.join(mods, 'bikes'), path.join(mods, 'tracks'), mods]) { try { fs.utimesSync(p, t, t); } catch {} }
  };
  const panel = spawn(process.execPath, [INDEX], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => panel.stdout.on('data', d => /läuft auf/.test(d) && r()));
  const req = (method, p, { cookie, body, headers } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers } }, res => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => resolve({ res, data }));
    });
    r.on('error', reject);
    r.end(body ? JSON.stringify(body) : undefined);
  });
  try {
    const cookie = (await req('POST', '/api/login', { body: { password: 'geheim123' } })).res.headers['set-cookie'][0].split(';')[0];
    const get = async () => { const r = await req('GET', '/api/installed', { cookie }); return { ...r, json: JSON.parse(r.data) }; };
    backdate();
    const a = await get();
    assert.deepEqual([a.json.tracks.map(t => t.name), a.json.bikes.map(b => b.name), a.json.stockTracks.map(s => s.name)], [['one'], ['b1'], ['stock_a']]);
    assert.equal(a.json.tracks[0].title, 'Eins');
    assert.equal(a.json.tracks[0].update, true, 'the mxb-mods list has a newer version');
    const b = await get();
    assert.equal(b.res.headers['cache-control'], 'no-cache', 'second answer comes from the cache');
    assert.equal(b.res.headers.etag, a.res.headers.etag);
    assert.equal((await req('GET', '/api/installed', { cookie, headers: { 'If-None-Match': b.res.headers.etag } })).res.statusCode, 304);

    fs.writeFileSync(path.join(DATA, 'cache', 'tracks.json'), list('2025-01-01T00:00:00')); // mxb-mods list refreshed
    assert.equal((await get()).json.tracks[0].update, false);
    backdate(); await get();

    fs.writeFileSync(path.join(mods, 'bikes', 'b2.pkz'), ''); // new mod file
    assert.deepEqual((await get()).json.bikes.map(x => x.name), ['b1', 'b2']);
    backdate();
    assert.deepEqual((await get()).json.bikes.map(x => x.name), ['b1', 'b2']);

    fs.writeFileSync(path.join(DATA, 'sources.json'), JSON.stringify({ 'one.pkz': { title: 'Zwei', link: 'https://mxb-mods.com/a/', url: 'u' } })); // sources changed
    assert.equal((await get()).json.tracks[0].title, 'Zwei');
    backdate(); await get();

    await req('POST', '/api/rotation', { cookie, body: { tracks: ['one'] } }); // config changed
    assert.deepEqual((await get()).json.rotation, ['one']);
    backdate(); assert.deepEqual((await get()).json.rotation, ['one']);

    fs.mkdirSync(path.join(game, 'tracks', 'motocross', 'stock_b')); // game's own track
    assert.deepEqual((await get()).json.stockTracks.map(s => s.name), ['stock_a', 'stock_b']);
    backdate(); await get();

    fs.rmSync(path.join(mods, 'tracks', 'motocross', 'one.pkz')); // removed mod
    assert.deepEqual((await get()).json.tracks, []);
  } finally { panel.kill('SIGKILL'); }
});

test('static files: index.html links app.js and style.css with a version, only that version is cached for a year', async () => {
  const { spawn, execFileSync } = require('child_process');
  const http = require('http');
  const zlib = require('zlib');
  const INDEX = path.join(__dirname, '..', 'server', 'index.js');
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-static-'));
  const port = 19000 + Math.floor(Math.random() * 900);
  const env = { ...process.env, MXB_DATA: DATA, PORT: String(port) };
  execFileSync(process.execPath, [INDEX, '--set-password', 'geheim123'], { env });
  const panel = spawn(process.execPath, [INDEX], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => panel.stdout.on('data', d => /läuft auf/.test(d) && r()));
  const get = (p, headers = {}) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p, headers: { 'Accept-Encoding': 'gzip', ...headers } }, res => {
    const c = [];
    res.on('data', d => c.push(d));
    res.on('end', () => { const b = Buffer.concat(c); resolve({ res, text: (res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(b) : b).toString() }); });
  }).on('error', reject));
  try {
    const idx = await get('/');
    const [, v] = /src="app\.js\?v=(\w+)"/.exec(idx.text);
    assert.match(idx.text, new RegExp(`href="style\\.css\\?v=${v}"`));
    assert.equal(idx.res.headers['cache-control'], 'public, max-age=0', 'index.html is always revalidated');
    const js = await get(`/app.js?v=${v}`);
    assert.equal(js.res.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(js.text, fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), 'content is untouched');
    assert.equal((await get(`/style.css?v=${v}`)).res.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal((await get('/app.js?v=bogus')).res.headers['cache-control'], 'public, max-age=0', 'other versions are not cached forever');
    assert.equal((await get('/app.js')).res.headers['cache-control'], 'public, max-age=0');
    assert.equal((await get('/', { 'If-None-Match': idx.res.headers.etag })).res.statusCode, 304);
    assert.ok(!/\?v=/.test((await get('/', { 'Accept-Encoding': 'identity' })).text), 'without gzip the file is served as it is');
  } finally { panel.kill('SIGKILL'); }
});
