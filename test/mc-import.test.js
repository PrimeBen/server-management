const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

process.env.MXB_DATA = require('./tmp')('mxbp-mci-');
const mc = require('../server/games/minecraft');
const files = require('../server/files');
const { find, compare } = require('../server/games/mc-import');
const tmp = require('./tmp');

// tiny NBT: {Data:{Version:{Name}}}
const S = s => { const b = Buffer.from(s); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
const tag = (t, name, payload) => Buffer.concat([Buffer.from([t]), S(name), payload]);
const comp = (name, ...kids) => tag(10, name, Buffer.concat([...kids, Buffer.from([0])]));
const levelDat = v => zlib.gzipSync(comp('', comp('Data', comp('Version', tag(8, 'Name', S(v))))));

const put = (root, rel, data = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const zip = (root, name = 'import.zip') => {
  const out = path.join(tmp('mxbp-mci-zip-'), name);
  execFileSync(files.TAR, ['--format', 'zip', '-cf', out, '-C', root, '.']);
  return out;
};
const server = path.join(process.env.MXB_DATA, 'games', 'minecraft', 'server');
const imp = mc.importer;

test('compare: release numbers only', () => {
  assert.strictEqual(compare('1.20.1', '1.21'), -1);
  assert.strictEqual(compare('26.1', '1.21.11'), 1);
  assert.strictEqual(compare('1.21', '1.21.0'), 0);
  assert.strictEqual(compare('24w14a', '1.21'), null);
  assert.strictEqual(compare('', '1.21'), null);
});

test('find: whole server, wrapper folder, config-only ZIP, nothing', () => {
  const a = tmp('mxbp-mci-a-');
  put(a, 'Srv/world/level.dat'); put(a, 'Srv/config/x.toml'); put(a, 'Srv/mods/m.jar'); put(a, 'Srv/server.properties');
  const r = find(a);
  assert.ok(r.world.endsWith(path.join('Srv', 'world')) && r.config.endsWith(path.join('Srv', 'config')));
  const b = tmp('mxbp-mci-b-');
  put(b, 'level.dat'); put(b, 'region/r.0.0.mca');
  assert.strictEqual(find(b).world, b);
  const c = tmp('mxbp-mci-c-');
  put(c, 'jei/a.json'); put(c, 'c2me.toml');
  assert.strictEqual(find(c).config, c);
  const d = tmp('mxbp-mci-d-');
  put(d, 'mods/m.jar'); put(d, 'server.properties'); put(d, 'ops.json');
  const fd = find(d);
  assert.ok(!fd.world && !fd.config); // a whole server without world or config: ops.json etc. are not configs
  assert.deepStrictEqual(fd.server.map(f => f.name), ['server.properties']); // ...but its server.properties is found
});

test('import: world replaced after a backup, configs merged, everything else untouched', async () => {
  fs.rmSync(server, { recursive: true, force: true });
  put(server, 'world/level.dat', levelDat('1.20.1')); put(server, 'world/old.txt');
  put(server, 'config/keep.toml', 'mine'); put(server, 'config/c2me.toml', 'old');
  put(server, 'ops.json', 'ops');
  const src = tmp('mxbp-mci-src-');
  put(src, 'BensBude/world/level.dat', levelDat('1.21.4')); put(src, 'BensBude/world/region/r.0.0.mca', 'chunk');
  put(src, 'BensBude/config/c2me.toml', 'new'); put(src, 'BensBude/config/jei/j.json', '{}');
  put(src, 'BensBude/ops.json', 'THEIRS'); put(src, 'BensBude/mods/m.jar', 'jar');
  put(src, 'BensBude/server.properties', 'server-port=34746\nlevel-name=Mein Welt\nmotd=hi\nresource-pack=https\\://x.example/p.zip\nrequire-resource-pack=true\nmanagement-server-secret=GEHEIM\nmanagement-server-enabled=true\n');
  put(src, 'BensBude/whitelist.json', '[{"name":"a"}]'); put(src, 'BensBude/banned-players.json', '[{"name":"b"}]'); put(src, 'BensBude/server-icon.png', 'PNG');
  put(server, 'server.properties', 'server-port=25565\nlevel-name=world\nmotd=old\n'); put(server, 'whitelist.json', '[]');
  const info = await imp.analyze(zip(src), 'import.zip');
  assert.strictEqual(info.world.version, '1.21.4');
  assert.strictEqual(info.configs.count, 2);
  assert.deepStrictEqual(info.server.sort(), ['banned-players.json', 'server-icon.png', 'server.properties', 'whitelist.json']);
  const out = await imp.apply({ world: true, configs: true, server: true });
  assert.ok(out.world && out.configs === 2 && out.server.length === 4 && /^.+\.tar\.(gz|zst)$/.test(out.backup));
  const props = fs.readFileSync(path.join(server, 'server.properties'), 'utf8');
  assert.match(props, /^server-port=25565$/m); // the panel's port, not Exaroton's
  assert.match(props, /^level-name=world$/m); // the world sits in the panel's world folder
  assert.match(props, /^motd=hi$/m);
  assert.match(props, /^resource-pack=https\\:\/\/x\.example\/p\.zip$/m);
  assert.match(props, /^require-resource-pack=true$/m);
  assert.ok(!/management-server/.test(props)); // Exaroton's management server is not taken over
  assert.strictEqual(fs.readFileSync(path.join(server, 'whitelist.json'), 'utf8'), '[{"name":"a"}]');
  assert.ok(fs.existsSync(path.join(server, 'banned-players.json')) && fs.existsSync(path.join(server, 'server-icon.png')));
  assert.ok(fs.existsSync(path.join(server, 'world', 'region', 'r.0.0.mca')));
  assert.ok(!fs.existsSync(path.join(server, 'world', 'old.txt')));
  assert.strictEqual(fs.readFileSync(path.join(server, 'config', 'c2me.toml'), 'utf8'), 'new');
  assert.strictEqual(fs.readFileSync(path.join(server, 'config', 'keep.toml'), 'utf8'), 'mine');
  assert.ok(fs.existsSync(path.join(server, 'config', 'jei', 'j.json')));
  assert.strictEqual(fs.readFileSync(path.join(server, 'ops.json'), 'utf8'), 'ops'); // not taken over
  assert.ok(!fs.existsSync(path.join(server, 'mods', 'm.jar')));
  assert.ok(!fs.existsSync(path.join(server, '.import')));
  assert.ok(mc.backups.list().some(b => b.name === out.backup));
  await assert.rejects(() => imp.apply({ world: true }), /nichts zum Importieren/i);
});

test('import: only configs leaves the world; rejects non-zip and empty ZIPs; discard cleans up', async () => {
  const world = fs.readFileSync(path.join(server, 'world', 'level.dat'));
  const src = tmp('mxbp-mci-src2-');
  put(src, 'world/level.dat', levelDat('1.21.4')); put(src, 'config/n.toml', 'n');
  await imp.analyze(zip(src), 'a.zip');
  const out = await imp.apply({ world: false, configs: true, server: false });
  assert.ok(!out.world && !out.backup);
  assert.deepStrictEqual(fs.readFileSync(path.join(server, 'world', 'level.dat')), world);
  await assert.rejects(() => imp.analyze(zip(src), 'a.rar'), /\.zip/);
  const empty = tmp('mxbp-mci-empty-'); put(empty, 'mods/m.jar');
  await assert.rejects(() => imp.analyze(zip(empty), 'e.zip'), /weder eine Welt/);
  assert.ok(!fs.existsSync(path.join(server, '.import')));
  await imp.analyze(zip(src), 'a.zip');
  imp.discard();
  assert.ok(!fs.existsSync(path.join(server, '.import')));
  await assert.rejects(() => imp.apply({ world: true, configs: true }), /nichts zum Importieren/i);
});

test('import: unknown server version gives no note', async () => {
  const src = tmp('mxbp-mci-src3-');
  put(src, 'world/level.dat', levelDat('99.9'));
  fs.mkdirSync(server, { recursive: true });
  const info = await imp.analyze(zip(src), 'a.zip');
  imp.discard();
  assert.strictEqual(info.world.version, '99.9');
  // server version unknown in the test: no comparison, no note
  assert.strictEqual(info.note, '');
});

test('import: while it runs, a second ZIP or a cancel cannot take the files away', async () => {
  const src = tmp('mxbp-mci-src4-');
  put(src, 'world/level.dat', levelDat('1.21.4')); put(src, 'world/region/r.0.0.mca', 'chunk');
  await imp.analyze(zip(src), 'a.zip');
  const running = imp.apply({ world: true });
  assert.throws(() => imp.discard(), /läuft gerade/);
  await assert.rejects(imp.analyze(zip(src), 'b.zip'), /läuft gerade/);
  assert.strictEqual((await running).world, true);
  assert.ok(fs.existsSync(path.join(server, 'world', 'region', 'r.0.0.mca')));
});
