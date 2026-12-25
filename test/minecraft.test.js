const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

process.env.MXB_DATA = require('./tmp')('mxbp-mc-');
const mc = require('../server/games/minecraft');
const { patchProps, parseProps, parseList, resolve, firstStable } = mc._internal;

const dataDir = path.join(process.env.MXB_DATA, 'games', 'minecraft');
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');

// Fake Fabric meta + Mojang + Modrinth on one port.
async function fakeApis() {
  let base;
  const fake = { apiGone: false, batches: [], known: {}, latest: {}, projects: {} };
  const jars = { a: Buffer.from('jar-a'), b: Buffer.from('jar-b'), c: Buffer.from('jar-c'), api: Buffer.from('fabric-api'), bad: Buffer.from('corrupt') };
  const calls = [];
  const server = http.createServer((req, res) => handle(req, res));
  base = `http://127.0.0.1:${await listen(server)}`;
  const file = (k, hash = sha1(jars[k])) => ({ url: `${base}/dl/${k}.jar`, filename: `${k}-1.0.jar`, primary: true, hashes: { sha1: hash } });
  const versions = {
    // project A: a newer beta and an older release; release must win
    A: [
      { id: 'a2', project_id: 'A', version_type: 'beta', date_published: '2026-05-01', files: [file('a')], dependencies: [] },
      { id: 'a1', project_id: 'A', version_type: 'release', date_published: '2026-04-01', files: [file('a')],
        dependencies: [
          { project_id: 'B', dependency_type: 'required' },
          { version_id: 'c1', project_id: 'C', dependency_type: 'required' },
          { project_id: 'E', dependency_type: 'embedded' },
          { project_id: 'O', dependency_type: 'optional' },
        ] },
    ],
    B: [{ id: 'b1', project_id: 'B', version_type: 'release', date_published: '2026-01-01', files: [file('b')],
      dependencies: [{ project_id: 'C', dependency_type: 'required' }, { project_id: 'A', dependency_type: 'required' }] }],
    C: [{ id: 'c1', project_id: 'C', version_type: 'release', date_published: '2026-01-01', files: [file('c')], dependencies: [] }],
    P7dR8mSH: [{ id: 'f1', project_id: 'P7dR8mSH', version_type: 'release', date_published: '2026-01-01', files: [file('api')], dependencies: [] }],
    // good root file downloads first, its dependency then fails the sha1 check
    ROOTBAD: [{ id: 'r1', project_id: 'ROOTBAD', version_type: 'release', date_published: '2026-01-01', files: [{ ...file('c'), filename: 'good-1.0.jar' }],
      dependencies: [{ project_id: 'BAD', dependency_type: 'required' }] }],
    BAD: [{ id: 'x1', project_id: 'BAD', version_type: 'release', date_published: '2026-01-01', files: [file('bad', 'ffff')], dependencies: [] }],
  };
  const byId = Object.fromEntries(Object.values(versions).flat().map(v => [v.id, v]));
  function handle(req, res) {
    calls.push(req.url);
    const u = new URL(req.url, base);
    const json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.headers['user-agent'] !== 'mxb-panel/2.0 (multi-game server panel)') { res.statusCode = 400; return res.end(); }
    if (u.pathname === '/fabric/versions/game') return json([{ version: '26.2-snapshot-1', stable: false }, { version: '26.1', stable: true }, { version: '1.21.11', stable: true }]);
    if (u.pathname === '/fabric/versions/loader') return json([{ version: '0.18.0-beta', stable: false }, { version: '0.17.3', stable: true }]);
    if (u.pathname === '/fabric/versions/installer') return json([{ version: '1.2.0', stable: false }, { version: '1.1.0', stable: true }]);
    if (u.pathname.startsWith('/fabric/versions/loader/')) return res.end('launcher:' + u.pathname);
    if (u.pathname === '/mojang/manifest.json') return json({ versions: [{ id: '26.1', url: `${base}/mojang/26.1.json` }] });
    if (u.pathname === '/mojang/26.1.json') return json({ javaVersion: { majorVersion: 25 } });
    if (u.pathname.startsWith('/dl/')) {
      if (fake.brokenC && u.pathname === '/dl/c.jar') { res.statusCode = 500; return res.end(); }
      return res.end(jars[path.basename(u.pathname, '.jar')]);
    }
    let m;
    if ((m = u.pathname.match(/^\/modrinth\/project\/(\w+)\/version$/))) {
      assert.deepEqual(JSON.parse(u.searchParams.get('loaders')), ['fabric']);
      const gv = JSON.parse(u.searchParams.get('game_versions'))[0];
      if (gv === '26.1') return json(versions[m[1]] || []);
      // another game version: only Fabric API and C have a build there
      if (m[1] === 'P7dR8mSH' && fake.apiGone) return json([]);
      return json(['P7dR8mSH', 'C'].includes(m[1]) ? versions[m[1]] : []);
    }
    if ((m = u.pathname.match(/^\/modrinth\/project\/(\w+)$/))) return json({ title: `Mod ${m[1]}` });
    if ((m = u.pathname.match(/^\/modrinth\/version\/(\w+)$/))) return json(byId[m[1]]);
    if (u.pathname === '/modrinth/search') {
      return json({ total_hits: 2, query: u.searchParams.get('query'), facets: u.searchParams.get('facets'), hits: [
        { project_id: 'A', title: 'Mod A', description: 'd', icon_url: 'i', downloads: 5, server_side: 'required' },
        { project_id: 'Z', title: 'Client only', server_side: 'unsupported' },
      ] });
    }
    if (u.pathname.startsWith('/modrinth/version_files')) { // batch calls: answers come from fake.known / fake.latest
      let body = '';
      req.on('data', c => { body += c; });
      return req.on('end', () => {
        const b = JSON.parse(body);
        fake.batches.push({ path: u.pathname, body: b });
        const src = u.pathname.endsWith('/update') ? fake.latest : fake.known;
        json(Object.fromEntries(b.hashes.filter(h => src[h]).map(h => [h, src[h]])));
      });
    }
    if (u.pathname === '/modrinth/projects') return json(JSON.parse(u.searchParams.get('ids')).filter(i => fake.projects[i]).map(i => fake.projects[i]));
    res.statusCode = 404; res.end();
  }
  Object.assign(mc.api, { fabric: `${base}/fabric`, mojang: `${base}/mojang/manifest.json`, modrinth: `${base}/modrinth` });
  return Object.assign(fake, { server, calls, jars, versions, base });
}

test('minecraft: hanging connections end with a clear message and release the install lock', async () => {
  // headers and a few bytes, then nothing: the connection stays open
  const socks = new Set();
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Length': 1000 }); res.write('{"a'); });
  server.on('connection', s => { socks.add(s); s.on('close', () => socks.delete(s)); });
  const base = `http://127.0.0.1:${await listen(server)}`;
  const { meta, idle } = mc.limits;
  const fabric = mc.api.fabric;
  Object.assign(mc.limits, { meta: 300, idle: 300 });
  try {
    await assert.rejects(mc._internal.getBuffer(`${base}/x.jar`), /^Error: Download hängt, bitte noch mal versuchen$/);
    await assert.rejects(mc._internal.getJson(`${base}/v`), /antwortet nicht/);
    mc.api.fabric = `${base}/fabric`;
    await assert.rejects(mc.install(), /antwortet nicht/);
    await assert.rejects(mc.install(), /antwortet nicht/, 'not "Läuft schon": the lock was released');
  } finally {
    Object.assign(mc.limits, { meta, idle });
    mc.api.fabric = fabric;
    for (const s of socks) s.destroy();
    server.close();
  }
});

test('minecraft: stable version selection', () => {
  assert.equal(firstStable([{ version: 'x', stable: false }, { version: 'y', stable: true }, { version: 'z', stable: true }]), 'y');
  assert.equal(firstStable([]), undefined);
});

test('minecraft: server.properties rewrite keeps unknown keys and comments', () => {
  const src = '#Minecraft server properties\n#Sat Dec 20\nspawn-protection=16\nmotd=Old\nwhite-list=true\nlevel-seed=\n';
  const out = patchProps(src, { motd: 'Neu=Server', 'white-list': 'false', 'server-port': 25565 });
  assert.equal(out, '#Minecraft server properties\n#Sat Dec 20\nspawn-protection=16\nmotd=Neu=Server\nwhite-list=false\nlevel-seed=\nserver-port=25565\n');
  assert.deepEqual(parseProps(out), { 'spawn-protection': '16', motd: 'Neu=Server', 'white-list': 'false', 'level-seed': '', 'server-port': '25565' });
});

test('minecraft: saveSettings writes white-list explicitly and validates', () => {
  const file = path.join(dataDir, 'server', 'server.properties');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'enable-rcon=false\nmotd=x\n');
  mc.saveSettings({ motd: 'Hallo', 'online-mode': 'false', memoryMb: '2048' });
  assert.ok(!fs.existsSync(path.join(dataDir, 'state.json')) || !('memoryMb' in JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'))), 'no second RAM setting');
  const p = parseProps(fs.readFileSync(file, 'utf8'));
  assert.equal(p['enable-rcon'], 'false');
  assert.equal(p.motd, 'Hallo');
  assert.equal(p['white-list'], 'false');
  assert.equal(p['online-mode'], 'false');
  assert.equal(p['server-port'], '25565');
  assert.ok(!('pvp' in p));
  assert.throws(() => mc.saveSettings({ 'max-players': 'abc' }), /Zahl/);
  assert.throws(() => mc.saveSettings({ gamemode: 'god' }), /Spielmodus/);
  const fields = mc.settingsFields();
  assert.equal(fields.find(f => f.key === 'memoryMb'), undefined); // RAM moved to the general settings
  mc.saveSettings({ pvp: 'false', 'spawn-protection': '0', hardcore: true });
  const p2 = parseProps(fs.readFileSync(file, 'utf8'));
  assert.equal(p2.pvp, 'false');
  assert.equal(p2['spawn-protection'], '0');
  assert.equal(p2.hardcore, 'true');
  assert.throws(() => mc.saveSettings({ 'simulation-distance': '99' }), /^Error: Simulationsweite \(Chunks\): bitte eine Zahl von 2 bis 32$/);
  // a value out of range set by hand in server.properties does not block saving the other fields
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + 'view-distance=64\n');
  mc.saveSettings({ 'view-distance': '64', motd: 'Neu' });
  assert.equal(parseProps(fs.readFileSync(file, 'utf8')).motd, 'Neu');
  assert.equal(parseProps(fs.readFileSync(file, 'utf8'))['view-distance'], '64');
  assert.throws(() => mc.saveSettings({ 'view-distance': '65' }), /Sichtweite/);
  assert.equal(fields.find(f => f.key === 'white-list').value, false);
});

test('minecraft: javaBin finds the JDK folder for the major version', () => {
  if (process.platform === 'win32') return assert.equal(mc._internal.javaBin(25), 'java');
  const root = require('./tmp')('jvm-');
  for (const d of ['java-21-openjdk-arm64', 'java-25-openjdk-arm64']) {
    fs.mkdirSync(path.join(root, d, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, d, 'bin', 'java'), '');
  }
  assert.equal(mc._internal.javaBin(25, root), path.join(root, 'java-25-openjdk-arm64', 'bin', 'java'));
  // no Java 17: the next newer one runs it; nothing new enough: plain "java"
  assert.equal(mc._internal.javaBin(17, root), path.join(root, 'java-21-openjdk-arm64', 'bin', 'java'));
  assert.equal(mc._internal.javaBin(26, root), 'java');
  fs.mkdirSync(path.join(root, 'java-1.25.0-openjdk-arm64', 'bin'), { recursive: true }); // Ubuntu's symlink name, no java inside here
  assert.equal(mc._internal.javaBin(22, root), path.join(root, 'java-25-openjdk-arm64', 'bin', 'java'));
});

test('minecraft: java on PATH counts when its version is new enough', () => {
  const { parseJavaMajor, pathJavaMajor, pathJava } = mc._internal;
  assert.equal(parseJavaMajor('openjdk version "21.0.2" 2024-01-16\nOpenJDK Runtime Environment'), 21);
  assert.equal(parseJavaMajor('java version "1.8.0_402"'), 8);
  assert.equal(parseJavaMajor('openjdk version "25" 2025-09-16'), 25);
  assert.equal(parseJavaMajor(''), 0);
  const { run } = pathJava;
  let calls = 0;
  try {
    pathJava.run = () => { calls++; return { stderr: 'openjdk version "25.0.1" 2025-10-21' }; };
    pathJava.at = 0;
    assert.equal(pathJavaMajor(), 25);
    assert.equal(pathJavaMajor(), 25);
    assert.equal(calls, 1, 'cached');
    pathJava.run = () => { throw Object.assign(new Error('spawn java ENOENT'), { code: 'ENOENT' }); };
    pathJava.at = 0;
    assert.equal(pathJavaMajor(), 0);
    if (process.platform !== 'win32') {
      const empty = require('./tmp')('jvm-');
      pathJava.run = () => ({ stderr: 'openjdk version "21.0.2"' });
      pathJava.at = 0;
      assert.equal(mc._internal.findJava(21, empty), 'java');
      assert.equal(mc._internal.findJava(25, empty), '');
    }
  } finally { pathJava.run = run; pathJava.at = 0; }
});

test('minecraft: list output parsing', () => {
  assert.deepEqual(parseList('[12:00:01] [Server thread/INFO]: There are 2 of a max of 20 players online: Steve, Alex'), [{ name: 'Steve' }, { name: 'Alex' }]);
  assert.deepEqual(parseList('[Server thread/INFO]: There are 0 of a max of 20 players online:'), []);
  assert.deepEqual(parseList('There are 1 of a max 10 players online: Bob'), [{ name: 'Bob' }]);
  assert.equal(parseList('[Server thread/INFO]: Done (3.2s)!'), null);
});

test('minecraft: players() is [] when not running', async () => {
  assert.deepEqual(await mc.players(), []);
});

test('minecraft: install, dependency resolution, search, remove', async () => {
  const { server, calls, jars } = await fakeApis();
  try {
    const steps = [];
    const v = await mc.install(() => {}, s => steps.push(s));
    assert.equal(v, '26.1 (Fabric 0.17.3)');
    assert.ok(calls.includes('/fabric/versions/loader/26.1/0.17.3/1.1.0/server/jar'));
    const sdir = path.join(dataDir, 'server');
    assert.equal(fs.readFileSync(path.join(sdir, 'eula.txt'), 'utf8'), 'eula=true\n');
    assert.match(fs.readFileSync(path.join(sdir, 'server.properties'), 'utf8'), /white-list=false/);
    assert.ok(fs.existsSync(path.join(sdir, 'mods', 'api-1.0.jar')), 'Fabric API installed');
    const c = mc.checks();
    assert.equal(c.installed, true);
    assert.equal(c.version, '26.1 (Fabric 0.17.3)');
    if (process.platform !== 'win32' && !mc._internal.findJava(25)) assert.deepEqual(c.missing, ['Java 25 (openjdk-25-jre-headless)']);

    // resolve: release over newer beta, recursive, dedupe (C twice, A cycle), skip embedded/optional
    const r = await resolve('A', '26.1');
    assert.deepEqual(r.map(x => x.id), ['a1', 'b1', 'c1']);

    const names = await mc.content.install('A');
    assert.deepEqual(names, ['Mod A', 'Mod B', 'Mod C']);
    for (const k of ['a', 'b', 'c']) assert.deepEqual(fs.readFileSync(path.join(sdir, 'mods', `${k}-1.0.jar`)), jars[k]);
    assert.ok(!calls.some(u => /project\/(E|O)\//.test(u)), 'embedded/optional not fetched');
    assert.deepEqual(mc.content.list().map(m => m.id).sort(), ['a-1.0.jar', 'api-1.0.jar', 'b-1.0.jar', 'c-1.0.jar']);

    await assert.rejects(mc.content.install('BAD'), /Prüfsumme/);
    assert.ok(!fs.existsSync(path.join(sdir, 'mods', 'bad-1.0.jar')));
    const before = fs.readdirSync(path.join(sdir, 'mods')).sort();
    await assert.rejects(mc.content.install('ROOTBAD'), /Prüfsumme/);
    assert.deepEqual(fs.readdirSync(path.join(sdir, 'mods')).sort(), before, 'verified dependency not written when another file fails');
    await assert.rejects(mc.content.install('NONE'), /keine Fabric-Version/);

    const s = await mc.content.search('mod a', 0);
    assert.deepEqual(s.hits, [{ id: 'A', name: 'Mod A', description: 'd', icon: 'i', downloads: 5, installed: true }]);
    const searchUrl = new URL(calls.find(u => u.startsWith('/modrinth/search')), 'http://x');
    assert.deepEqual(JSON.parse(searchUrl.searchParams.get('facets')), [['project_type:mod'], ['categories:fabric'], ['versions:26.1']]);

    // B24: names with characters safeFile() would replace are deleted by their exact name
    fs.writeFileSync(path.join(sdir, 'mods', "odd [1]!&'.jar"), 'x');
    await mc.content.remove("odd [1]!&'.jar");
    assert.ok(!fs.existsSync(path.join(sdir, 'mods', "odd [1]!&'.jar")));
    await assert.rejects(mc.content.remove('gibtsnicht.jar'), /Mod nicht gefunden/);
    await assert.rejects(mc.content.remove('../state.json'), /Mod nicht gefunden/);
    await mc.content.remove('b-1.0.jar');
    assert.ok(!fs.existsSync(path.join(sdir, 'mods', 'b-1.0.jar')));
    assert.ok(!('B' in JSON.parse(fs.readFileSync(path.join(dataDir, 'mods.json'), 'utf8'))));

    const up = path.join(process.env.MXB_DATA, 'x.jar');
    fs.writeFileSync(up, 'u');
    await mc.content.upload(up, 'my mod.jar');
    assert.equal(mc.content.list().find(m => m.id === 'my mod.jar').detail, 'hochgeladen');
    await assert.rejects(mc.content.upload(up, 'evil.txt'), /\.jar/);
  } finally { server.close(); }
});

test('minecraft: start refuses before install in a fresh data dir is covered by checks; tunnels/ports', () => {
  assert.deepEqual(mc.tunnels(), [{ key: 'game', label: 'Minecraft', portType: 'tcp', tunnelType: 'minecraft-java', localPort: 25565 }]);
  assert.deepEqual(mc.routerPorts(), [{ proto: 'tcp', port: 25565 }]);
  assert.match(mc.connectHint('abc.playit.gg:12345'), /abc\.playit\.gg:12345/);
});

const sdir = () => path.join(dataDir, 'server');
const writeWorld = (text) => {
  fs.mkdirSync(path.join(sdir(), 'world', 'region'), { recursive: true });
  fs.writeFileSync(path.join(sdir(), 'world', 'level.dat'), text);
  fs.writeFileSync(path.join(sdir(), 'world', 'region', 'r.0.0.mca'), 'chunk');
};

test('minecraft: backup create/list/restore round trip', async () => {
  fs.rmSync(path.join(dataDir, 'backups'), { recursive: true, force: true });
  writeWorld('v1');
  fs.mkdirSync(path.join(sdir(), 'world_nether'), { recursive: true });
  fs.writeFileSync(path.join(sdir(), 'world_nether', 'n.dat'), 'nether');
  const name = await mc.backups.create('manuell');
  assert.match(name, /^welt-\d{4}-\d\d-\d\d_\d{4}-manuell\.tar\.(gz|zst)$/);
  const list = mc.backups.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, name);
  assert.ok(list[0].size > 0 && list[0].date);
  assert.ok(!fs.readdirSync(path.join(dataDir, 'backups')).some(f => f.endsWith('.tmp')));
  assert.equal(mc.backups.file(name), path.join(dataDir, 'backups', name));

  writeWorld('v2');
  fs.rmSync(path.join(sdir(), 'world_nether'), { recursive: true });
  fs.writeFileSync(path.join(sdir(), 'world', 'extra.dat'), 'new');
  await mc.backups.restore(name);
  assert.equal(fs.readFileSync(path.join(sdir(), 'world', 'level.dat'), 'utf8'), 'v1');
  assert.ok(!fs.existsSync(path.join(sdir(), 'world', 'extra.dat')), 'old world removed first');
  assert.equal(fs.readFileSync(path.join(sdir(), 'world_nether', 'n.dat'), 'utf8'), 'nether');
  const safety = mc.backups.list().find(b => b.name.includes('vor-wiederherstellung'));
  assert.ok(safety, 'safety backup made');

  await assert.rejects(mc.backups.restore('../x'), /nicht gefunden/);
  await assert.rejects(mc.backups.restore('nope.tar.gz'), /nicht gefunden/);
  assert.throws(() => mc.backups.file('../state.json'), /nicht gefunden/);
  mc.backups.remove(safety.name);
  assert.equal(mc.backups.list().length, 1);
});

test('minecraft: only automatic backups are limited to 10, restore refuses while running', async () => {
  fs.rmSync(path.join(dataDir, 'backups'), { recursive: true, force: true });
  writeWorld('x');
  const old = Date.now() / 1000 - 100000;
  const manual = await mc.backups.create('manuell');
  fs.utimesSync(path.join(dataDir, 'backups', manual), old - 10, old - 10); // oldest of all
  for (let i = 0; i < 10; i++) {
    const n = await mc.backups.create('auto');
    fs.utimesSync(path.join(dataDir, 'backups', n), old + i, old + i);
  }
  const oldest = mc.backups.list().filter(b => b.name.includes('-auto')).at(-1).name;
  const newest = await mc.backups.create('auto');
  const names = mc.backups.list().map(b => b.name);
  assert.equal(names.filter(n => n.includes('-auto')).length, 10);
  assert.equal(names[0], newest);
  assert.ok(!names.includes(oldest));
  assert.ok(names.includes(manual), 'manual backup kept');

  const { status } = mc.proc;
  mc.proc.status = () => ({ running: true, since: 1 });
  try { await assert.rejects(mc.backups.restore(newest), /Stoppe/); }
  finally { mc.proc.status = status; }
});

test('minecraft: daily backup only when the server ran since the last one', () => {
  const { dailyDue } = mc._internal;
  const at = h => new Date(2026, 11, 20, h);
  const day = at(5).toDateString();
  assert.equal(dailyDue({}, at(5), false), true, 'first backup');
  assert.equal(dailyDue({}, at(3), true), false, 'not before 4');
  assert.equal(dailyDue({ lastBackupDay: day, lastBackupAt: 1, lastRunAt: 5 }, at(5), true), false, 'once a day');
  assert.equal(dailyDue({ lastBackupDay: 'x', lastBackupAt: 10, lastRunAt: 5 }, at(5), false), false, 'no play since');
  assert.equal(dailyDue({ lastBackupDay: 'x', lastBackupAt: 10, lastRunAt: 5 }, at(5), true), true, 'running now');
  assert.equal(dailyDue({ lastBackupDay: 'x', lastBackupAt: 10, lastRunAt: 20 }, at(5), false), true, 'played since');
});

test('minecraft: a broken backup archive leaves the world in place and names the safety backup', async () => {
  fs.rmSync(path.join(dataDir, 'backups'), { recursive: true, force: true });
  writeWorld('aktuell');
  fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'backups', 'kaputt.tar.gz'), 'kein Archiv');
  await assert.rejects(mc.backups.restore('kaputt.tar.gz'), /Wiederherstellen fehlgeschlagen: .*Backup „welt-[^“]+-vor-wiederherstellung\.tar\.(gz|zst)“ gesichert/);
  assert.equal(fs.readFileSync(path.join(sdir(), 'world', 'level.dat'), 'utf8'), 'aktuell');
  assert.ok(!fs.existsSync(path.join(sdir(), '.wiederherstellung')));
  await mc.backups.create('manuell'); // not blocked: the lock was released
});

test('minecraft: admin lists parse server JSON files', async () => {
  for (const f of ['whitelist.json', 'ops.json', 'banned-players.json']) fs.rmSync(path.join(sdir(), f), { force: true });
  assert.deepEqual(mc.admin.lists().whitelist, []);
  fs.writeFileSync(path.join(sdir(), 'whitelist.json'), JSON.stringify([{ uuid: 'u1', name: 'Steve' }, { uuid: 'u2', name: 'Alex' }]));
  fs.writeFileSync(path.join(sdir(), 'ops.json'), JSON.stringify([{ uuid: 'u1', name: 'Steve', level: 4, bypassesPlayerLimit: false }]));
  fs.writeFileSync(path.join(sdir(), 'banned-players.json'), JSON.stringify([{ uuid: 'u3', name: 'Griefer', reason: 'x' }]));
  await mc.admin.setWhitelist(true);
  assert.deepEqual(mc.admin.lists(), { whitelist: ['Steve', 'Alex'], ops: ['Steve'], banned: ['Griefer'], whitelistOn: true });
  await mc.admin.setWhitelist(false);
  assert.equal(mc.admin.lists().whitelistOn, false);
});

test('minecraft: admin actions validate and write commands when running', async () => {
  await assert.rejects(mc.admin.action('op', 'Steve'), /muss dafür laufen/);
  const { status, write } = mc.proc;
  const sent = [];
  mc.proc.status = () => ({ running: true, since: 1 });
  mc.proc.write = t => sent.push(t);
  try {
    await assert.rejects(mc.admin.action('op', 'a; stop'), /Spielername/);
    await assert.rejects(mc.admin.action('op', 'ab'), /Spielername/);
    await assert.rejects(mc.admin.action('nuke', 'Steve'), /Unbekannte/);
    await mc.admin.action('whitelist-add', 'Steve_1');
    await mc.admin.action('whitelist-remove', 'Steve_1');
    await mc.admin.action('ban', 'Griefer');
    await mc.admin.action('kick', 'Griefer');
    await mc.admin.setWhitelist(true);
    assert.deepEqual(sent, ['whitelist add Steve_1', 'whitelist remove Steve_1', 'ban Griefer', 'kick Griefer', 'whitelist on']);
  } finally { Object.assign(mc.proc, { status, write }); }
});

test('minecraft: the whitelist switch keeps settings changed while the server runs', async () => {
  const file = path.join(sdir(), 'server.properties');
  fs.writeFileSync(file, 'motd=Neu\nwhite-list=false\n');
  const { status, write } = mc.proc;
  mc.proc.status = () => ({ running: true, since: 1 });
  // the real server rewrites the file with the values it started with
  mc.proc.write = () => setTimeout(() => fs.writeFileSync(file, 'motd=Alt\nwhite-list=true\n'), 200);
  try {
    await mc.admin.setWhitelist(true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'motd=Neu\nwhite-list=true\n');
  } finally { Object.assign(mc.proc, { status, write }); }
});

test('minecraft: backup while running flushes the world and turns saving back on', async () => {
  writeWorld('live');
  const { status, write } = mc.proc;
  const sent = [];
  mc.proc.status = () => ({ running: true, since: 1 });
  mc.proc.write = t => { sent.push(t); if (t === 'save-all flush') setImmediate(() => mc.proc.events.emit('log', '[Server thread/INFO]: Saved the game')); };
  try {
    const name = await mc.backups.create('');
    assert.match(name, /^welt-\d{4}-\d\d-\d\d_\d{4}(-\d+)?\.tar\.(gz|zst)$/);
    assert.deepEqual(sent, ['save-off', 'save-all flush', 'save-on']);
  } finally { Object.assign(mc.proc, { status, write }); }
});

test('minecraft: start is refused while a restore runs; level-name ".." never points at the server folder', async () => {
  fs.rmSync(path.join(dataDir, 'backups'), { recursive: true, force: true });
  writeWorld('r1');
  const name = await mc.backups.create('t');
  const { start } = mc.proc;
  mc.proc.start = () => { throw new Error('would spawn java'); };
  try {
    const restore = mc.backups.restore(name);
    assert.throws(() => mc.start(), /wiederhergestellt/);
    await restore;
  } finally { mc.proc.start = start; }

  const props = fs.readFileSync(path.join(sdir(), 'server.properties'), 'utf8');
  fs.writeFileSync(path.join(sdir(), 'server.properties'), props + 'level-name=..\n');
  try {
    await mc.backups.restore(name);
    assert.ok(fs.existsSync(path.join(sdir(), 'server.properties')), 'server folder still there');
    assert.equal(fs.readFileSync(path.join(sdir(), 'world', 'level.dat'), 'utf8'), 'r1');
  } finally { fs.writeFileSync(path.join(sdir(), 'server.properties'), props); }
});

test('minecraft: server.properties values are escaped as Java reads them (backslash, umlauts) and read back plain', () => {
  const out = patchProps('motd=x\nserver-port=25565\n', { motd: 'Bens Server: Grüße C:\\' });
  // a raw trailing backslash would make Java join the next line (server-port) into the motd
  assert.equal(out, 'motd=Bens Server: Gr\\u00fc\\u00dfe C:\\\\\nserver-port=25565\n');
  assert.deepEqual(parseProps(out), { motd: 'Bens Server: Grüße C:\\', 'server-port': '25565' });
  // as Minecraft itself rewrites the file
  assert.equal(parseProps('motd=A\\: B \\u00A7c\\=').motd, 'A: B §c=');
});

test('minecraft: no start while an install runs (e.g. schedule or boot start during an update)', async () => {
  let release;
  const server = http.createServer((req, res) => { release = () => { res.statusCode = 503; res.end(); }; });
  const port = await listen(server);
  const old = mc.api.fabric;
  mc.api.fabric = `http://127.0.0.1:${port}`;
  try {
    const installing = mc.install();
    await new Promise(r => setTimeout(r, 50));
    assert.throws(() => mc.start(), /installiert, bitte kurz warten/);
    await assert.rejects(mc.install(), /Läuft schon/);
    release();
    await assert.rejects(installing);
  } finally { mc.api.fabric = old; server.close(); }
});

test('minecraft: "Aktualisieren" keeps the version; a version change backs up the world and reloads the mods', async () => {
  const fake = await fakeApis();
  const sd = sdir();
  const mods = () => fs.readdirSync(path.join(sd, 'mods')).sort();
  const st = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  try {
    fs.rmSync(path.join(dataDir, 'backups'), { recursive: true, force: true });
    fs.rmSync(path.join(sd, 'mods'), { recursive: true, force: true });
    fs.rmSync(path.join(dataDir, 'mods.json'), { force: true });
    mc.saveSettings({ mcVersion: '' });
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ ...st(), mcVersion: '1.21.11', loaderVersion: '0.16.0' }));
    writeWorld('alt');
    // empty field: stays on the installed 1.21.11, only the loader is updated, no backup
    assert.equal(await mc.install(), '1.21.11 (Fabric 0.17.3)');
    assert.equal(st().mcVersion, '1.21.11');
    assert.deepEqual(mc.backups.list(), []);
    await mc.content.install('C');
    fs.writeFileSync(path.join(sd, 'mods', 'eigene.jar'), 'upload');

    // change to 26.1: backup first, C again, uploaded jar moved away
    mc.saveSettings({ mcVersion: '26.1' });
    assert.deepEqual([mc.checks().mcVersion, mc.checks().wanted], ['1.21.11', '26.1']);
    const v = await mc.install();
    assert.match(v, /^26\.1 \(Fabric 0\.17\.3\)\. Hochgeladene Mods .*eigene\.jar/);
    assert.equal(st().mcVersion, '26.1');
    assert.ok(mc.backups.list().some(b => /-vor-update\.tar\.(gz|zst)$/.test(b.name)), 'backup before the update');
    assert.deepEqual(mods(), ['api-1.0.jar', 'c-1.0.jar']);
    assert.ok(fs.existsSync(path.join(sd, 'mods-deaktiviert', 'eigene.jar')));
    await mc.content.install('A'); // A, B, C on 26.1

    // back to 1.21.11: A and B have no build there and are reported
    mc.saveSettings({ mcVersion: '1.21.11' });
    const back = await mc.install();
    assert.match(back, /keine passende Version von: Mod A, Mod B\./);
    assert.deepEqual(mods(), ['api-1.0.jar', 'c-1.0.jar']);
    assert.match(mc.checks().note, /Mod A/);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, 'mods.json'), 'utf8'))).sort(), ['C', 'P7dR8mSH']);

    // a download error is not reported as "no version"
    mc.saveSettings({ mcVersion: '26.1' });
    fake.brokenC = true;
    const err = await mc.install();
    fake.brokenC = false;
    assert.match(err, /Konnte nicht geladen werden: Mod C \(Download fehlgeschlagen \(500\)/);
    assert.doesNotMatch(err, /keine passende Version von: .*Mod C/);

    // Fabric API missing: clear error, server counts as installed, note stays
    mc.saveSettings({ mcVersion: '1.21.11' });
    fake.apiGone = true;
    await assert.rejects(mc.install(), /Server installiert, aber Fabric API fehlt/);
    assert.equal(mc.checks().installed, true);
    assert.match(mc.checks().note, /Fabric API fehlt/);
  } finally { fake.server.close(); }
});

test('minecraft: two mod installs at once both end up in mods.json; no mod install during the server install', async () => {
  const fake = await fakeApis();
  try {
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')), mcVersion: '26.1', wantedVersion: '' }));
    fs.writeFileSync(path.join(dataDir, 'mods.json'), '{}');
    await Promise.all([mc.content.install('C'), mc.content.install('P7dR8mSH')]);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, 'mods.json'), 'utf8'))).sort(), ['C', 'P7dR8mSH']);
    const inst = mc.install();
    await assert.rejects(mc.content.install('C'), /Gerade wird Minecraft installiert/);
    await inst;
  } finally { fake.server.close(); }
});

test('minecraft: player polling stays out of the console; /stop in the game is no crash', async () => {
  // stands in for the server: answers "list", ends with 0 on "quit" (no stop line) or after "Stopping the server" on "ingame-stop"
  const script = `require('readline').createInterface({ input: process.stdin }).on('line', l => {
    if (l === 'list') console.log('[12:00:00] [Server thread/INFO]: There are 1 of a max of 20 players online: Steve');
    if (l === 'quit') process.exit(0);
    if (l === 'ingame-stop') { console.log('[12:00:01] [Server thread/INFO]: Stopping the server'); setTimeout(() => process.exit(0), 50); }
  });`;
  const ended = () => new Promise(r => mc.proc.events.on('status', function f(s) { if (!s.running) { mc.proc.events.off('status', f); r(); } }));
  mc.proc.log.length = 0;
  mc.proc.start(process.execPath, ['-e', script]);
  try {
    assert.deepEqual(await mc.players(), [{ name: 'Steve' }]);
    assert.deepEqual(await Promise.all([mc.players(), mc.players()]), [[{ name: 'Steve' }], [{ name: 'Steve' }]]);
    await new Promise(r => setTimeout(r, 300)); // a second reply would arrive by now
    assert.ok(!mc.proc.log.some(l => l.includes('There are')), 'list replies not in the console');
    await mc.command('list'); // typed by the user, no players() waiting: shown
    await new Promise(r => setTimeout(r, 300));
    assert.ok(mc.proc.log.some(l => l.includes('There are')));
    let e = ended();
    await mc.command('quit');
    await e;
    assert.equal(mc.proc.wasStopped(), false, 'exit 0 without a stop line counts as a crash');
    mc.proc.start(process.execPath, ['-e', script]);
    e = ended();
    await mc.command('ingame-stop');
    await e;
    assert.equal(mc.proc.wasStopped(), true, 'stopped in the game: no crash restart');
  } finally { if (mc.proc.status().running) mc.proc.stop({ grace: 0, killAfter: 100 }); }
});

test('minecraft: updateHint tells about a newer Minecraft version or Fabric loader, silent when offline', async () => {
  let games = [{ version: '1.21.5', stable: true }, { version: '1.21.4', stable: true }];
  const server = http.createServer((req, res) => res.end(JSON.stringify(req.url.endsWith('/game') ? games : [{ version: '0.16.10', stable: true }])));
  const port = await listen(server);
  const old = mc.api.fabric;
  const setState = s => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(s)); };
  try {
    mc.api.fabric = `http://127.0.0.1:1`; // offline: no throw, no hint
    await mc.refreshHint();
    setState({ mcVersion: '1.21.4', loaderVersion: '0.16.10' });
    assert.equal(mc.updateHint().newer, false);
    mc.api.fabric = `http://127.0.0.1:${port}/v2`;
    await mc.refreshHint();
    const h = mc.updateHint();
    assert.deepEqual([h.have, h.latest, h.newer], ['1.21.4', '1.21.5', true]);
    assert.match(h.note, /1\.21\.5.*1\.21\.4.*Aktualisieren/);
    setState({ mcVersion: '1.21.5', loaderVersion: '0.16.9' });
    const l = mc.updateHint();
    assert.deepEqual([l.have, l.latest, l.newer], ['0.16.9', '0.16.10', true]);
    setState({ mcVersion: '1.21.5', loaderVersion: '0.16.10' });
    assert.equal(mc.updateHint().newer, false);
  } finally { mc.api.fabric = old; server.close(); fs.rmSync(path.join(dataDir, 'state.json'), { force: true }); }
});

const sha512 = b => crypto.createHash('sha512').update(b).digest('hex');
const modsJson = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'mods.json'), 'utf8'));
const verObj = (id, pid, num, date, extra = {}) => ({ id, project_id: pid, version_number: num, version_type: 'release', date_published: date, dependencies: [], ...extra });

test('minecraft: update detection in one batch, update with rollback, switch off and on', async () => {
  const fake = await fakeApis();
  const sd = path.join(dataDir, 'server');
  try {
    fs.rmSync(path.join(sd, 'mods'), { recursive: true, force: true });
    fs.rmSync(path.join(sd, 'mods-alt'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ mcVersion: '26.1', loaderVersion: '0.17.3', wantedVersion: '' }));
    fs.writeFileSync(path.join(dataDir, 'mods.json'), '{}');
    await mc.content.install('C');
    fs.writeFileSync(path.join(sd, 'mods', 'zzz.jar'), 'zzz'); // uploaded by hand, Modrinth knows it
    fs.writeFileSync(path.join(sd, 'mods', 'mine.jar'), 'mine'); // unknown to Modrinth
    const hC = sha512(fake.jars.c), hZ = sha512('zzz');
    fake.known = {
      [hC]: verObj('c1', 'C', '1.0', '2026-01-01', { dependencies: [{ project_id: 'GONE', dependency_type: 'required' }] }),
      [hZ]: verObj('z1', 'Z', '0.9', '2026-01-01'),
    };
    fake.latest = { [hC]: verObj('c2', 'C', '2.0', '2026-06-01'), [hZ]: fake.known[hZ] };
    fake.projects = { C: { id: 'C', title: 'Mod C', icon_url: 'ic', description: 'dc' }, Z: { id: 'Z', title: 'Mod Z' }, GONE: { id: 'GONE', title: 'Fehlt' } };

    let v = await mc.mods.check(true);
    const by = n => v.mods.find(m => m.id === n);
    assert.equal(fake.batches.length, 2, 'one call for who, one for the newest build');
    assert.deepEqual(fake.batches[1].body.loaders, ['fabric']);
    assert.deepEqual(fake.batches[1].body.game_versions, ['26.1']);
    assert.deepEqual(by('c-1.0.jar'), { id: 'c-1.0.jar', projectId: 'C', name: 'Mod C', version: '1.0', description: 'dc', icon: 'ic', status: 'update', update: '2.0', rollback: '',
      missing: [{ id: 'GONE', title: 'Fehlt' }] });
    assert.equal(by('zzz.jar').status, 'current');
    assert.equal(by('zzz.jar').projectId, 'Z', 'recognised upload is managed now');
    assert.equal(by('mine.jar').status, 'uploaded');
    await mc.mods.check(false);
    assert.equal(fake.batches.length, 2, 'cached');

    // update C: the old jar is kept once in mods-alt/
    const c2 = Buffer.from('jar-c2');
    fake.jars.c2 = c2;
    fake.versions.C = [{ ...verObj('c2', 'C', '2.0', '2026-06-01'), files: [{ url: fake.base + '/dl/c2.jar', filename: 'c-2.0.jar', primary: true, hashes: { sha1: sha1(c2), sha512: sha512(c2) } }] }];
    await mc.content.install('C');
    assert.ok(fs.existsSync(path.join(sd, 'mods', 'c-2.0.jar')) && !fs.existsSync(path.join(sd, 'mods', 'c-1.0.jar')));
    assert.ok(fs.existsSync(path.join(sd, 'mods-alt', 'c-1.0.jar')));
    assert.equal(modsJson().C.hash, sha512(c2));
    assert.equal(mc.mods.view().mods.find(m => m.projectId === 'C').rollback, '1.0');
    await mc.content.install('C'); // same file again: nothing replaced, backup stays
    assert.ok(fs.existsSync(path.join(sd, 'mods-alt', 'c-1.0.jar')));

    await mc.mods.rollback('C');
    assert.deepEqual(fs.readFileSync(path.join(sd, 'mods', 'c-1.0.jar')), fake.jars.c);
    assert.ok(!fs.existsSync(path.join(sd, 'mods', 'c-2.0.jar')) && !fs.existsSync(path.join(sd, 'mods-alt', 'c-1.0.jar')));
    assert.equal(modsJson().C.file, 'c-1.0.jar');
    assert.ok(!modsJson().C.prev);
    await assert.rejects(mc.mods.rollback('C'), /keine ältere Version/);

    // switch off and on by renaming
    await mc.mods.setEnabled('zzz.jar', false);
    assert.ok(fs.existsSync(path.join(sd, 'mods', 'zzz.jar.disabled')));
    assert.equal(mc.mods.view().mods.find(m => m.id === 'zzz.jar.disabled').status, 'disabled');
    assert.equal(modsJson().Z.disabled, true);
    await mc.mods.setEnabled('zzz.jar.disabled', true);
    assert.ok(fs.existsSync(path.join(sd, 'mods', 'zzz.jar')) && !modsJson().Z.disabled);
    await assert.rejects(mc.mods.setEnabled('../x.jar', false), /nicht gefunden/);
    await mc.mods.setEnabled('zzz.jar', false);
    await mc.content.remove('zzz.jar.disabled');
    assert.ok(!('Z' in modsJson()) && !fs.existsSync(path.join(sd, 'mods', 'zzz.jar.disabled')));

    // update all: C has a newer build again
    fake.latest = { [hC]: verObj('c2', 'C', '2.0', '2026-06-01') };
    await mc.mods.check(true);
    assert.deepEqual(await mc.mods.updateAll(), ['Mod C']);
    assert.ok(fs.existsSync(path.join(sd, 'mods', 'c-2.0.jar')));
    await assert.rejects(mc.mods.updateAll(), /Keine Updates/);
  } finally { fake.server.close(); fake.versions.C = undefined; }
});

test('minecraft: version picker lists Fabric versions; preview tells which mods have a build, warns on downgrade', async () => {
  const fake = await fakeApis();
  const sd = path.join(dataDir, 'server');
  try {
    fs.rmSync(path.join(sd, 'mods'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ mcVersion: '26.1', loaderVersion: '0.17.3', wantedVersion: '' }));
    fs.writeFileSync(path.join(dataDir, 'mods.json'), '{}');
    Object.assign(mc._internal.hint, { at: 0, retry: 0, games: [] }); // an earlier test left its own list
    await mc.content.install('C');
    await mc.content.install('A');
    fs.writeFileSync(path.join(sd, 'mods', 'mine.jar'), 'mine');
    const list = await mc.version.list();
    assert.equal(list.installed, '26.1');
    assert.throws(() => mc.saveSettings({ mcVersion: '9.9.9' }), /Unbekannte Minecraft-Version/); // the list is cached now
    mc.saveSettings({ mcVersion: '' });
    assert.deepEqual(list.versions.map(x => x.version), ['26.2-snapshot-1', '26.1', '1.21.11']);
    assert.equal(list.newest, '26.1');
    fake.latest = { [sha512(fake.jars.c)]: verObj('c1', 'C', '1.0', '2026-01-01') }; // only C has a build for the target
    const pv = await mc.version.preview('1.21.11');
    assert.equal(fake.batches.at(-1).body.game_versions[0], '1.21.11');
    assert.equal(fake.batches.at(-1).body.hashes.length, 3);
    assert.equal(pv.downgrade, true);
    assert.deepEqual(pv.mods.map(m => [m.name, m.ok]).sort(), [['Mod A', false], ['Mod B', false], ['Mod C', true]]);
    assert.deepEqual(pv.uploads, ['mine.jar']);
    const n = fake.batches.length;
    assert.equal((await mc.version.preview('26.2-snapshot-1')).downgrade, false);
    await mc.version.preview('1.21.11');
    assert.equal(fake.batches.length, n + 1, 'second target new, first one cached');
    await assert.rejects(mc.version.preview('9.9'), /gibt es bei Fabric nicht/);
  } finally { fake.server.close(); }
});

test('minecraft: zip intake takes jars from any depth, skips duplicates, refuses a zip without jars', async () => {
  const { execFileSync } = require('child_process');
  const sd = path.join(dataDir, 'server');
  fs.rmSync(path.join(sd, 'mods'), { recursive: true, force: true });
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ mcVersion: '26.1' }));
  const zip = tree => {
    const d = require('./tmp')('mxbp-zip-');
    for (const [rel, data] of Object.entries(tree)) { fs.mkdirSync(path.dirname(path.join(d, 'src', rel)), { recursive: true }); fs.writeFileSync(path.join(d, 'src', rel), data); }
    const f = path.join(d, 'pack.zip');
    execFileSync(require('../server/files').TAR, ['-a', '-cf', f, '-C', path.join(d, 'src'), '.']);
    return f;
  };
  const r = await mc.content.upload(zip({ 'mods/a.jar': 'A', 'mods/sub/deep/b.jar': 'B', 'x/a.jar': 'A2', 'readme.txt': 'hi', '__MACOSX/._a.jar': 'x' }), 'pack.zip');
  assert.match(r[0], /^2 Mods übernommen, 1 übersprungen \(a\.jar: kommt mehrfach in der ZIP vor\)$/);
  assert.deepEqual(fs.readdirSync(path.join(sd, 'mods')).sort(), ['a.jar', 'b.jar']);
  assert.match((await mc.content.upload(zip({ 'a.jar': 'again', 'c.jar': 'C' }), 'more.zip'))[0], /^1 Mods übernommen, 1 übersprungen \(a\.jar: ist schon auf dem Server\)$/);
  await assert.rejects(mc.content.upload(zip({ 'readme.txt': 'nothing' }), 'empty.zip'), /keine \.jar-Dateien/);
  await assert.rejects(mc.content.upload(path.join(sd, 'mods', 'a.jar'), 'kaputt.zip'), /./); // not a zip at all
  if (process.platform !== 'win32') { // a link out of the folder is refused by files.extract
    const d = require('./tmp')('mxbp-zip-');
    fs.mkdirSync(path.join(d, 'src'));
    fs.symlinkSync('/etc', path.join(d, 'src', 'evil.jar'));
    const f = path.join(d, 'l.zip');
    execFileSync(require('../server/files').TAR, ['-a', '-cf', f, '-C', path.join(d, 'src'), '.']);
    await assert.rejects(mc.content.upload(f, 'l.zip'), /Verknüpfung/);
  }
  assert.deepEqual(fs.readdirSync(path.join(process.env.MXB_DATA, 'tmp')).filter(n => n.startsWith('mods-zip-')), [], 'temp folders are removed');
});

test('minecraft: a damaged mods.json (null, strings, array) does not break the mod list', () => {
  const m = mc.mods, f = path.join(dataDir, 'mods.json');
  fs.mkdirSync(path.join(dataDir, 'server', 'mods'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'server', 'mods', 'a b&c [1] ä.jar'), 'x');
  for (const bad of ['{corrupt', '[1,2]', '{"A":null,"B":"x","C":{}}']) {
    fs.writeFileSync(f, bad);
    assert.deepEqual(m.view().mods.filter(x => x.id.startsWith('a b')).map(x => x.status), ['uploaded'], bad);
  }
});

test('minecraft: mods that could not be loaded after a version change come with the next update', async () => {
  const fake = await fakeApis();
  const sdir2 = path.join(dataDir, 'server'), state = () => path.join(dataDir, 'state.json');
  fs.rmSync(dataDir, { recursive: true, force: true });
  try {
    await mc.install();
    await mc.content.install('C');
    fs.writeFileSync(state(), JSON.stringify({ ...JSON.parse(fs.readFileSync(state(), 'utf8')), wantedVersion: '1.21.11' }));
    fake.brokenC = true; // the download fails during the change
    await mc.install();
    assert.ok(!fs.existsSync(path.join(sdir2, 'mods', 'c-1.0.jar')));
    fake.brokenC = false;
    await mc.install(); // "Aktualisieren" again
    assert.ok(fs.existsSync(path.join(sdir2, 'mods', 'c-1.0.jar')), 'mod is back');
  } finally { fake.server.close(); }
});

test('minecraft: a pinned dependency for another Minecraft version is not taken', async () => {
  const fake = await fakeApis();
  try {
    fake.versions.C[0].game_versions = ['1.20.1']; // the build A pins
    fake.versions.C.push({ ...fake.versions.C[0], id: 'c2', game_versions: ['26.1'], date_published: '2026-06-01' });
    assert.deepEqual((await resolve('A', '26.1')).map(v => v.id), ['a1', 'b1', 'c2']);
  } finally { fake.server.close(); }
});

test('minecraft: a start during a backup waits for it instead of failing', async () => {
  const fake = await fakeApis();
  try {
    await mc.install();
    writeWorld('v1');
    const backup = mc.backups.create('manuell');
    let settled = false;
    const start = Promise.resolve().then(() => mc.start()).then(() => 'ok', e => e.message).finally(() => { settled = true; });
    await new Promise(r => setImmediate(r));
    assert.equal(settled, false, 'waits');
    await backup;
    assert.doesNotMatch(await start, /Backup/); // here it may still fail: no Java on the test machine
  } finally { if (mc.proc.status().running) mc.stop(); fake.server.close(); }
});
