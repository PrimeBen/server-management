// Downloads a mod file from a direct link, MediaFire or MEGA into a temp folder.
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { germanError, hangError, IDLE_MS } = require('./net');
const { safeGet, limit, text } = require('./safeget');

const MAX_DOWNLOAD = 4e9; // mods are some hundred MB at most; this only stops a link that never ends

function safeName(name) {
  let decoded = String(name || '');
  try { decoded = decodeURIComponent(decoded); } catch {} // malformed %-escape: keep the raw name
  const n = path.basename(decoded).replace(/[^\w.\- +()]/g, '_');
  return n && !n.startsWith('.') ? n : 'download.zip';
}

async function mediafireDirect(url, idleMs, guard) {
  const r = await safeGet(url, { idleMs, error: hangError, ...guard });
  const html = await text(r.res);
  const href = html.match(/href="(https:\/\/download\d+\.mediafire\.com\/[^"]+)"/);
  if (href) return href[1];
  const scrambled = html.match(/data-scrambled-url="([^"]+)"/);
  if (scrambled) {
    const url = Buffer.from(scrambled[1], 'base64').toString();
    if (/^https:\/\/download\d+\.mediafire\.com\//.test(url)) return url; // only follow MediaFire's own download host
  }
  throw new Error('MediaFire: Download-Link nicht gefunden (Datei gelöscht?)');
}

const HTML_PAGE = 'Der Link liefert eine Webseite statt einer Datei (Datei gelöscht, oder der Hoster will einen Klick im Browser). Lade die Datei selbst herunter und unter „Auf dem Server“ hoch.';

async function fetchToFile(url, dir, onProgress, idleMs, guard) {
  const r = await safeGet(url, { idleMs, error: hangError, ...guard });
  const { res } = r;
  if (r.status < 200 || r.status >= 300) { res.destroy(); throw new Error(`Download fehlgeschlagen (${r.status})`); }
  if (/text\/html/i.test(r.headers['content-type'] || '')) { res.destroy(); throw new Error(HTML_PAGE); }
  const cd = r.headers['content-disposition'] || '';
  const name = safeName((cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || new URL(r.url).pathname);
  const total = Number(r.headers['content-length']) || 0;
  if (total > MAX_DOWNLOAD) { res.destroy(); throw new Error('Die Datei ist größer als 4 GB. Das lädt das Panel nicht.'); }
  const file = path.join(dir, name);
  let done = 0;
  res.on('data', c => { done += c.length; onProgress(total ? done / total : 0, done); });
  await pipeline(res, limit(MAX_DOWNLOAD, 'Die Datei ist größer als 4 GB. Das lädt das Panel nicht.'), fs.createWriteStream(file, { mode: 0o600 }));
  return file;
}

// megajs has no timeouts of its own: the attribute request and every pause in the data are limited here.
const within = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms).unref())]);

async function megaToFile(url, dir, onProgress, idleMs) {
  const { File } = require('megajs');
  const f = File.fromURL(url);
  await within(f.loadAttributes(), idleMs, 'MEGA antwortet nicht. Bitte später noch mal versuchen.');
  if (f.directory) throw new Error('MEGA-Ordner kann das Panel nicht laden. Lade die Dateien selbst herunter und unter „Auf dem Server“ hoch.');
  if (f.size > MAX_DOWNLOAD) throw new Error('Die Datei ist größer als 4 GB. Das lädt das Panel nicht.');
  const file = path.join(dir, safeName(f.name));
  const stream = f.download();
  let timer;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => stream.destroy(hangError()), idleMs); };
  arm();
  stream.on('data', arm);
  stream.on('progress', p => onProgress(p.bytesTotal ? p.bytesLoaded / p.bytesTotal : 0, p.bytesLoaded));
  try { await pipeline(stream, limit(MAX_DOWNLOAD, 'Die Datei ist größer als 4 GB. Das lädt das Panel nicht.'), fs.createWriteStream(file)); }
  finally { clearTimeout(timer); }
  return file;
}

// allowPrivate: only for tests against a server on this machine.
async function download({ url, host }, tmpDir, onProgress = () => {}, { idleMs = IDLE_MS, allowPrivate = false } = {}) {
  const guard = { allowPrivate };
  const dir = fs.mkdtempSync(path.join(tmpDir, 'dl-'));
  try {
    if (host === 'mega') return await megaToFile(url, dir, onProgress, idleMs);
    if (host === 'mediafire') return await fetchToFile(await mediafireDirect(url, idleMs, guard), dir, onProgress, idleMs, guard);
    if (host === 'direct') return await fetchToFile(url, dir, onProgress, idleMs, guard);
    throw new Error('Von diesem Hoster kann das Panel nicht laden. Lade die Datei selbst herunter und unter „Auf dem Server“ hoch.');
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // no leftover temp folder after a failed download
    throw germanError(e);
  }
}

module.exports = { download, safeName };
