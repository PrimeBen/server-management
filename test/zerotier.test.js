const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startPanel } = require('./panel-harness');
const zerotier = require('../server/zerotier');

test('zerotier: the address comes from a ZeroTier adapter only, the network ID is strict', () => {
  const v4 = address => [{ family: 'IPv4', internal: false, address }];
  assert.strictEqual(zerotier.ip({ eth0: v4('192.168.1.2'), ztabc123: v4('10.147.17.5') }), '10.147.17.5');
  assert.strictEqual(zerotier.ip({ 'ZeroTier One [8056c2e21c000001]': v4('10.147.17.6') }), '10.147.17.6');
  assert.strictEqual(zerotier.ip({ eth0: v4('192.168.1.2'), ztabc123: v4('169.254.1.1') }), ''); // joined, not authorised
  const mac = (m, address) => [{ family: 'IPv4', internal: false, address, mac: m }]; // the MAC of a real adapter in f82e2997e470a896
  const two = { ztold: mac('62:11:22:33:44:55', '10.1.1.1'), ztnew: mac('96:5d:16:05:b0:48', '10.2.2.2') };
  assert.strictEqual(zerotier.ip(two, 'f82e2997e470a896'), '10.2.2.2');
  assert.strictEqual(zerotier.ip(two, '166359304eb86361'), '10.1.1.1');
  assert.strictEqual(zerotier.ip(two, ''), '10.1.1.1');
  assert.strictEqual(zerotier.ip(two, '8056c2e21c000001'), '10.1.1.1'); // no match: the first one
  assert.ok(zerotier.validNetwork('8056c2e21c000001'));
  for (const bad of ['', '8056c2e21c00000', '8056c2e21c00000g', '8056c2e21c000001; rm -rf /']) assert.ok(!zerotier.validNetwork(bad), bad);
});

test('zerotier: MX Bikes only, and only once the server is in the network', async t => {
  let flag;
  const panel = await startPanel({
    env: { MXB_TEST_LINUX: '1', NODE_OPTIONS: `--require ${JSON.stringify(path.join(__dirname, 'fake-zerotier.js').replace(/\\/g, '/'))}` },
    setup: data => { flag = path.join(data, 'zt-on'); },
  });
  t.after(() => panel.stop());
  const cookie = await panel.login();
  const send = (p, body) => panel.json('POST', p, body, { cookie });
  const state = async () => (await panel.json('GET', '/api/playit', undefined, { cookie })).json();

  const batFile = () => panel.request('GET', '/api/zerotier/local-file', { cookie });
  assert.strictEqual((await batFile()).status, 400);
  assert.notStrictEqual((await send('/api/g/mxbikes/reach', { mode: 'zerotier' })).status, 200);
  assert.strictEqual((await state()).chosen.mxbikes, undefined);
  assert.notStrictEqual((await send('/api/zerotier', { network: 'abc; reboot' })).status, 200);
  assert.strictEqual((await send('/api/zerotier', { network: ' 8056C2E21C000001 ' })).status, 200);
  assert.strictEqual((await state()).zerotier.network, '8056c2e21c000001');

  fs.writeFileSync(flag, '');
  assert.notStrictEqual((await send('/api/g/minecraft/reach', { mode: 'zerotier' })).status, 200);
  const r = await send('/api/g/mxbikes/reach', { mode: 'zerotier' });
  assert.strictEqual(r.status, 200, r.text);
  assert.match(r.json().zerotier, /^10\.147\.17\.5:\d+$/);
  const s = await state();
  assert.strictEqual(s.via.mxbikes, 'zerotier');
  assert.strictEqual(s.zerotier.ip, '10.147.17.5');
  const check = (await panel.json('GET', '/api/g/mxbikes/check', undefined, { cookie })).json();
  assert.ok(check.checks.some(c => c.name === 'ZeroTier verbunden' && c.ok));
  assert.match(check.address, /^10\.147\.17\.5:/);
  assert.match(check.share, /Nur mit ZeroTier/);
  assert.doesNotMatch(check.share, /playit|nslookup/);
  assert.match(check.joinUrl, /directconnect%2010\.147\.17\.5:/);
  assert.strictEqual(s.zerotier.port, Number(check.address.split(':')[1]));

  assert.strictEqual(check.zeroTierFile, true);
  assert.strictEqual((await batFile()).status, 200);

  // the router refuses: the pick still counts, the port may be forwarded by hand
  assert.notStrictEqual((await send('/api/g/mxbikes/reach', { mode: 'router' })).status, 200);
  assert.strictEqual((await state()).via.mxbikes, 'router');
  const after = (await panel.json('GET', '/api/g/mxbikes/check', undefined, { cookie })).json();
  assert.doesNotMatch(after.share, /ZeroTier|10\.147\.17\.5/);

  assert.strictEqual((await send('/api/g/mxbikes/reach', { mode: 'zerotier' })).status, 200);
  assert.strictEqual((await state()).via.mxbikes, 'zerotier');
});
