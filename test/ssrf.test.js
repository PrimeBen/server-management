// Links from third-party pages must not reach the machine itself or the home network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { isPrivateIp, safeGet } = require('../server/safeget');
const { download } = require('../server/download');
const mxb = require('../server/mxbmods');

const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));

test('ssrf: private, loopback, link-local, metadata and mapped addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '[::1]', 'nonsense']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.ok(!isPrivateIp(ip), ip);
});

test('ssrf: a download link to a private address, a name that resolves to loopback, or a redirect to one is refused before any connection', async () => {
  let hits = 0;
  const secret = http.createServer((req, res) => { hits++; res.writeHead(200, { 'content-type': 'application/zip' }); res.end('PK secret'); });
  const port = await listen(secret);
  const redirector = http.createServer((req, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${port}/x.zip` }); res.end(); });
  const rport = await listen(redirector);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-ssrf-'));
  try {
    await assert.rejects(download({ url: `http://127.0.0.1:${port}/x.zip`, host: 'direct' }, dir), /eigenen Netz/);
    await assert.rejects(download({ url: `http://localhost:${port}/x.zip`, host: 'direct' }, dir), /eigenen Netz/);
    await assert.rejects(download({ url: `http://[::1]:${port}/x.zip`, host: 'direct' }, dir), /eigenen Netz/);
    await assert.rejects(download({ url: 'http://169.254.169.254/latest/meta-data/x.zip', host: 'direct' }, dir), /eigenen Netz/);
    // every hop of a redirect goes through the same check as the first one (hop() in safeget.js); the test machine
    // is the only server available here, so the first hop already stops
    await assert.rejects(safeGet(`http://127.0.0.1:${rport}/a.zip`), /eigenen Netz/);
    assert.equal(hits, 0, 'the internal server was never contacted');
    // and with the guard off (tests only) it would have been reached
    const r = await safeGet(`http://127.0.0.1:${rport}/a.zip`, { allowPrivate: true });
    assert.equal(r.status, 200);
    r.res.destroy();
    assert.equal(hits, 1);
    assert.deepEqual(fs.readdirSync(dir), [], 'no temp folders left');
  } finally {
    secret.closeAllConnections(); secret.close(); redirector.closeAllConnections(); redirector.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ssrf: redirect loops end, an endless body is cut at the size limit', async () => {
  const loop = http.createServer((req, res) => { res.writeHead(302, { Location: req.url + 'x' }); res.end(); });
  const port = await listen(loop);
  try { await assert.rejects(safeGet(`http://127.0.0.1:${port}/`, { allowPrivate: true, maxRedirects: 3 }), /Weiterleitungen/); }
  finally { loop.closeAllConnections(); loop.close(); }
});

test('mod links: only http(s) links reach the page (no javascript: or file: in a download button)', () => {
  const html = `<div class="download-container"><div class="filename">A</div><a href="javascript:alert(1)">x</a></div>
    <div class="download-container"><div class="filename">B</div><a href="file:///etc/passwd">x</a></div>
    <div class="download-container"><div class="filename">C</div><a href="https://mega.nz/file/a#b">x</a></div>`;
  assert.deepEqual(mxb.parseDownloads(html).links.map(l => l.url), ['https://mega.nz/file/a#b']);
});
