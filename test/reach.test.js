// Reachability: playit.gg when linked (no router forwarding then), the router only without it or as fallback.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-reach-'));
const store = require('../server/store');
const playit = require('../server/playit');
const upnp = require('../server/upnp');

// No real router, no real playit: stubs that record what was asked.
const calls = [];
let linked = true, tunnelError = null;
Object.assign(playit, {
  status: () => ({ linked, agent: { running: true } }),
  startAgent: async () => {},
  ensureTunnels: async (game, specs) => {
    calls.push(['tunnels', game]);
    if (tunnelError) throw new Error(tunnelError);
    return Object.fromEntries(specs.map((s, i) => [s.key, { address: `x.ply.gg:${41000 + i}`, port: 41000 + i }]));
  },
});
Object.assign(upnp, {
  openPort: async (port, target, protos) => { calls.push(['open', port, protos.join('+')]); return { client: '192.168.1.5', external: '203.0.113.7', cgnat: false }; },
  closePort: async (port, target, protos) => { calls.push(['close', port, protos.join('+')]); },
  checkPort: async () => { calls.push(['checkPort']); return { mapped: true, other: '', external: '203.0.113.7', cgnat: false }; },
});

const routes = {};
const app = {};
for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p, h) => { routes[`${m} ${p}`] = h; };
const wrap = fn => async (req, res) => { try { res.json((await fn(req, res)) ?? { ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } };
const { makeReachable } = require('../server/games-routes')(app, { wrap, broadcast: () => {}, job: () => {}, jobs: new Map(), receive: () => {} });
const call = async (key, req) => { let out; const res = { status: () => res, json: b => { out = b; } }; await routes[key](req, res); return out; };

const platform = process.platform;
const asLinux = () => Object.defineProperty(process, 'platform', { value: 'linux' });
const restore = () => Object.defineProperty(process, 'platform', { value: platform });
const wait = ms => new Promise(r => setTimeout(r, ms));

test('reach: playit linked -> the setup uses playit and opens no router port', async () => {
  asLinux();
  try {
    calls.length = 0;
    store.save({ gamePort: 54210, upnp: false });
    const r = await makeReachable('mxbikes');
    assert.equal(r.state, 'ok');
    assert.equal(r.playit, true);
    assert.match(r.note, /^über playit\.gg: x\.ply\.gg:41000/);
    assert.deepEqual(calls, [['tunnels', 'mxbikes']], 'no UPnP at all');
    assert.equal(store.get().gamePort, 41000, 'MX Bikes listens on the port the tunnel forwards to');
  } finally { restore(); }
});

test('reach: switching to playit removes the forwarding the panel made in the router', async () => {
  asLinux();
  try {
    linked = false;
    calls.length = 0;
    store.save({ gamePort: 54210 });
    const r = await makeReachable('mxbikes');
    assert.equal(r.state, 'ok');
    assert.deepEqual(calls, [['open', 54210, 'UDP+TCP']]);
    assert.equal(store.get().upnp, true);

    linked = true;
    calls.length = 0;
    await makeReachable('mxbikes');
    await wait(20); // the router is asked in the background
    assert.deepEqual(calls, [['tunnels', 'mxbikes'], ['close', 54210, 'UDP+TCP']]);
    assert.equal(store.get().upnp, false, 'no renewal at the next start');
    assert.equal(store.get().upnpMapped.mxbikes, undefined);

    // the same again: nothing left to remove
    calls.length = 0;
    await makeReachable('mxbikes');
    await wait(20);
    assert.deepEqual(calls, [['tunnels', 'mxbikes']]);
  } finally { restore(); linked = true; }
});

test('reach: playit fails (Assetto without Premium) -> router, and the note says everything goes over the router', async () => {
  asLinux();
  try {
    tunnelError = 'Dafür brauchst du playit Premium (TCP-Tunnel).';
    calls.length = 0;
    const r = await makeReachable('assetto');
    assert.equal(r.state, 'ok');
    assert.match(r.note, /^playit\.gg: Dafür brauchst du playit Premium.*ganz über den Router: Port .*\(UDP\+TCP\)/);
    assert.ok(calls.some(c => c[0] === 'open'));
  } finally { restore(); tunnelError = null; }
});

test('reach: the restart hint only comes when the port really changed', async () => {
  asLinux();
  const mx = require('../server/games/mxbikes');
  const status = mx.proc.status;
  mx.proc.status = () => ({ running: true, since: 1 });
  try {
    store.save({ gamePort: 54210 });
    assert.equal((await call('post /api/g/:id/reach', { params: { id: 'mxbikes' }, body: { mode: 'playit' } })).restart, true);
    assert.equal((await call('post /api/g/:id/reach', { params: { id: 'mxbikes' }, body: { mode: 'playit' } })).restart, false);
  } finally { mx.proc.status = status; restore(); }
});

test('connection check: never opens a router port (read only)', async () => {
  asLinux();
  try {
    await call('post /api/g/:id/reach', { params: { id: 'minecraft' }, body: { mode: 'router' } });
    calls.length = 0;
    const r = await call('get /api/g/:id/check', { params: { id: 'minecraft' } });
    assert.ok(r.checks.find(c => c.name === 'Portfreigabe im Router').ok);
    assert.deepEqual(calls, [['checkPort']]);
  } finally { restore(); }
});
