const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-playit-'));
const playit = require('../server/playit');
playit.cfg.pollMs = 5;

// Fake api.playit.gg: claim flow, tunnel creation (TCP needs premium), addresses appear after one poll.
// opts.setup: list of answers for /claim/setup ('500' = server error, '{...}' = fail reason), last one repeats.
function fakeApi(opts = {}) {
  const calls = [];
  const setup = [...(opts.setup || ['WaitingForUserVisit', 'UserAccepted'])];
  const tunnels = [], pending = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', async () => {
      const b = JSON.parse(body || '{}');
      calls.push({ path: req.url, body: b, auth: req.headers.authorization });
      const ok = data => res.end(JSON.stringify({ status: 'success', data }));
      const fail = data => res.end(JSON.stringify({ status: 'fail', data }));
      if (req.url === '/bin') {
        if (calls.filter(c => c.path === '/bin').length < 2) { res.statusCode = 503; return res.end(); }
        return res.end(Buffer.from('\x7fELFrest', 'latin1'));
      }
      if (req.url === '/claim/setup') {
        const a = setup.length > 1 ? setup.shift() : setup[0];
        if (a === '500') { res.statusCode = 502; return res.end('<html>bad gateway</html>'); }
        if (a.startsWith('!')) return fail(a.slice(1));
        return ok(a);
      }
      if (req.url === '/claim/exchange') return ok({ secret_key: 'abc123' });
      if (req.headers.authorization !== 'Agent-Key abc123') {
        return res.end(JSON.stringify({ status: 'error', data: { type: 'auth', message: 'InvalidAgentKey' } }));
      }
      if (req.url === '/v1/agents/rundata') {
        await new Promise(r => setTimeout(r, 5)); // let concurrent callers overlap
        // pending tunnels get their address on the next poll
        while (pending.length) { const p = pending.shift(); tunnels.push({ id: p.id, name: p.name, display_address: `ab-cd.gl.at.ply.gg:${40000 + tunnels.length}` }); }
        return ok({ agent_id: 'agent-1', tunnels, pending: [], permissions: { is_self_managed: true } });
      }
      if (req.url === '/tunnels/create') {
        if (b.port_type !== 'udp' && !b.tunnel_type) return fail('RequiresPlayitPremium');
        pending.push({ id: 'tunnel-' + calls.length, name: b.name });
        return ok({ id: 'tunnel-' + calls.length });
      }
      if (req.url === '/tunnels/delete') {
        const i = tunnels.findIndex(t => t.id === b.tunnel_id);
        if (i < 0) return fail('TunnelNotFound');
        tunnels.splice(i, 1);
        return ok(null);
      }
      fail('NotFound');
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}`;
    playit.cfg.api = url;
    playit.cfg.binUrl = url + '/bin';
    r({ server, calls, tunnels, url });
  }));
}
async function until(fn) {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(fn(), JSON.stringify(playit.status().claim));
}
const claimFile = path.join(process.env.MXB_DATA, 'playit', 'claim.json');
const UDP = [{ key: 'game', portType: 'udp', tunnelType: null, localPort: null }];

test('playit: claim link, secret stored, tunnels for the linked game, reused and not doubled', async () => {
  const f = await fakeApi();
  let linkedFor = null;
  playit.onLinked(async game => { linkedFor = game; return { address: (await playit.ensureTunnels(game, UDP)).game.address }; });
  try {
    const c = playit.startClaim('mxbikes');
    assert.match(c.url, /^https:\/\/playit\.gg\/claim\/[0-9a-f]{10}$/);
    assert.ok(fs.existsSync(claimFile), 'claim persisted while it runs');
    await until(() => playit.status().claim.state === 'fertig');
    const s = playit.status();
    assert.equal(s.claim.error, '');
    assert.equal(s.linked, true);
    assert.equal(linkedFor, 'mxbikes');
    assert.deepEqual(s.claim.result, { address: 'ab-cd.gl.at.ply.gg:40000' });
    assert.equal(s.tunnels, 1);
    assert.ok(!fs.existsSync(claimFile), 'claim file gone after success');
    assert.equal(f.calls.find(c => c.path === '/claim/setup').body.agent_type, 'self-managed');
    const create = f.calls.filter(c => c.path === '/tunnels/create');
    assert.equal(create.length, 1);
    assert.deepEqual(create[0].body.origin, { type: 'agent', data: { agent_id: 'agent-1', local_ip: '127.0.0.1', local_port: null } });

    // existing tunnel reused; two clicks at once create nothing twice
    await Promise.all([playit.ensureTunnels('mxbikes', UDP), playit.ensureTunnels('mxbikes', UDP)]);
    assert.equal(f.calls.filter(c => c.path === '/tunnels/create').length, 1);
    await Promise.all([playit.ensureTunnels('minecraft', [{ key: 'game', portType: 'tcp', tunnelType: 'minecraft-java', localPort: 25565 }]),
      playit.ensureTunnels('minecraft', [{ key: 'game', portType: 'tcp', tunnelType: 'minecraft-java', localPort: 25565 }])]);
    assert.equal(f.calls.filter(c => c.path === '/tunnels/create').length, 2);
    assert.equal(playit.gameInfo('mxbikes').on, true);

    await assert.rejects(playit.ensureTunnels('assetto', [{ key: 'game', portType: 'both', tunnelType: null, localPort: null }]), /Premium/);

    // reset removes the panel's tunnels from the account and forgets everything
    await playit.reset();
    assert.equal(f.tunnels.length, 0);
    const r = playit.status();
    assert.equal(r.linked, false);
    assert.equal(r.claim, null);
    assert.equal(r.tunnels, 0);
  } finally { f.server.close(); playit.onLinked(null); }
});

test('playit: server hiccups while waiting are retried, a Premium error after linking does not undo the link', async () => {
  const f = await fakeApi({ setup: ['WaitingForUserVisit', '500', 'WaitingForUser', 'UserAccepted'] });
  playit.onLinked(game => playit.ensureTunnels(game, [{ key: 'game', portType: 'both', tunnelType: null, localPort: null }]));
  try {
    playit.startClaim('assetto');
    await until(() => playit.status().claim.state === 'fertig');
    const s = playit.status();
    assert.equal(s.linked, true);
    assert.match(s.claim.error, /Premium/);
  } finally { await playit.reset(); f.server.close(); playit.onLinked(null); }
});

test('playit: expired code ends in "abgelaufen", rejected in "fehler", cancel stops polling', async () => {
  const f = await fakeApi({ setup: ['WaitingForUser', '!CodeExpired'] });
  try {
    playit.startClaim();
    await until(() => playit.status().claim.state === 'abgelaufen');
    assert.ok(!fs.existsSync(claimFile));

    f.calls.length = 0;
    const g = await fakeApi({ setup: ['UserRejected'] });
    playit.startClaim();
    await until(() => playit.status().claim.state === 'fehler');
    assert.match(playit.status().claim.error, /abgelehnt/);
    g.server.close();

    const h = await fakeApi({ setup: ['WaitingForUser'] });
    playit.startClaim();
    await until(() => h.calls.length > 1);
    playit.cancelClaim();
    const n = h.calls.length;
    await new Promise(r => setTimeout(r, 60));
    assert.ok(h.calls.length <= n + 1, 'no polling after cancel');
    assert.equal(playit.status().claim, null);
    h.server.close();
  } finally { f.server.close(); }
});

test('playit: a claim saved before a panel restart is resumed with the same code', async () => {
  const f = await fakeApi();
  try {
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(claimFile, JSON.stringify({ code: '0123456789', since: Date.now(), game: null }));
    playit.resumeClaim();
    assert.equal(playit.status().claim.url, 'https://playit.gg/claim/0123456789');
    await until(() => playit.status().claim.state === 'fertig');
  } finally { await playit.reset(); f.server.close(); }
});

test('playit: revoked key and network errors come back in German, revoked shows in status', async () => {
  const f = await fakeApi();
  try {
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(claimFile), 'playit.toml'), 'secret_key = "dead"\n');
    await assert.rejects(playit.ensureTunnels('mxbikes', UDP), /gilt nicht mehr/);
    assert.equal(playit.status().revoked, true);
    await playit.reset();
    assert.equal(playit.status().revoked, false);
  } finally { f.server.close(); }
  await assert.rejects(playit.api('/v1/agents/rundata', {}, 'abc'), e => e.transient && /nicht erreichbar/.test(e.message));
});

test('playit: agent download retries and checks it got a Linux binary', async () => {
  const f = await fakeApi();
  try {
    await playit.download();
    assert.equal(fs.readFileSync(path.join(path.dirname(claimFile), 'playitd'), 'latin1'), '\x7fELFrest');
    assert.equal(f.calls.filter(c => c.path === '/bin').length, 2);
  } finally { f.server.close(); }
});

test('playit: unlinking while the agent is still downloading does not start it afterwards', { skip: process.platform === 'win32' && 'the agent only runs on Linux' }, async () => {
  const f = await fakeApi();
  const dir = path.dirname(claimFile);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, 'playitd'), { force: true });
  fs.writeFileSync(path.join(dir, 'playit.toml'), 'secret_key = "abc123"\n');
  try {
    const starting = playit.startAgent(); // first /bin answer is 503: the download waits for a retry
    await playit.reset();
    await starting.catch(() => {});
    assert.equal(playit.agent.status().running, false);
  } finally { playit.agent.stop(); f.server.close(); }
});
