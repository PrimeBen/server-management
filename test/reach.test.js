// Reachability: playit.gg when linked (no router forwarding then), the router only without it or as fallback.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MXB_DATA = require('./tmp')('mxbp-reach-');
const store = require('../server/store');
const playit = require('../server/playit');
const upnp = require('../server/upnp');

// No real router, no real playit: stubs that record what was asked.
const calls = [];
let linked = true, tunnelError = null;
const { gameInfo } = playit;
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

test('reach: BeamMP opens its tunnel like the others and stays on its own port', async () => {
  asLinux();
  try {
    calls.length = 0;
    const r = await makeReachable('beammp');
    assert.equal(r.state, 'ok');
    assert.equal(r.playit, true);
    assert.deepEqual(calls, [['tunnels', 'beammp']]);
    assert.doesNotMatch(r.note, /Port hat sich geändert/);
    assert.deepEqual(require('../server/games/beammp').routerPorts().map(p => p.port), [30814, 30814]);
  } finally { restore(); }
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

test('reach: the pick is kept by the setup, for playit and for the router', async () => {
  asLinux();
  const pick = (id, mode) => call('post /api/g/:id/reach', { params: { id }, body: { mode } });
  try {
    await pick('beammp', 'router');
    calls.length = 0;
    assert.equal((await makeReachable('beammp')).state, 'ok');
    assert.deepEqual(calls, [['open', 30814, 'UDP+TCP']], 'router picked: no tunnel although playit is linked');

    await pick('beammp', 'playit');
    await wait(20);
    calls.length = 0;
    linked = false;
    assert.match((await makeReachable('beammp')).note, /noch nicht verbunden/);
    linked = true;
    tunnelError = 'kaputt';
    assert.equal((await makeReachable('beammp')).state, 'fail');
    assert.ok(!calls.some(c => c[0] === 'open'), 'playit picked: the router stays closed');

    await pick('assetto', 'router');
    assert.match((await pick('assetto', 'playit')).error, /kaputt/);
    assert.equal(store.get().reachVia.assetto, 'router', 'failed switch keeps the old pick');
    assert.match((await pick('assetto', 'egal')).error, /Wähle/);
  } finally { restore(); linked = true; tunnelError = null; }
});

test('reach: switching back and forth quickly ends on the last pick with an open port', async () => {
  asLinux();
  const pick = mode => call('post /api/g/:id/reach', { params: { id: 'minecraft' }, body: { mode } });
  const { closePort, openPort } = upnp;
  const { ensureTunnels } = playit;
  try {
    await pick('router');
    calls.length = 0;
    upnp.closePort = async (...a) => { await wait(40); return closePort(...a); }; // a router lookup takes seconds
    await pick('playit');
    await pick('router');
    assert.deepEqual(calls.map(c => c[0]), ['tunnels', 'close', 'open'], 'the old forwarding is gone before the new one is made');

    // a slow tunnel and an impatient second click
    playit.ensureTunnels = async (...a) => { await wait(40); return ensureTunnels(...a); };
    const slow = pick('playit');
    assert.match((await pick('router')).error, /gerade umgestellt/);
    assert.ok((await slow).address);
    assert.equal(store.get().reachVia.minecraft, 'playit');
    await wait(60);

    // a refused second click must not count, even when the running switch then fails
    const on = playit.gameInfo;
    playit.gameInfo = () => ({ on: false });
    playit.ensureTunnels = async () => { await wait(40); throw new Error('kein Tunnel'); };
    const failing = pick('playit');
    assert.match((await pick('router')).error, /gerade umgestellt/);
    assert.match((await failing).error, /kein Tunnel/);
    assert.equal(store.get().reachVia.minecraft, 'playit');
    playit.gameInfo = on;
    playit.ensureTunnels = ensureTunnels;

    // the router takes the first port and refuses the second: back to playit, nothing stays open or recorded
    await call('post /api/g/:id/reach', { params: { id: 'assetto' }, body: { mode: 'playit' } });
    await wait(150); // what earlier picks left to close
    playit.gameInfo = id => ({ on: id === 'assetto' });
    calls.length = 0;
    let n = 0;
    upnp.openPort = async (...a) => { if (n++) throw new Error('Router lehnt ab'); return openPort(...a); };
    assert.match((await call('post /api/g/:id/reach', { params: { id: 'assetto' }, body: { mode: 'router' } })).error, /lehnt ab playit\.gg bleibt eingeschaltet/);
    await wait(100);
    assert.deepEqual(calls.map(c => c[0]), ['open', 'tunnels', 'close']);
    assert.equal(store.get().upnpMapped.assetto, undefined);
    assert.equal(store.get().reachVia.assetto, 'playit');
  } finally { Object.assign(upnp, { closePort, openPort }); Object.assign(playit, { ensureTunnels, gameInfo }); restore(); }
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
