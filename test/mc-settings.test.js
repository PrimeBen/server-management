const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-mcs-'));
const mc = require('../server/games/minecraft');
const { parseNbt, RULES, modernNames } = require('../server/games/mc-settings');

// tiny NBT encoder for fixtures
const S = s => { const b = Buffer.from(s); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
const tag = (t, name, payload) => Buffer.concat([Buffer.from([t]), S(name), payload]);
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i64 = n => { const b = Buffer.alloc(8); b.writeBigInt64BE(n); return b; };
const comp = (name, ...kids) => tag(10, name, Buffer.concat([...kids, Buffer.from([0])]));
const strList = (name, a) => tag(9, name, Buffer.concat([Buffer.from([8]), i32(a.length), ...a.map(S)]));
const levelDat = (rules, extra = []) => zlib.gzipSync(comp('', comp('Data', comp('GameRules', ...Object.entries(rules).map(([k, v]) => tag(8, k, S(v)))),
  comp('DataPacks', strList('Enabled', ['vanilla', 'file/x']), strList('Disabled', ['bundle'])),
  comp('WorldGenSettings', tag(4, 'seed', i64(-123456789012n)), tag(1, 'bonus_chest', Buffer.from([1]))), ...extra)));

const dir = path.join(process.env.MXB_DATA, 'games', 'minecraft', 'server');
fs.mkdirSync(path.join(dir, 'world'), { recursive: true });
const wp = mc.worldPage;

test('NBT reader: fixture, truncation, bad input', () => {
  const r = parseNbt(levelDat({ keepInventory: 'true' }));
  assert.strictEqual(r.Data.GameRules.keepInventory, 'true');
  assert.strictEqual(r.Data.WorldGenSettings.seed, -123456789012n);
  assert.deepStrictEqual([...r.Data.DataPacks.Disabled], ['bundle']);
  assert.throws(() => parseNbt(levelDat({}).subarray(0, 20)));
  assert.throws(() => parseNbt(Buffer.from('nope')));
});

test('rule list and version naming', () => {
  assert.strictEqual(RULES.length, new Set(RULES.map(r => r.key)).size);
  assert.ok(RULES.length >= 55);
  assert.ok(modernNames('26.1') && modernNames('1.21.11') && !modernNames('1.21.4') && !modernNames('1.20.1'));
});

test('view reads rules (legacy and new names), seed, datapacks', () => {
  fs.writeFileSync(path.join(dir, 'world', 'level.dat'), levelDat({ keepInventory: 'true', doDaylightCycle: 'false', randomTickSpeed: '7', 'minecraft:pvp': 'false' }));
  const v = wp.view();
  const rule = k => v.rules.find(r => r.key === k);
  assert.strictEqual(rule('keep_inventory').value, true);
  assert.strictEqual(rule('advance_time').value, false);
  assert.strictEqual(rule('random_tick_speed').value, 7);
  assert.strictEqual(rule('pvp').value, false);
  assert.strictEqual(rule('mob_griefing').known, false);
  assert.strictEqual(v.world.seed, '-123456789012');
  assert.strictEqual(v.world.bonusChest, true);
  assert.deepStrictEqual(v.world.datapacks.enabled, ['vanilla', 'file/x']);
  assert.ok(v.fields.find(f => f.key === 'level-seed').locked);
});

test('save validates, rejects unknown keys, never writes raw text', () => {
  const props = () => fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
  assert.throws(() => wp.save({ props: { 'server-port': 1 } }), /Unbekannte/);
  assert.throws(() => wp.save({ props: { 'op-permission-level': 9 } }), /Zahl von 1 bis 4/);
  assert.throws(() => wp.save({ props: { difficulty: 'nightmare' } }), /ungültig/);
  assert.throws(() => wp.save({ props: { 'level-seed': 'x' } }), /Seed/); // world exists
  wp.save({ props: { difficulty: 'hard', 'spawn-npcs': false, 'rate-limit': '5' } });
  assert.match(props(), /difficulty=hard\n/);
  assert.match(props(), /spawn-npcs=false/);
  // rules only while running
  assert.throws(() => wp.save({ rules: { keep_inventory: true } }), /läuft/);
  assert.throws(() => wp.save({ rules: { 'keep_inventory true\nop x': true } }), /läuft|Unbekannt/);
  // a refused save writes nothing: no half-saved properties next to a rules error
  const before = props();
  assert.throws(() => wp.save({ props: { difficulty: 'peaceful' }, rules: { keep_inventory: true } }), /läuft/);
  assert.equal(props(), before);
});

test('rules and datapacks go to the console as typed commands', () => {
  const sent = [];
  const orig = mc.proc.write, st = mc.proc.status;
  mc.proc.write = c => sent.push(c); mc.proc.status = () => ({ running: true });
  try {
    wp.save({ rules: { keep_inventory: 'true', random_tick_speed: 5 }, datapack: { name: 'bundle', enable: true } });
    assert.deepStrictEqual(sent, ['gamerule keep_inventory true', 'gamerule random_tick_speed 5', 'save-all', 'datapack enable "bundle"']);
    assert.throws(() => wp.save({ rules: { random_tick_speed: '5; stop' } }), /Zahl/);
    assert.throws(() => wp.save({ rules: { evil: true } }), /Unbekannte/);
    assert.throws(() => wp.save({ datapack: { name: 'x" ; stop', enable: true } }), /Datapack/);
    assert.strictEqual(wp.view().rules.find(r => r.key === 'keep_inventory').value, true); // live overlay
  } finally { mc.proc.write = orig; mc.proc.status = st; }
});

test('route shape over HTTP (temp panel, no Minecraft)', async () => {
  const { startPanel } = require('./panel-harness');
  const p = await startPanel();
  try {
    const cookie = await p.login();
    const r = await p.json('GET', '/api/g/minecraft/world', undefined, { cookie });
    assert.strictEqual(r.status, 200);
    const v = r.json();
    assert.ok(Array.isArray(v.rules) && v.rules.length >= 55 && Array.isArray(v.fields) && v.world.exists === false);
    assert.strictEqual((await p.json('GET', '/api/g/mxbikes/world', undefined, { cookie })).status !== 200, true);
  } finally { await p.stop(); }
});
