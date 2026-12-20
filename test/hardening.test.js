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
