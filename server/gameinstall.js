// Gets MX Bikes from mx-bikes.com without running the Windows installer: the installer is a small
// exe followed by a plain ZIP of the game, which is cut out while downloading and then unpacked.
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { extract } = require('./files');
const { idleFetch, germanError } = require('./net');
const { limit } = require('./safeget');
const MAX_INSTALLER = 8e9; // the game is about 2 GB; this only stops a link that never ends

const PAGE = 'https://mx-bikes.com/?page=downloads';

async function installerUrl(page = PAGE, idleMs = 60e3) {
  const html = await (await idleFetch(page, { idleMs }).catch(e => { throw germanError(e); })).text().catch(e => { throw germanError(e); });
  const m = html.match(/href="([^"]*mxbikes-[\w.-]+\.exe)"/i);
  if (!m) throw new Error('Auf mx-bikes.com wurde kein Download gefunden. Lade die Spieldateien als ZIP hoch: „Von Hand einrichten“ → „Spieldateien hochladen“.');
  const url = new URL(m[1], page);
  if (page === PAGE && url.hostname !== 'mx-bikes.com' && !url.hostname.endsWith('.mx-bikes.com')) throw new Error('Unerwarteter Download-Server');
  return url.href;
}

// Passes on only the ZIP. The installer names it in a record ("mxbikes.zip") that ends with the ZIP's
// length (8 bytes); the ZIP follows, then more installer records, which bsdtar would choke on.
function skipToZip(limit = 16 << 20) {
  let head = Buffer.alloc(0);
  let left = -1; // bytes of the ZIP still to pass on; -1 = not found yet
  const unknown = () => new Error('Der Installer hat ein unbekanntes Format. Lade die Spieldateien als ZIP hoch: „Von Hand einrichten“ → „Spieldateien hochladen“.');
  return new Transform({
    transform(chunk, _enc, cb) {
      if (left < 0) {
        head = Buffer.concat([head, chunk]);
        const name = head.indexOf('mxbikes.zip');
        const zip = name < 0 ? -1 : head.indexOf(Buffer.from('PK\x03\x04', 'latin1'), name);
        if (zip < 0) return head.length > limit ? cb(unknown()) : cb();
        left = Number(head.readBigUInt64LE(zip - 8));
        if (!left) return cb(unknown());
        chunk = head.subarray(zip);
        head = null;
      }
      const out = chunk.subarray(0, left);
      left -= out.length;
      cb(null, out.length ? out : undefined);
    },
    flush(cb) { cb(left === 0 ? null : new Error(left < 0 ? 'Im Installer wurden keine Spieldateien gefunden' : 'Download unvollständig')); },
  });
}

// Downloads and unpacks into dest (needs room for the ZIP next to it while unpacking). Returns the installer's file name (it carries the version, e.g. mxbikes-beta21g.exe).
async function installGame(dest, onProgress = () => {}, page = PAGE, onUnpack = () => {}, { idleMs } = {}) {
  const url = await installerUrl(page, idleMs);
  const r = await idleFetch(url, { idleMs }).catch(e => { throw germanError(e); });
  const { res } = r;
  if (!res.ok || !res.body) { r.stop(); throw new Error(`Download fehlgeschlagen (${res.status})`); }
  const total = Number(res.headers.get('content-length')) || 0;
  let done = 0;
  const body = r.stream();
  body.on('data', c => { done += c.length; onProgress(total ? done / total : 0, done); });

  // Saved to a file first: bsdtar reading a ZIP from a pipe produced corrupt files in testing; from a file it is reliable.
  const zip = dest + '.zip';
  try {
    await pipeline(body, limit(MAX_INSTALLER, 'Der Installer ist größer als 8 GB. Das lädt das Panel nicht.'), skipToZip(), fs.createWriteStream(zip));
    onUnpack();
    await extract(zip, dest);
  } catch (e) {
    throw germanError(e);
  } finally {
    fs.rmSync(zip, { force: true });
  }
  return path.basename(new URL(url).pathname);
}

module.exports = { installGame, installerUrl, skipToZip };
