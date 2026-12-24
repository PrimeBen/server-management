// Network fixes after 2.9.1: router forwardings, connection check, Discord cards, uploads without login, playit download.
// No real router, Discord or playit: stubs and local servers only.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const dgram = require('dgram');
const http = require('http');
const net = require('net');

process.env.MXB_DATA = require('./tmp')('mxbp-293n-');
const store = require('../server/store');
const upnp = require('../server/upnp');
const playit = require('../server/playit');
const bot = require('../server/discord-bot');
const { startPanel } = require('./panel-harness');

const { openPort, closePort } = upnp; // the real ones: stubbed further down
const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

// A router in miniature: table of forwardings, TCP can be refused.
async function fakeRouter(table = {}, { refuse, mute, client = '127.0.0.1' } = {}) {
  const web = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (req.url === '/desc.xml') return res.end('<root><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl</controlURL></service></root>');
      const action = req.headers.soapaction.match(/#(\w+)/)[1];
      const key = `${body.match(/<NewExternalPort>(\d+)</)?.[1]}/${body.match(/<NewProtocol>(\w+)</)?.[1]}`;
      const fault = () => { res.statusCode = 500; res.end('<errorCode>714</errorCode>'); };
      if (action === 'AddPortMapping') {
        if (key.endsWith(refuse)) return fault();
        table[key] = body.match(/<NewPortMappingDescription>([^<]*)</)[1];
      } else if (action === 'DeletePortMapping') delete table[key];
      else if (action === 'GetSpecificPortMappingEntry') {
        if (mute) { res.statusCode = 401; return res.end(); } // cannot be asked
        if (!(key in table)) return fault();
        return res.end(`<r><NewInternalClient>${client}</NewInternalClient><NewPortMappingDescription>${table[key]}</NewPortMappingDescription></r>`);
      }
      res.end('<ok/>');
    });
  });
  const port = await listen(web);
  const ssdp = dgram.createSocket('udp4');
  ssdp.on('message', (m, from) => ssdp.send(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${port}/desc.xml\r\n\r\n`, from.port, from.address));
  await new Promise(r => ssdp.bind(0, '127.0.0.1', r));
  return { table, target: { host: '127.0.0.1', port: ssdp.address().port }, close: () => { web.close(); ssdp.close(); } };
}

test('26: UDP taken, TCP refused -> the UDP forwarding is taken back, one that was there before stays', async () => {
  const fresh = await fakeRouter({}, { refuse: 'TCP' });
  const before = await fakeRouter({ '54210/UDP': 'MX Bikes Server' }, { refuse: 'TCP' });
  try {
    await assert.rejects(openPort(54210, fresh.target), /Router lehnt ab/);
    assert.deepEqual(fresh.table, {});
    await assert.rejects(openPort(54210, before.target), /Router lehnt ab/);
    assert.deepEqual(Object.keys(before.table), ['54210/UDP']);
  } finally { fresh.close(); before.close(); }
});

test('26: a forwarding made by hand is neither changed nor removed', async () => {
  const r = await fakeRouter({ '54210/UDP': 'Mein Server' });
  try {
    assert.deepEqual((await openPort(54210, r.target)).manual, ['UDP']);
    assert.equal(r.table['54210/UDP'], 'Mein Server');
    await closePort(54210, r.target);
    assert.deepEqual(r.table, { '54210/UDP': 'Mein Server' });
  } finally { r.close(); }
});

test('a router that cannot be asked keeps the forwarding; another device\'s is not overwritten', async () => {
  const mute = await fakeRouter({}, { mute: true });
  const other = await fakeRouter({ '54210/UDP': 'NAS' }, { client: '192.168.1.9' });
  try {
    await assert.rejects(openPort(54210, mute.target));
    assert.deepEqual(Object.keys(mute.table), ['54210/UDP', '54210/TCP']);
    await assert.rejects(openPort(54210, other.target), /anderes Gerät/);
    assert.deepEqual(other.table, { '54210/UDP': 'NAS' });
  } finally { mute.close(); other.close(); }
});

// ---------- games-routes with a stubbed router ----------
const calls = [];
let manual = null;
Object.assign(upnp, {
  openPort: async (port, t, protos) => { calls.push(['open', port, protos.join('+')]); return { client: 'c', external: '203.0.113.7', cgnat: false, ...(manual ? { manual } : {}) }; },
  closePort: async (port, t, protos) => { calls.push(['close', port, protos.join('+')]); },
  checkPort: async () => ({ mapped: true, other: '', external: '203.0.113.7', cgnat: false }),
});
playit.status = () => ({ linked: false, agent: { running: false } });
const routes = {}, app = {};
for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p, h) => { routes[`${m} ${p}`] = h; };
const wrap = fn => async (req, res) => res.json(await fn(req, res));
const { GAMES, renewRouter } = require('../server/games-routes')(app, { wrap, broadcast() {}, job() {}, jobs: new Map(), receive() {} });
const platform = process.platform;
const onLinux = async fn => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try { await fn(); } finally { Object.defineProperty(process, 'platform', { value: platform }); }
};

test('25: router mode: the share text is built with the router address', () => onLinux(async () => {
  store.save({ gamePort: 54210 });
  let r;
  await routes['get /api/g/:id/check']({ params: { id: 'mxbikes' } }, { json: b => { r = b; } });
  assert.equal(r.address, '203.0.113.7:54210');
  assert.match(r.share, /Adresse: 203\.0\.113\.7:54210/);
  assert.match(r.share, /-directconnect 203\.0\.113\.7:54210/);
  assert.doesNotMatch(r.share, /IP:Port|nslookup|playit/);
  assert.equal(r.joinFile, false, 'router mode: no join file');
  assert.equal(r.joinUrl, '');
}));

test('27: a changed game port is forwarded anew and the old forwarding closed', () => onLinux(async () => {
  const mx = GAMES.mxbikes;
  store.save({ gamePort: 54300, upnp: true, upnpMapped: { mxbikes: { 54210: ['UDP', 'TCP'] } } });
  calls.length = 0;
  await renewRouter(mx, true);
  assert.deepEqual(calls, [['close', 54210, 'UDP+TCP'], ['open', 54300, 'UDP+TCP']]);
  assert.deepEqual(store.get().upnpMapped.mxbikes, { 54300: ['UDP', 'TCP'] });

  // daily, the server still runs on the old port: only that one is renewed
  const { status } = mx.proc;
  mx.proc.status = () => ({ running: true });
  store.save({ gamePort: 54400 });
  calls.length = 0;
  try { await renewRouter(mx, false); } finally { mx.proc.status = status; }
  assert.deepEqual(calls, [['open', 54300, 'UDP+TCP']]);
}));

test('27: the new port could not be opened -> it is recorded and tried again, never the old one', () => onLinux(async () => {
  const mx = GAMES.mxbikes, { openPort: stub } = upnp, { status } = mx.proc;
  store.save({ gamePort: 54300, upnp: true, upnpMapped: { mxbikes: { 54210: ['UDP', 'TCP'] } } });
  upnp.openPort = async () => { throw new Error('Router weg'); };
  try {
    await renewRouter(mx, true);
    assert.deepEqual(store.get().upnpMapped.mxbikes, { 54300: ['UDP', 'TCP'] });
    upnp.openPort = stub;
    mx.proc.status = () => ({ running: true });
    calls.length = 0;
    await renewRouter(mx, false);
    assert.deepEqual(calls, [['open', 54300, 'UDP+TCP']]);
  } finally { upnp.openPort = stub; mx.proc.status = status; }
}));

test('25: router mode: the Content Manager link is in the share text', () => onLinux(async () => {
  let r;
  await routes['get /api/g/:id/check']({ params: { id: 'assetto' } }, { json: b => { r = b; } });
  assert.ok(r.join, 'join link');
  assert.ok(r.share.includes(r.join));
  assert.match(r.join, new RegExp(`httpPort=${GAMES.assetto.routerPorts()[2].port}\\b`));
}));

test('27: nothing recorded -> the daily renewal opens nothing; a hand-made forwarding is not recorded', () => onLinux(async () => {
  store.save({ gamePort: 54210, upnp: false, upnpMapped: {} });
  calls.length = 0;
  for (const g of Object.values(GAMES)) await renewRouter(g, false);
  await renewRouter(GAMES.mxbikes, true);
  assert.deepEqual(calls, []);
  manual = ['UDP', 'TCP'];
  store.save({ upnp: true });
  await renewRouter(GAMES.mxbikes, true);
  manual = null;
  assert.equal(store.get().upnpMapped.mxbikes, undefined);
}));

// ---------- Discord ----------
const U = '123456789012345678';
const ask = async (status, name, sub, players = async () => null) => {
  const b = bot.createBot({ games: { mxbikes: { name: 'MX' }, minecraft: { name: 'MC' } }, log() {}, config: () => ({ statusPublic: true }), status: () => status, players, startGame() {}, stopGame() {} });
  return (await b.handle({ type: 'command', user: { id: U }, roles: [], name, sub, options: {} })).content;
};

test('28: /spieler says stopped, then "Live-Timing antwortet nicht", never "niemand" when unknown', async () => {
  assert.equal(await ask({ running: false, riders: null }, 'mxbikes', 'spieler'), 'MX: gestoppt');
  assert.match(await ask({ running: true, riders: null, unknown: true }, 'mxbikes', 'spieler'), /Live-Timing antwortet nicht/);
  assert.match(await ask({ running: true, riders: [] }, 'mxbikes', 'spieler'), /niemand/);
});

test('37: /status counts the players of the other games', async () => {
  const s = { running: true, players: null };
  assert.match(await ask(s, 'minecraft', 'status', async () => ['a', 'b']), /, 2 Fahrer$/);
  assert.doesNotMatch(await ask(s, 'minecraft', 'status', async () => []), /Fahrer/);
  assert.doesNotMatch(await ask(s, 'minecraft', 'status', async () => { throw new Error('x'); }), /Fahrer/);
});

function cards() {
  let state = {}, info = null;
  const edited = [], sent = [];
  const j = bot.createJoinPosts({
    svc: { live: () => ({ send: async (c, p) => { sent.push(p.embeds[0]); return `m${sent.length}`; }, edit: async (c, m, p) => { edited.push(p.embeds[0]); }, remove: async () => {} }) },
    getConfig: () => ({ joinChannel: U }), games: { minecraft: { name: 'MC' } }, status: () => ({ running: true, since: 1 }), address: async () => info, log() {},
    getState: () => state, setState: p => { state = { ...state, ...p }; },
  });
  return { j, edited, sent, set: v => { info = v; }, sync: () => j.sync('minecraft') };
}

test('44: a failed lookup keeps the card, another way without an address does not', async () => {
  const c = cards();
  c.set({ way: 'zerotier', address: '10.1.1.1:5' }); await c.sync();
  c.set(null); await c.sync();
  assert.equal(c.edited.length, 0);
  c.set({ way: 'router', address: '', failed: true }); await c.sync();
  assert.equal(c.edited.length, 1);
  assert.doesNotMatch(JSON.stringify(c.edited[0]), /10\.1\.1\.1/);
  c.set({ way: 'router', address: '203.0.113.7:5' }); await c.sync();
  c.set({ way: 'router', address: '', failed: true }); await c.sync();
  assert.equal(c.edited.length, 2, 'same way, router silent: kept');
});

test('44: ZeroTier gone on the same way: the dead address leaves the card', async () => {
  const c = cards();
  c.set({ way: 'zerotier', address: '10.1.1.1:5' }); await c.sync();
  c.set({ way: 'zerotier', address: '', failed: false }); await c.sync();
  assert.doesNotMatch(JSON.stringify(c.edited[0]), /10\.1\.1\.1/);
});

test('45: bot switched off says goodbye on the card, the next connect posts it again', async () => {
  const c = cards();
  c.set({ way: 'playit', address: 'a.ply.gg:1' }); await c.sync();
  await c.j.goodbye(true);
  assert.match(c.edited[0].title, /Discord-Bot ist aus/);
  await c.sync();
  assert.equal(c.sent.length, 2);
});

// ---------- Uploads without login ----------
// Sends the headers, then one byte every 100 ms; resolves when the server closes the connection.
const trickle = (port, path, type) => new Promise((resolve, reject) => {
  let got = '';
  const t0 = Date.now(), sock = net.connect(port, '127.0.0.1');
  const drip = setInterval(() => sock.write('a'), 100);
  const limit = setTimeout(() => { sock.destroy(); clearInterval(drip); reject(new Error(`still open: ${got}`)); }, 8000);
  sock.on('data', d => { got += d; });
  sock.on('error', () => {});
  sock.on('close', () => { clearInterval(drip); clearTimeout(limit); resolve({ got, ms: Date.now() - t0 }); });
  sock.write(`PUT ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: ${type}\r\nContent-Length: 100000\r\n\r\n`);
});

test('31: a trickling upload without login gets 401 and the connection is closed', async () => {
  const p = await startPanel();
  try {
    for (const path of ['/api/upload/mod', '/api/g/minecraft/upload', '/api/g/assetto/files']) {
      for (const type of ['application/json', 'application/octet-stream']) {
        const r = await trickle(p.port, path, type);
        assert.match(r.got, /^HTTP\/1\.1 401 /, `${path} ${type}`);
        assert.ok(r.ms < 4000, `${r.ms} ms`);
      }
    }
  } finally { await p.stop(); }
});

// ---------- playit download ----------
test('36: without a checksum from GitHub the program is not taken', async () => {
  const real = global.fetch, { binUrl, pollMs } = playit.cfg;
  const bin = Buffer.from('\x7fELFtest', 'latin1');
  let digest = null;
  const arch = { x64: 'amd64', arm64: 'aarch64' }[process.arch];
  global.fetch = async url => {
    if (!String(url).startsWith('https://api.github.com/')) return new Response(bin);
    if (!digest) throw new Error('offline');
    return new Response(JSON.stringify({ assets: [{ name: `playit-linux-${arch}`, digest }] }));
  };
  playit.cfg.pollMs = 1;
  playit.cfg.binUrl = `https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-linux-${arch}`;
  try {
    await assert.rejects(playit.download(), /Prüfsumme/);
    digest = `sha256:${crypto.createHash('sha256').update(bin).digest('hex')}`;
    await playit.download();
  } finally { global.fetch = real; Object.assign(playit.cfg, { binUrl, pollMs }); }
});

// ---------- Riders by GUID ----------
test('38: a rider who comes back is one row in the results, a taken number does not inherit laps', () => {
  const { LiveTiming } = require('../server/live');
  const live = new LiveTiming(1, 'x');
  let res;
  live.on('sessionEnd', r => { res = r; });
  const entry = (num, name, guid) => live.apply('ENTRY', [num, name, 'bike', '', '', guid]);
  const lap = num => live.apply('LAP', [num, '0', '1000', '60000']);
  try {
    entry('7', 'Anna', 'g1'); lap('7'); live.apply('ENTRYREMOVE', ['7']);
    entry('8', 'Anna', 'g1'); lap('8');
    entry('8', 'Ben', 'g2'); lap('8');
    live.finish();
    assert.deepEqual(res.riders.map(r => `${r.name} ${r.laps}`).sort(), ['Anna 2', 'Ben 1']);
  } finally { live.close(); }
});

test('35: join and leave messages follow the GUID, not the number', () => {
  const { createNotifier } = require('../server/notify');
  const EventEmitter = require('events');
  const events = new EventEmitter(), got = [];
  let riders = {};
  const n = createNotifier({ get: () => ({ webhook: '', events: { join: true } }) });
  n.listen(t => got.push(t));
  n.wire({ mxbikes: { name: 'MX', proc: { events, status: () => ({}) }, liveState: () => ({ connected: true, riders }) } });
  const { now } = Date;
  const say = list => { riders = list; events.emit('live'); };
  try {
    say({ 7: { num: '7', name: 'Anna', guid: 'g1' } });
    Date.now = () => now() + 10000;
    say({ 9: { num: '9', name: 'Anna', guid: 'g1' } });
    assert.deepEqual(got, []);
    say({ 9: { num: '9', name: 'Ben', guid: 'g2' } });
    assert.equal(got.length, 2);
  } finally { Date.now = now; }
});
