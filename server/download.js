// Downloads a mod file from a direct link, MediaFire or MEGA into a temp folder.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { UA } = require('./mxbmods');

function safeName(name) {
  let decoded = String(name || '');
  try { decoded = decodeURIComponent(decoded); } catch {} // malformed %-escape: keep the raw name
  const n = path.basename(decoded).replace(/[^\w.\- +()]/g, '_');
  return n && !n.startsWith('.') ? n : 'download.zip';
}

async function mediafireDirect(url) {
  const html = await (await fetch(url, { headers: { 'User-Agent': UA } })).text();
  const href = html.match(/href="(https:\/\/download\d+\.mediafire\.com\/[^"]+)"/);
  if (href) return href[1];
  const scrambled = html.match(/data-scrambled-url="([^"]+)"/);
  if (scrambled) {
    const url = Buffer.from(scrambled[1], 'base64').toString();
    if (/^https:\/\/download\d+\.mediafire\.com\//.test(url)) return url; // only follow MediaFire's own download host
  }
  throw new Error('MediaFire: Download-Link nicht gefunden (Datei gelöscht?)');
}

async function fetchToFile(url, dir, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status})`);
  const cd = res.headers.get('content-disposition') || '';
  const name = safeName((cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || new URL(res.url).pathname);
  const total = Number(res.headers.get('content-length')) || 0;
  const file = path.join(dir, name);
  let done = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', c => { done += c.length; onProgress(total ? done / total : 0, done); });
  await pipeline(body, fs.createWriteStream(file));
  return file;
}

async function megaToFile(url, dir, onProgress) {
  const { File } = require('megajs');
  const f = File.fromURL(url);
  await f.loadAttributes();
  if (f.directory) throw new Error('MEGA-Ordner kann das Panel nicht laden. Lade die Dateien selbst herunter und unter „Auf dem Server“ hoch.');
  const file = path.join(dir, safeName(f.name));
  const stream = f.download();
  stream.on('progress', p => onProgress(p.bytesTotal ? p.bytesLoaded / p.bytesTotal : 0, p.bytesLoaded));
  await pipeline(stream, fs.createWriteStream(file));
  return file;
}

async function download({ url, host }, tmpDir, onProgress = () => {}) {
  const dir = fs.mkdtempSync(path.join(tmpDir, 'dl-'));
  try {
    if (host === 'mega') return await megaToFile(url, dir, onProgress);
    if (host === 'mediafire') return await fetchToFile(await mediafireDirect(url), dir, onProgress);
    if (host === 'direct') return await fetchToFile(url, dir, onProgress);
    throw new Error('Von diesem Hoster kann das Panel nicht laden. Lade die Datei selbst herunter und unter „Auf dem Server“ hoch.');
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // no leftover temp folder after a failed download
    throw e;
  }
}

module.exports = { download, safeName };
