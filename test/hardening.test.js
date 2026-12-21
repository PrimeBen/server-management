// Single holes in the game modules, each shown with an attack and then closed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-hard-'));
const mc = require('../server/games/minecraft');
const dataDir = path.join(process.env.MXB_DATA, 'games', 'minecraft');
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));

test('minecraft: a MOTD cannot smuggle a second property (line break, trailing backslash)', () => {
  const { patchProps, parseProps } = mc._internal;
  for (const motd of ['x\\', 'a\nonline-mode=false', 'a\r\nwhite-list=false', 'ende\\\\', 'uni\u2028code']) {
    const out = patchProps('motd=old\nonline-mode=true\n', { motd });
    const p = parseProps(out);
    assert.equal(p['online-mode'], 'true', JSON.stringify(motd));
    assert.equal(p.motd, motd);
    assert.equal(out.split('\n').length, 3);
  }
});

test('minecraft: a mod file from Modrinth must come from Modrinth and must have a checksum', async () => {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ mcVersion: '26.1' }));
  let fileUrl, hashes;
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/m/project/P/version')) return res.end(JSON.stringify([{ id: 'v', project_id: 'P', name: 'P', version_type: 'release', date_published: '2026', dependencies: [], files: [{ url: fileUrl, filename: 'p.jar', primary: true, hashes }] }]));
    if (req.url.startsWith('/m/project/P')) return res.end(JSON.stringify({ title: 'P' }));
    res.end('JAR');
  });
  const base = `http://127.0.0.1:${await listen(server)}`;
  const old = mc.api.modrinth;
  mc.api.modrinth = `${base}/m`;
  try {
    // a link to another host (the attacker's, or a machine in the home network)
    fileUrl = 'http://192.168.1.10/internal.jar'; hashes = { sha1: 'a'.repeat(40) };
    await assert.rejects(mc.content.install('P'), /gehört nicht zu Modrinth/);
    // no checksum: nothing is installed
    fileUrl = `${base}/m/dl.jar`; hashes = {};
    await assert.rejects(mc.content.install('P'), /keine Prüfsumme/);
    assert.ok(!hits.includes('/m/dl.jar'), 'the file was not even downloaded');
    // wrong sha512 is caught like a wrong sha1
    hashes = { sha512: 'b'.repeat(128) };
    await assert.rejects(mc.content.install('P'), /Prüfsumme/);
    const sha512 = require('crypto').createHash('sha512').update('JAR').digest('hex');
    hashes = { sha512 };
    await mc.content.install('P');
    assert.equal(fs.readFileSync(path.join(dataDir, 'server', 'mods', 'p.jar'), 'utf8'), 'JAR');
  } finally { mc.api.modrinth = old; server.close(); }
});

test('minecraft: a download that never ends stops at the size limit', async () => {
  const server = http.createServer((req, res) => { res.writeHead(200); const t = setInterval(() => res.write(Buffer.alloc(1 << 20)), 1); res.on('close', () => clearInterval(t)); });
  const base = `http://127.0.0.1:${await listen(server)}`;
  try { await assert.rejects(mc._internal.getBuffer(`${base}/x`, () => {}, 8 << 20), /zu groß/); }
  finally { server.closeAllConnections(); server.close(); }
});

test('playit: the agent binary is checked against the SHA-256 GitHub publishes for the release', async () => {
  const playit = require('../server/playit');
  const crypto = require('crypto');
  const elf = Buffer.concat([Buffer.from('\x7fELF', 'latin1'), Buffer.from('agent')]);
  const good = crypto.createHash('sha256').update(elf).digest('hex');
  const realFetch = global.fetch, oldUrl = playit.cfg.binUrl, oldPoll = playit.cfg.pollMs;
  playit.cfg.pollMs = 5;
  let digest = 'sha256:' + good;
  global.fetch = async url => (String(url).startsWith('https://api.github.com/')
    ? new Response(JSON.stringify({ assets: [{ name: `playit-linux-${{ x64: 'amd64', arm64: 'aarch64', arm: 'armv7', ia32: 'i686' }[process.arch]}`, digest }] }))
    : new Response(elf));
  playit.cfg.binUrl = `https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-linux-x`;
  const bin = path.join(process.env.MXB_DATA, 'playit', 'playitd');
  const log = console.log; console.log = () => {};
  try {
    await playit.download();
    assert.ok(fs.existsSync(bin), 'matching checksum installs');
    fs.rmSync(bin);
    digest = 'sha256:' + 'f'.repeat(64);
    await assert.rejects(playit.download(), /Prüfsumme/);
    assert.ok(!fs.existsSync(bin), 'a binary with the wrong checksum is not kept');
  } finally { global.fetch = realFetch; playit.cfg.binUrl = oldUrl; playit.cfg.pollMs = oldPoll; console.log = log; }
});

test('files in the data folder are private to the owner', { skip: process.platform === 'win32' && 'no POSIX modes on Windows' }, () => {
  const mode = f => fs.statSync(f).mode & 0o777;
  const store = require('../server/store');
  store.save({ gamePort: 54211 });
  assert.equal(mode(process.env.MXB_DATA), 0o700);
  assert.equal(mode(path.join(process.env.MXB_DATA, 'panel.json')), 0o600);
});

test('console and remote admin: a line break in a command never starts a second command', async () => {
  const { createProc } = require('../server/proc');
  const proc = createProc('Test');
  const seen = [];
  proc.events.on('log', l => seen.push(l));
  proc.start(process.execPath, ['-e', "process.stdin.on('data', d => console.log('IN:' + JSON.stringify(String(d))))"]);
  proc.write('say hi\nop mallory');
  proc.write('say hallo\r\nban x');
  proc.write('mxb-style\r', { quiet: true }); // MX Bikes' own trailing CR stays
  for (let i = 0; i < 100 && !seen.some(l => l.includes('mxb-style')); i++) await new Promise(r => setTimeout(r, 30));
  proc.stop();
  const got = seen.filter(l => l.startsWith('IN:')).join('');
  assert.ok(got.includes('say hi op mallory\\n'), got);
  assert.ok(!/op mallory\\n.*\\n.*op/.test(got) && !got.includes('hi\\nop'), got);
  assert.ok(got.includes('say hallo ban x\\n'), got);
  assert.ok(got.includes('mxb-style\\r'), got);

  // Remote admin (UDP): the text is one field of the packet, so a line break would add fields
  const dgram = require('dgram');
  const { RemoteAdmin } = require('../server/live');
  const got2 = [];
  const srv = dgram.createSocket('udp4');
  srv.on('message', (buf, r) => {
    const lines = buf.toString().split('\n');
    got2.push(lines);
    if (lines[0] === 'CONNECT') srv.send('OK\n', r.port, r.address);
    if (lines[0] === 'CMD') srv.send(`ACK\n${lines[1]}\n`, r.port, r.address);
  });
  await new Promise(r => srv.bind(0, '127.0.0.1', r));
  const admin = new RemoteAdmin(srv.address().port, 'x');
  await new Promise(r => setTimeout(r, 150));
  await admin.say('hallo\nCMD\n99\nMSG\n!ban #1', 1000);
  admin.close(); srv.close();
  const cmds = got2.filter(l => l[0] === 'CMD');
  assert.equal(cmds.length, 1);
  assert.deepEqual(cmds[0].slice(2, 4), ['MSG', 'hallo CMD 99 MSG !ban #1']);
});
