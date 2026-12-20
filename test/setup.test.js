const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const dgram = require('dgram');
const { execFileSync } = require('child_process');
const ini = require('../server/ini');
const { TAR } = require('../server/files');
const { installGame } = require('../server/gameinstall');
const upnp = require('../server/upnp');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mxbs-'));
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// mxbikes.ini exactly as the beta21g installer ships it
const SHIPPED = '\r\n[GFX_DEFAULT]\r\nx=0\r\ny=0\r\nbpp=32\r\nfullscreen=1\r\nrefresh=0\r\n\r\n[SOUND]\r\ndriver=0                                                    ; 0 = default\r\nmax_sounds=32\r\nefx=1\r\n\r\n[master]\r\nserver=master.mx-bikes.com:54200\r\n\r\n[mods]\r\nfolder=\r\n\r\n[cache]\r\nfolder=\r\n';

test('ini.patch sets the mods folder and leaves every other line alone', () => {
  const out = ini.patch(SHIPPED, 'mods', 'folder', 'Z:\\srv\\game\\mods');
  assert.equal(out, SHIPPED.replace('[mods]\r\nfolder=\r\n', '[mods]\r\nfolder=Z:\\srv\\game\\mods\r\n'));
  assert.equal(ini.patch(out, 'mods', 'folder', 'Z:\\srv\\game\\mods'), out, 'second run changes nothing');
  assert.match(ini.patch('[a]\nx=1\n', 'mods', 'folder', 'D'), /\[mods\]\nfolder=D/);
});

test('game install: finds the ZIP inside the installer and unpacks it while downloading', async () => {
  const dir = tmp();
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'mxbikes.exe'), 'exe');
  fs.writeFileSync(path.join(src, 'mxbikes.ini'), SHIPPED);
  execFileSync(TAR, ['-a', '-cf', path.join(dir, 'game.zip'), '-C', src, 'mxbikes.exe', 'mxbikes.ini']);
  const zip = fs.readFileSync(path.join(dir, 'game.zip'));
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(zip.length));
  // Layout as in mxbikes-beta21g.exe: stub, records, "HCRA" record naming mxbikes.zip and ending in its length, ZIP, "KNIL" record.
  const installer = Buffer.concat([
    Buffer.from('MZ stub PK\x03\x04 decoy before the record '.repeat(2000), 'latin1'),
    Buffer.from('HCRA\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x0b\x00\x00\x00mxbikes.zip' + '\x00'.repeat(12), 'latin1'),
    size, zip,
    Buffer.from('KNIL\xa5\x00\x00\x00 trailing record', 'latin1'),
  ]);
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?page=downloads')) return res.end('<a href="downloads/mxbikes-test1.exe">Mirror 1</a>');
    if (req.url === '/downloads/mxbikes-test1.exe') { res.setHeader('Content-Length', installer.length); return res.end(installer); }
    res.statusCode = 404; res.end();
  });
  const port = await listen(server);
  const dest = path.join(dir, 'out');
  let lastP = 0;
  try {
    const version = await installGame(dest, p => { lastP = p; }, `http://127.0.0.1:${port}/?page=downloads`);
    assert.equal(version, 'mxbikes-test1.exe');
    assert.equal(fs.readFileSync(path.join(dest, 'mxbikes.exe'), 'utf8'), 'exe');
    assert.equal(fs.readFileSync(path.join(dest, 'mxbikes.ini'), 'utf8'), SHIPPED);
    assert.equal(lastP, 1);
  } finally { server.close(); }
});

test('game install: a file without the game ZIP fails instead of unpacking garbage', async () => {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?page')) return res.end('<a href="/mxbikes-x.exe">x</a>');
    res.end(Buffer.alloc(200000, 7));
  });
  const port = await listen(server);
  try {
    await assert.rejects(installGame(path.join(tmp(), 'out'), () => {}, `http://127.0.0.1:${port}/?page=downloads`), /keine Spieldateien|unbekanntes Format/);
  } finally { server.close(); }
});

test('upnp: finds the router, maps UDP and TCP, falls back to a timed lease, spots CGNAT', async () => {
  const calls = [];
  const web = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (req.url === '/desc.xml') {
        return res.end('<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service>'
          + '<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl</controlURL></service></serviceList></device></root>');
      }
      const action = req.headers.soapaction.match(/#(\w+)/)[1];
      calls.push({ action, body });
      if (action === 'AddPortMapping' && body.includes('<NewLeaseDuration>0<')) {
        res.statusCode = 500;
        return res.end('<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>725</errorCode><errorDescription>OnlyPermanentLeasesSupported</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>');
      }
      if (action === 'GetSpecificPortMappingEntry') return res.end('<r><NewInternalClient>127.0.0.1</NewInternalClient></r>');
      if (action === 'GetExternalIPAddress') return res.end('<r><NewExternalIPAddress>100.70.1.2</NewExternalIPAddress></r>');
      res.end('<ok/>');
    });
  });
  const webPort = await listen(web);
  const ssdp = dgram.createSocket('udp4');
  ssdp.on('message', (msg, rinfo) => {
    if (msg.toString().startsWith('M-SEARCH')) ssdp.send(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${webPort}/desc.xml\r\n\r\n`, rinfo.port, rinfo.address);
  });
  await new Promise(r => ssdp.bind(0, '127.0.0.1', r));
  try {
    const r = await upnp.openPort(54210, { host: '127.0.0.1', port: ssdp.address().port });
    assert.deepEqual(r, { client: '127.0.0.1', external: '100.70.1.2', cgnat: true });
    const maps = calls.filter(c => c.action === 'AddPortMapping' && c.body.includes('<NewLeaseDuration>604800<'));
    assert.deepEqual(maps.map(c => c.body.match(/<NewProtocol>(\w+)</)[1]), ['UDP', 'TCP']);
    assert.ok(maps.every(c => c.body.includes('<NewExternalPort>54210<') && c.body.includes('<NewInternalClient>127.0.0.1<')));

    // the connection check only reads
    calls.length = 0;
    const target = { host: '127.0.0.1', port: ssdp.address().port };
    assert.deepEqual(await upnp.checkPort(54210, target), { mapped: true, other: '', external: '100.70.1.2', cgnat: true });
    assert.ok(!calls.some(c => c.action === 'AddPortMapping'));
    // switching to playit removes the forwarding again
    await upnp.closePort(54210, target);
    const del = calls.filter(c => c.action === 'DeletePortMapping');
    assert.deepEqual(del.map(c => c.body.match(/<NewProtocol>(\w+)</)[1]), ['UDP', 'TCP']);
  } finally { web.close(); ssdp.close(); }
});

test('upnp: no router answers within the timeout (VPS) -> clear error', async () => {
  const silent = dgram.createSocket('udp4');
  await new Promise(r => silent.bind(0, '127.0.0.1', r));
  try {
    await assert.rejects(upnp.openPort(54210, { host: '127.0.0.1', port: silent.address().port }), /Kein Router/);
  } finally { silent.close(); }
});

test('downloads: a host that stops sending is cut after the idle time, an HTML page is not saved as a mod (B9, B38)', async () => {
  const { download } = require('../server/download');
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/page')) return res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Datei nicht gefunden</html>');
    if (req.url.startsWith('/noheaders')) return; // never answers
    res.writeHead(200, { 'content-type': 'application/zip' });
    res.write('PK partial'); // then nothing more
  });
  const port = await listen(server);
  const dir = tmp();
  const base = `http://127.0.0.1:${port}`;
  try {
    const t = Date.now();
    await assert.rejects(download({ url: `${base}/stall/x.zip`, host: 'direct' }, dir, () => {}, { idleMs: 300, allowPrivate: true }), /hängt/);
    assert.ok(Date.now() - t < 3000);
    await assert.rejects(download({ url: `${base}/noheaders/x.zip`, host: 'direct' }, dir, () => {}, { idleMs: 300, allowPrivate: true }), /hängt/);
    await assert.rejects(download({ url: `${base}/page/x.zip`, host: 'direct' }, dir, () => {}, { allowPrivate: true }), /Webseite statt einer Datei/);
    await assert.rejects(installGame(path.join(dir, 'game'), () => {}, `${base}/stall/`, () => {}, { idleMs: 300, allowPrivate: true }), /hängt/);
    assert.deepEqual(fs.readdirSync(dir), [], 'no temp folders left');
  } finally {
    server.closeAllConnections(); server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloads: unreachable host and broken archive give German messages (B38)', async () => {
  const { download } = require('../server/download');
  const { extract } = require('../server/files');
  const dir = tmp();
  await assert.rejects(download({ url: 'http://127.0.0.1:1/x.zip', host: 'direct' }, dir, () => {}, { allowPrivate: true }), /nicht erreichbar/);
  fs.writeFileSync(path.join(dir, 'bad.zip'), '<html>not a zip</html>');
  await assert.rejects(extract(path.join(dir, 'bad.zip'), path.join(dir, 'out')), /^Error: Entpacken fehlgeschlagen[^]*(beschädigt)/);
  fs.rmSync(dir, { recursive: true, force: true });
});
