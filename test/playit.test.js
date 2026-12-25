const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.MXB_DATA = require('./tmp')('mxbp-playit-');
const playit = require('../server/playit');
playit.cfg.pollMs = 5;
playit.cfg.agentPollMs = 10;

// Fake api.playit.gg: claim flow, tunnel creation (TCP needs premium), addresses appear after one poll.
// opts.setup: list of answers for /claim/setup ('500' = server error, '{...}' = fail reason), last one repeats.
function fakeApi(opts = {}) {
  const calls = [];
  const setup = [...(opts.setup || ['WaitingForUserVisit', 'UserAccepted'])];
  let tooOld = opts.tooOld || 0; // first n tunnel creations: the agent has not registered yet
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
        return ok({ agent_id: 'agent-1', tunnels, pending: [], permissions: { is_self_managed: true }, account_features: { regional_tunnels: !!opts.regional } });
      }
      if (req.url === '/tunnels/create') {
        if (tooOld === Infinity || tooOld-- > 0) return fail('AgentVersionTooOld');
        if (opts.needsDescription && !b.tunnel_type) return fail('TunnelTypeRequiresDescription');
        if (b.port_type !== 'udp' && !b.tunnel_type) return fail('RequiresPlayitPremium');
        if (b.alloc && opts.badRegion === b.alloc.details?.region) return fail('RegionNotAvailable');
        pending.push({ id: 'tunnel-' + calls.length, name: b.name });
        return ok({ id: 'tunnel-' + calls.length });
      }
      if (req.url === '/v1/tunnels/create') { // the schema with a description
        if (!/\S{3}/.test(b.protocol?.details?.software_description || '') || b.protocol.type !== 'raw-ports') return fail('Internal');
        pending.push({ id: 'tunnel-' + calls.length, name: b.name });
        return ok({ id: 'tunnel-' + calls.length });
      }
      if (req.url === '/tunnels/update') {
        const t = tunnels.find(x => x.id === b.tunnel_id);
        if (!t) return fail('TunnelNotFound');
        if (!opts.updateIgnored) t.agent_config = { fields: [{ name: 'local_port', value: String(b.local_port) }] };
        return ok(null);
      }
      if (req.url === '/tunnels/delete') {
        if (opts.deleteFails) return fail('Internal');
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

test('playit: right after linking, "AgentVersionTooOld" means the agent is not online yet: wait and retry', async () => {
  const f = await fakeApi({ tooOld: 3 });
  // a stand-in agent that stays up (on Linux the real start would fail on the fake binary)
  Object.assign(playit.cfg, { command: [process.execPath, ['-e', 'setTimeout(() => {}, 3000)', '--']], startCheckMs: 20 });
  playit.onLinked(async game => ({ address: (await playit.ensureTunnels(game, UDP)).game.address }));
  let sawWaiting = false;
  const seen = () => { if (playit.status().agentWaiting) sawWaiting = true; };
  playit.events.on('change', seen);
  try {
    playit.startClaim('mxbikes');
    await until(() => playit.status().claim.state === 'fertig');
    assert.equal(playit.status().claim.error, '');
    assert.deepEqual(playit.status().claim.result, { address: 'ab-cd.gl.at.ply.gg:40000' });
    assert.equal(f.calls.filter(c => c.path === '/tunnels/create').length, 4);
    assert.ok(sawWaiting, 'status shows the wait');
    assert.equal(playit.status().agentWaiting, false);
  } finally {
    playit.events.off('change', seen); await playit.reset(); f.server.close(); playit.onLinked(null);
    delete playit.cfg.command; delete playit.cfg.startCheckMs;
  }
});

test('playit: agent still offline after the wait ends in a German message', async () => {
  const f = await fakeApi({ tooOld: Infinity });
  Object.assign(playit.cfg, { command: [process.execPath, ['-e', 'setTimeout(() => {}, 3000)', '--']], startCheckMs: 20, agentWaitMs: 50 });
  try {
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(claimFile), 'playit.toml'), 'secret_key = "abc123"\n');
    await assert.rejects(playit.ensureTunnels('mxbikes', UDP), /noch nicht mit playit\.gg verbunden/);
    assert.equal(playit.status().agentWaiting, false);
  } finally { for (const k of ['command', 'startCheckMs', 'agentWaitMs']) delete playit.cfg[k]; await playit.reset(); f.server.close(); }
});

test('playit: an agent that cannot start ends the wait at once with its own error', async () => {
  const f = await fakeApi({ tooOld: Infinity });
  Object.assign(playit.cfg, { command: [process.execPath, ['-e', 'process.exit(2)', '--']], startCheckMs: 200 });
  try {
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(claimFile), 'playit.toml'), 'secret_key = "abc123"\n');
    const t = Date.now();
    await assert.rejects(playit.ensureTunnels('mxbikes', UDP), /ausgegangen \(playit beendet \(Code 2\)/);
    assert.ok(Date.now() - t < 5000);
  } finally { for (const k of ['command', 'startCheckMs']) delete playit.cfg[k]; await playit.reset(); f.server.close(); }
});

test('playit: unlinking reports tunnels that could not be deleted', async () => {
  const f = await fakeApi({ deleteFails: true });
  try {
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(claimFile), 'playit.toml'), 'secret_key = "abc123"\n');
    await playit.ensureTunnels('mxbikes', UDP);
    const r = await playit.reset();
    assert.match(r.warning, /^1 Tunnel konnte nicht gelöscht werden/);
    assert.equal(playit.status().linked, false);
    assert.deepEqual(await playit.reset(), { warning: '' }, 'nothing linked: nothing to report');
  } finally { f.server.close(); }
});

test('playit: an agent that dies at start reports exit code and log; a later crash restarts it (bounded)', async () => {
  const dir = path.dirname(claimFile);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'playit.toml'), 'secret_key = "abc123"\n');
  const script = path.join(dir, 'fake-agent.js');
  // writes to its -l log file, then exits 3 at once ("bad") or after 150 ms ("crash")
  fs.writeFileSync(script, `const a = process.argv; const log = a[a.indexOf('-l') + 1];
require('fs').appendFileSync(log, 'ERROR something went wrong\\n');
setTimeout(() => process.exit(3), a[2] === 'bad' ? 0 : 150);`);
  Object.assign(playit.cfg, { command: [process.execPath, [script, 'bad']], startCheckMs: 100, restartMs: 20 });
  try {
    await assert.rejects(playit.startAgent(), /Code 3/);
    let s = playit.status();
    assert.match(s.agentError, /Code 3/);
    assert.ok(s.agentLog.includes('ERROR something went wrong'), JSON.stringify(s.agentLog));

    playit.cfg.command = [process.execPath, [script, 'crash']];
    await playit.startAgent(true); // the button: the three quick tries start over
    assert.equal(playit.status().agentError, '');
    const starts = () => playit.agent.log.filter(l => /beendet \(Code 3\)/.test(l)).length;
    const before = starts();
    await until(() => /alle 5 Minuten/.test(playit.status().agentError));
    assert.equal(starts() - before, 4, 'first run plus 3 restarts');
  } finally {
    playit.agent.stop();
    for (const k of ['command', 'startCheckMs', 'restartMs']) delete playit.cfg[k];
    await playit.reset();
  }
});

test('playit: custom tunnels are validated, created on localhost, listed, re-created when missing, removed and reset', async () => {
  const f = await fakeApi();
  try {
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(claimFile), 'playit.toml'), 'secret_key = "abc123"\n');
    await assert.rejects(playit.customAdd({ name: 'a b', proto: 'udp', port: 24454 }), /Buchstaben/);
    await assert.rejects(playit.customAdd({ name: 'x', proto: 'icmp', port: 24454 }), /Protokoll/);
    await assert.rejects(playit.customAdd({ name: 'x', proto: 'udp', port: 22 }), /reserviert/);
    await assert.rejects(playit.customAdd({ name: 'x', proto: 'udp', port: 70000 }), /Port/);
    const v = await playit.customAdd({ name: 'voice', proto: 'udp', port: 24454 });
    assert.match(v.address, /ply\.gg:\d+$/);
    const c = f.calls.find(x => x.path === '/tunnels/create');
    assert.equal(c.body.name, 'panel-custom-voice');
    assert.equal(c.body.origin.data.local_ip, '127.0.0.1');
    assert.equal(c.body.origin.data.local_port, 24454);
    await assert.rejects(playit.customAdd({ name: 'VOICE', proto: 'udp', port: 1 }), /gibt es schon/);
    await assert.rejects(playit.customAdd({ name: 'map', proto: 'tcp', port: 8123 }), /Premium/);
    assert.equal(fs.existsSync(stateFileOf()) && JSON.parse(fs.readFileSync(stateFileOf(), 'utf8')).custom.length, 1, 'failed tunnel is not kept');
    await playit.ensureTunnels('mxbikes', UDP);
    let l = await playit.tunnelList();
    assert.deepEqual(l.tunnels.map(t => [t.kind, t.name]).sort(), [['custom', 'voice'], ['game', 'panel-mxbikes-game']]);
    // deleted in the playit account: listing creates it again
    f.tunnels.splice(f.tunnels.findIndex(t => t.name === 'panel-custom-voice'), 1);
    l = await playit.tunnelList();
    assert.equal(f.calls.filter(x => x.path === '/tunnels/create' && x.body.name === 'panel-custom-voice').length, 2);
    assert.ok(l.tunnels.some(t => t.name === 'voice'));
    await playit.customRemove('voice');
    assert.equal(f.tunnels.some(t => t.name === 'panel-custom-voice'), false);
    await assert.rejects(playit.customRemove('voice'), /gibt es nicht/);
    await playit.customAdd({ name: 'again', proto: 'udp', port: 5000 });
    await playit.reset();
    assert.equal(f.tunnels.length, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFileOf(), 'utf8')).custom, []);
  } finally { f.server.close(); }
});
const stateFileOf = () => path.join(process.env.MXB_DATA, 'playit', 'state.json');

test('playit: ping measures TCP connect time, caches for 15 s, says why the relay is skipped', async () => {
  const f = await fakeApi();
  try {
    const p = await playit.pingPlayit(); // fake API is a local TCP server
    assert.ok(p.api >= 0 && p.api < 2000);
    assert.equal(p.relay, null);
    assert.match(p.relayNote, /Agent läuft nicht|nur für TCP/);
    assert.equal(await playit.pingPlayit(), p, 'cached');
    assert.equal(p.loss, 0);
    assert.ok(p.jitter >= 0 && ['gut', 'ok', 'hoch'].includes(p.level));
  } finally { f.server.close(); }
});

test('playit: region is sent only when the account may pick one; a refused region falls back to automatic once', async () => {
  const udp = (key, name) => [{ key, name, portType: 'udp', tunnelType: null, localPort: 1000 }];
  const allocs = f => f.calls.filter(c => c.path === '/tunnels/create').map(c => c.body.alloc);
  fs.mkdirSync(path.join(process.env.MXB_DATA, 'playit'), { recursive: true });
  fs.writeFileSync(path.join(process.env.MXB_DATA, 'playit', 'playit.toml'), 'secret_key = "abc123"\n');
  assert.throws(() => playit.setRegion('mars'), /Standort/);
  playit.setRegion('germany');
  let f = await fakeApi({ regional: false });
  try {
    await playit.ensureTunnels('custom', udp('a', 'panel-custom-a'));
    assert.deepEqual(allocs(f), [null], 'free account: no alloc');
    assert.equal(playit.status().regional, false);
  } finally { f.server.close(); }
  f = await fakeApi({ regional: true });
  try {
    await playit.ensureTunnels('custom', udp('b', 'panel-custom-b'));
    assert.deepEqual(allocs(f), [{ type: 'region', details: { region: 'germany' } }]);
    assert.equal(playit.status().regional, true);
  } finally { f.server.close(); }
  f = await fakeApi({ regional: true, badRegion: 'germany' });
  try {
    await playit.ensureTunnels('custom', udp('c', 'panel-custom-c'));
    assert.deepEqual(allocs(f), [{ type: 'region', details: { region: 'germany' } }, null]);
    assert.match(playit.status().regionNote, /Deutschland.*automatisch/);
  } finally { f.server.close(); }
  playit.setRegion('');
});

test('playit: raw ports refused with TunnelTypeRequiresDescription are created again with a description; Minecraft and Premium tunnels keep the old call', async () => {
  fs.mkdirSync(path.join(process.env.MXB_DATA, 'playit'), { recursive: true });
  fs.writeFileSync(path.join(process.env.MXB_DATA, 'playit', 'playit.toml'), 'secret_key = "abc123"\n');
  const f = await fakeApi({ needsDescription: true });
  try {
    await playit.ensureTunnels('mxbikes', [{ key: 'desc', label: 'MX Bikes', portType: 'udp', tunnelType: null, localPort: null }]);
    const v1 = f.calls.find(c => c.path === '/v1/tunnels/create');
    assert.equal(v1.body.protocol.details.software_description, 'MX Bikes server');
    assert.equal(v1.body.protocol.details.port_type, 'udp');
    assert.deepEqual(v1.body.origin, { type: 'agent', data: { agent_id: 'agent-1', local_ip: '127.0.0.1', local_port: null } });
    await playit.ensureTunnels('minecraft', [{ key: 'game', portType: 'tcp', tunnelType: 'minecraft-java', localPort: 25565 }]);
    assert.equal(f.calls.filter(c => c.path === '/v1/tunnels/create').length, 1, 'Minecraft never takes the v1 call');
  } finally { f.server.close(); }
});

test('playit: a tunnel that does not forward to the game port is corrected and keeps its address', async () => {
  fs.mkdirSync(path.join(process.env.MXB_DATA, 'playit'), { recursive: true });
  fs.writeFileSync(path.join(process.env.MXB_DATA, 'playit', 'playit.toml'), 'secret_key = "abc123"\n');
  const spec = [{ key: 'game', portType: 'udp', tunnelType: null, localPort: 30814 }];
  for (const fields of [[], [{ name: 'local_port', value: '54321' }]]) { // no local port: the agent would use the public one
    const f = await fakeApi();
    try {
      f.tunnels.push({ id: 'old', name: 'panel-beammp-game', display_address: 'ab-cd.gl.at.ply.gg:54321', agent_config: { fields } });
      const out = await playit.ensureTunnels('beammp', spec);
      assert.equal(out.game.address, 'ab-cd.gl.at.ply.gg:54321');
      assert.deepEqual(f.calls.filter(c => c.path === '/tunnels/update').map(c => c.body), [{ tunnel_id: 'old', local_ip: '127.0.0.1', local_port: 30814, agent_id: 'agent-1', enabled: true }]);
      await playit.ensureTunnels('beammp', spec);
      assert.equal(f.calls.filter(c => c.path === '/tunnels/update').length, 1, 'a correct tunnel is left alone');
    } finally { f.server.close(); }
  }
  const f = await fakeApi({ updateIgnored: true });
  try {
    f.tunnels.push({ id: 'old', name: 'panel-beammp-game', display_address: 'ab-cd.gl.at.ply.gg:54321', agent_config: { fields: [] } });
    await assert.rejects(playit.ensureTunnels('beammp', spec), /30814/);
  } finally { f.server.close(); }
});

test('playit: Assetto takes one tunnel with two ports (same IP); two old tunnels of an earlier version are replaced', async () => {
  fs.mkdirSync(path.join(process.env.MXB_DATA, 'playit'), { recursive: true });
  fs.writeFileSync(path.join(process.env.MXB_DATA, 'playit', 'playit.toml'), 'secret_key = "abc123"\n');
  const f = await fakeApi();
  try {
    const old = [{ key: 'game', portType: 'udp', tunnelType: null, localPort: null }, { key: 'http', portType: 'udp', tunnelType: null, localPort: null }];
    await playit.ensureTunnels('assetto', old);
    const creates = () => f.calls.filter(c => c.path === '/tunnels/create');
    const before = creates().length;
    const out = await playit.ensureTunnels('assetto', [{ key: 'game', portType: 'udp', portCount: 2, extra: { http: 1 }, tunnelType: null, localPort: null }]);
    const added = creates().slice(before);
    assert.equal(added.length, 1, 'one tunnel instead of two');
    assert.equal(added[0].body.port_count, 2);
    assert.equal(f.calls.filter(c => c.path === '/tunnels/delete').length, 2, 'both old tunnels deleted');
    const host = out.game.address.replace(/:\d+$/, '');
    assert.equal(out.http.address, `${host}:${out.game.port + 1}`);
    assert.equal(out.http.port, out.game.port + 1);
  } finally { f.server.close(); }
});

const key = () => { fs.mkdirSync(path.dirname(claimFile), { recursive: true }); fs.writeFileSync(path.join(path.dirname(claimFile), 'playit.toml'), 'secret_key = "abc123"\n'); };
const forget = async () => { for (const k of ['command', 'startCheckMs', 'restartMs', 'slowRestartMs']) delete playit.cfg[k]; await playit.reset(); };

test('playit: after the three quick tries the agent is still started again, until playit is unlinked', async () => {
  key();
  let launches = 0;
  const count = s => { if (s.running) launches++; };
  playit.agent.events.on('status', count);
  Object.assign(playit.cfg, { command: [process.execPath, ['-e', 'process.exit(3)', '--']], startCheckMs: 2000, restartMs: 10, slowRestartMs: 30 });
  try {
    await assert.rejects(playit.startAgent(), /Code 3/); // the first start after a reboot
    await until(() => launches >= 6);
    assert.match(playit.status().agentError, /alle 5 Minuten/);
    await forget();
    const n = launches;
    await new Promise(r => setTimeout(r, 300));
    assert.equal(launches, n, 'no tries after unlinking');
  } finally { playit.agent.events.off('status', count); await forget(); }
});

test('playit: a lost tunnel is reported after the second look, a new host is taken over, a new port is only reported', async () => {
  const f = await fakeApi();
  const specs = [['mxbikes', UDP]];
  try {
    key();
    await playit.ensureTunnels('mxbikes', UDP);
    const t = f.tunnels[0];
    t.display_address = 'other.gl.at.ply.gg:40000';
    await playit.checkTunnels(specs);
    assert.equal(playit.gameInfo('mxbikes').ports.game.address, 'other.gl.at.ply.gg:40000');
    assert.equal(playit.status().problem, '');
    t.display_address = 'other.gl.at.ply.gg:41000';
    await playit.checkTunnels(specs);
    assert.equal(playit.gameInfo('mxbikes').ports.game.port, 40000);
    assert.match(playit.status().problem, /neuen Port/);
    f.tunnels.length = 0;
    await playit.checkTunnels(specs);
    await playit.checkTunnels(specs);
    assert.match(playit.status().problem, /fehlt/);
    await playit.checkTunnels(specs, true);
    await playit.checkTunnels(specs, true); // two messages at once
    const url = playit.cfg.api;
    playit.cfg.api = 'http://127.0.0.1:1'; // no internet: nothing is changed or reported anew
    const before = playit.status().problem;
    for (let i = 0; i < 3; i++) await playit.checkTunnels(specs, true);
    assert.equal(playit.status().problem, before);
    await playit.checkTunnels(specs); // ZeroTier is back, still no internet
    assert.doesNotMatch(playit.status().problem, /ZeroTier/);
    playit.cfg.api = url;
    playit.disableGame('mxbikes');
    await playit.checkTunnels([]);
    assert.equal(playit.status().problem, '');
    await playit.checkTunnels([], true);
    await playit.checkTunnels([], true);
    assert.match(playit.status().problem, /ZeroTier/);
  } finally { await forget(); f.server.close(); }
});
