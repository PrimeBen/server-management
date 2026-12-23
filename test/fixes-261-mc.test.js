// Fixes from the 2.6.1 review: Minecraft install/mods/import/backups and MX Bikes archive placing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const tmp = require('./tmp');

process.env.MXB_DATA = tmp('mxbp-f261mc-');
const mc = require('../server/games/minecraft');
const files = require('../server/files');

const root = path.join(process.env.MXB_DATA, 'games', 'minecraft');
const S = path.join(root, 'server'), M = path.join(S, 'mods');
const w = (p, d = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
const read = p => fs.readFileSync(p, 'utf8');
const ls = d => fs.readdirSync(d).sort();
const fresh = (mcVersion = '26.1') => {
  fs.rmSync(root, { recursive: true, force: true });
  if (mcVersion) w(path.join(root, 'state.json'), JSON.stringify({ mcVersion, loaderVersion: '1.0.0', javaMajor: 21 }));
  fs.mkdirSync(M, { recursive: true });
};
const tree = entries => { const d = tmp('mxbp-f261z-'); for (const [k, v] of Object.entries(entries)) w(path.join(d, k), v); return d; };
// stands in for bsdtar: "extracting" copies the prepared folder
const extractAs = async (t, src, fn) => {
  const real = files.extract;
  files.extract = async (_a, dest) => { await new Promise(r => setImmediate(r)); fs.cpSync(src, dest, { recursive: true }); };
  try { return await fn(); } finally { files.extract = real; }
};

// Fake Fabric + Mojang + Modrinth
let base, mojangDown = false;
const jar = (project, gv, deps = []) => ({ id: `${project}-${gv}`, project_id: project, version_type: 'release', version_number: gv, date_published: '2026-01-01',
  dependencies: deps.map(d => ({ project_id: d, dependency_type: 'required' })), game_versions: [gv] });
const full = v => ({ ...v, files: [{ url: `${base}/dl/${v.id}.jar`, filename: `${v.id}.jar`, primary: true, hashes: { sha1: crypto.createHash('sha1').update(`${v.id}.jar`).digest('hex') } }] });
const versions = [...['26.1', '1.21.11'].flatMap(g => [jar('A', g), jar('B', g, ['A']), jar('P7dR8mSH', g)])];
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, base), json = o => res.end(JSON.stringify(o));
  let m;
  if (u.pathname === '/fabric/versions/game') return json([{ version: '26.1', stable: true }, { version: '1.21.11', stable: true }]);
  if (/versions\/(loader|installer)$/.test(u.pathname)) return json([{ version: '1.0.0', stable: true }]);
  if (u.pathname.startsWith('/fabric/')) return res.end('jar');
  if (u.pathname === '/mojang') { if (mojangDown) res.statusCode = 500; return json({ versions: [] }); }
  if (u.pathname.startsWith('/dl/')) return res.end(u.pathname.slice(4));
  if ((m = u.pathname.match(/project\/(\w+)\/version$/))) return json(versions.filter(v => v.project_id === m[1] && v.game_versions[0] === JSON.parse(u.searchParams.get('game_versions'))[0]).map(full));
  if ((m = u.pathname.match(/project\/(\w+)$/))) return json({ title: m[1] });
  if (u.pathname.endsWith('/search')) return json({ total_hits: 1, hits: [{ project_id: 'A', title: 'A' }] });
  if (u.pathname.endsWith('/projects')) return json([]);
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const { hashes } = JSON.parse(body);
    const out = {};
    if (u.pathname.endsWith('/version_files')) for (const v of versions) { const h = crypto.createHash('sha512').update(`${v.id}.jar`).digest('hex'); if (hashes.includes(h)) out[h] = full(v); }
    json(out);
  });
});
test.before(async () => {
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(mc.api, { fabric: `${base}/fabric`, mojang: `${base}/mojang`, modrinth: `${base}/modrinth` });
});
test.after(() => srv.close());

test('damaged state.json: the world is backed up before the newest version is installed', async () => {
  fresh('');
  w(path.join(S, 'world', 'level.dat'));
  await mc.install();
  assert.equal(mc.backups.list().filter(b => /vor-update/.test(b.name)).length, 1);
});

test('Java version unknown for a new game version: the install stops instead of guessing 21', async () => {
  fresh('1.21.11');
  mc.saveSettings({ mcVersion: '26.1' });
  mojangDown = true;
  try { await assert.rejects(mc.install(), /Java-Version/); } finally { mojangDown = false; }
});

test('a version change keeps switched-off mods switched off', async () => {
  fresh('1.21.11');
  await mc.content.install('A');
  await mc.mods.setEnabled('A-1.21.11.jar', false);
  mc.saveSettings({ mcVersion: '26.1' });
  await mc.install();
  assert.ok(ls(M).includes('A-26.1.jar.disabled'), ls(M).join());
});

test('installing a mod switches its required dependency on', async () => {
  fresh();
  await mc.content.install('A');
  await mc.mods.setEnabled('A-26.1.jar', false);
  await mc.content.install('B');
  assert.deepEqual(ls(M), ['A-26.1.jar', 'B-26.1.jar']);
});

test('a jar deleted by hand does not count as installed, and its replacement is managed', async () => {
  fresh();
  await mc.content.install('A');
  fs.rmSync(path.join(M, 'A-26.1.jar'));
  assert.equal((await mc.content.search('')).hits[0].installed, false);
  w(path.join(M, 'A-1.21.11.jar'), 'A-1.21.11.jar');
  const view = await mc.mods.check(true);
  assert.equal(view.mods[0].projectId, 'A');
});

test('upload: ".JAR" shows up in the list, a switched-off mod gets no twin', async () => {
  fresh();
  const up = path.join(tree({ u: 'zz' }), 'u');
  await mc.content.upload(up, 'Cool.JAR');
  assert.deepEqual(mc.content.list().map(m => m.id), ['Cool.jar']);
  await mc.mods.setEnabled('Cool.jar', false);
  await mc.content.upload(up, 'Cool.jar');
  assert.deepEqual(ls(M), ['Cool.jar.disabled']);
});

test('restore after level-name changed: the world comes back under the current name', async () => {
  fresh();
  w(path.join(S, 'world', 'level.dat'), 'saved');
  const name = await mc.backups.create('manuell');
  fs.renameSync(path.join(S, 'world'), path.join(S, 'neu'));
  w(path.join(S, 'server.properties'), 'level-name=neu\n');
  await mc.backups.restore(name);
  assert.equal(read(path.join(S, 'neu', 'level.dat')), 'saved');
});

test('import takes the world server.properties names, and two checks do not mix', async t => {
  fresh();
  const src = tree({ 'alt/level.dat': 'old', 'world/level.dat': 'real', 'server.properties': 'level-name=world\n' });
  await extractAs(t, src, async () => {
    const [, second] = await Promise.allSettled([mc.importer.analyze('a', 'a.zip'), mc.importer.analyze('b', 'b.zip')]);
    assert.match(second.reason?.message || '', /schon eine ZIP/);
    await mc.importer.apply({ world: true });
  });
  assert.equal(read(path.join(S, 'world', 'level.dat')), 'real');
});

test('import: when the backup fails nothing is changed', async t => {
  fresh();
  w(path.join(S, 'world', 'level.dat'), 'mine');
  w(path.join(S, 'server.properties'), 'motd=mine\n');
  w(path.join(root, 'backups'), 'a file, so no backup can be written');
  const src = tree({ 'world/level.dat': 'new', 'server.properties': 'motd=other\n' });
  await extractAs(t, src, async () => {
    await mc.importer.analyze('a', 'a.zip');
    await assert.rejects(mc.importer.apply({ world: true, server: true }));
  });
  assert.equal(read(path.join(S, 'server.properties')), 'motd=mine\n');
});

test('MX Bikes archive: loose files get a folder, a readme alone places nothing, same name twice is refused', () => {
  const place = (entries, name) => { const mods = tmp('mxbp-f261m-'); const placed = files.placeTree(tree(entries), 'track', 'motocross', mods, name); return { placed, listed: files.listInstalled(mods).tracks.map(x => x.file) }; };
  assert.deepEqual(place({ 'terrain.hmp': '1', 'x.trk': '2' }, 'MyTrack').listed, ['MyTrack']);
  const sub = place({ 'terrain.hmp': '1', 'x.trk': '2', 'textures/a.tga': '3' }, 'MyTrack');
  assert.deepEqual(sub.listed, ['MyTrack']);
  for (const f of ['terrain.hmp', 'x.trk', 'textures/a.tga']) assert.ok(fs.existsSync(path.join(sub.placed[0], f)), f);
  const wrapped = place({ 'MyTrack/x.trk': '1', 'readme.txt': '2', '.DS_Store': '3' }, 'n');
  assert.ok(wrapped.listed.includes('MyTrack') && fs.existsSync(path.join(wrapped.placed[0], 'x.trk')));
  assert.deepEqual(place({ 'readme.txt': '1', 'inner.zip': '2' }, 'n').placed, []);
  assert.throws(() => place({ 'a/T.pkz': 'A', 'b/T.pkz': 'BBB' }, 'n'), /zweimal/);
  assert.deepEqual(place({ 'client/T.pkz': 'A', 'server/T.pkz': 'BBB' }, 'n').listed, ['T.pkz']);
});

test('move: the old mod survives a failed copy to another disk', () => {
  const d = tree({ new: 'new', old: 'old' });
  const { renameSync, cpSync } = fs;
  fs.renameSync = (a, b) => { if (a === path.join(d, 'new')) throw Object.assign(new Error('x'), { code: 'EXDEV' }); renameSync(a, b); };
  fs.cpSync = () => { throw new Error('ENOSPC'); };
  try { assert.throws(() => files.move(path.join(d, 'new'), path.join(d, 'old')), /ENOSPC/); } finally { Object.assign(fs, { renameSync, cpSync }); }
  assert.equal(read(path.join(d, 'old')), 'old');
});
