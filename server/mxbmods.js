// Reads track and bike lists from mxb-mods.com (WordPress REST API) and download links from the post pages.
const fs = require('fs');
const path = require('path');

const SITE = 'https://mxb-mods.com';
const { UA, idleFetch, germanError } = require('./net');
const SOURCES = { track: 22, bike: 45 }; // WordPress category ids: "Tracks", "New Bikes"
const CACHE_HOURS = 12;
const { bikeClass } = require('./bikeclass');
// Bikes get a class guessed from the title (old cache files too).
const tagClass = (file, items) => { if (/bikes\.json$/.test(file)) for (const i of items) i.cls ||= bikeClass(i.title); return items; };

const decode = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const siteDown = () => Object.assign(new Error('mxb-mods.com antwortet nicht. Versuch es später noch mal.'), { code: 'IDLE' });

async function getJson(url) {
  const r = await idleFetch(url, { idleMs: 60e3, error: siteDown }).catch(e => { throw germanError(e); });
  if (!r.res.ok) { r.stop(); throw new Error(`mxb-mods antwortet mit ${r.res.status}`); }
  return { data: await r.json(), pages: Number(r.res.headers.get('x-wp-totalpages') || 1) };
}

function slim(p) {
  const media = p._embedded?.['wp:featuredmedia']?.[0];
  const sizes = media?.media_details?.sizes || {};
  const types = (p.class_list || []).filter(c => c.startsWith('track_type-')).map(c => c.slice(11));
  return {
    id: p.id,
    title: decode(p.title?.rendered || ''),
    link: p.link,
    date: p.date,
    modified: p.modified_gmt,
    types,
    image: (sizes.medium_large || sizes.medium || sizes.large || {}).source_url || media?.source_url || '',
  };
}

// Folder under mods/tracks/ that fits the mxb-mods track types best.
function trackCategory(types = []) {
  if (types.includes('supermoto')) return 'supermoto';
  if (types.some(t => ['supercross', 'arenacross', 'straight-rhythm'].includes(t))) return 'supercross';
  if (types.some(t => ['enduro', 'endurocross'].includes(t))) return 'enduro';
  return 'motocross';
}

const loading = {};
const memo = {}; // file -> { mtimeMs, items }: the track list is ~0.5 MB of JSON, parse it once per change

// Parsed cache file, re-read only when its mtime changes. Callers must not mutate the result.
function readCache(file) {
  const { mtimeMs } = fs.statSync(file);
  if (memo[file]?.mtimeMs !== mtimeMs) memo[file] = { mtimeMs, items: tagClass(file, JSON.parse(fs.readFileSync(file, 'utf8'))) };
  return memo[file];
}

async function list(kind, cacheDir) {
  const file = path.join(cacheDir, `${kind}s.json`);
  try {
    const m = readCache(file);
    if (Date.now() - m.mtimeMs < CACHE_HOURS * 3600e3) return m.items;
  } catch {} // no or damaged cache: fetch anew
  const stale = cached(kind, cacheDir);
  loading[kind] ??= (async () => {
    const q = `${SITE}/wp-json/wp/v2/posts?categories=${SOURCES[kind]}&per_page=100&_embed=wp:featuredmedia` +
      '&_fields=id,title,link,class_list,date,modified_gmt,_links.wp:featuredmedia,_embedded';
    const first = await getJson(`${q}&page=1`);
    const items = first.data.map(slim);
    // A few pages at a time to stay polite to the site.
    for (let page = 2; page <= first.pages; page += 4) {
      const batch = [];
      for (let p = page; p < page + 4 && p <= first.pages; p++) batch.push(getJson(`${q}&page=${p}`));
      for (const r of await Promise.all(batch)) items.push(...r.data.map(slim));
    }
    tagClass(file, items);
    fs.writeFileSync(file, JSON.stringify(items));
    return items;
  })().finally(() => { delete loading[kind]; });
  if (!stale.length) return loading[kind];
  // An old list at once instead of waiting: the fresh one is there on the next load. Site down: the old one stays.
  loading[kind].catch(() => {});
  return stale;
}

// Parses the "Downloads" block of a post page.
function parseDownloads(html) {
  const links = [];
  const re = /<div[^>]*class="download-container([^"]*)"[^>]*>([\s\S]*?)<a href="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const label = decode((m[2].match(/<div class="filename">([\s\S]*?)<\/div>/) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
    const url = decode(m[3]);
    if (!/^https?:\/\//i.test(url)) continue; // javascript:, file: ... never reach the page or a download
    links.push({ label, url, server: /serverq/.test(m[1]) || /server/i.test(label), host: hostOf(url) });
  }
  const shop = !links.length && /mxbikes-shop\.com/.test(html);
  return { links, shop };
}

function hostOf(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '');
    if (h === 'mega.nz' || h === 'mega.co.nz') return 'mega';
    if (h === 'mediafire.com' || h.endsWith('.mediafire.com')) return 'mediafire';
    if (/\.(pkz|zip|rar|7z)(\?|$)/i.test(new URL(url).pathname)) return 'direct';
    return 'other';
  } catch { return 'other'; }
}

async function details(postUrl) {
  if (!postUrl.startsWith(SITE + '/')) throw new Error('Nur Links von mxb-mods.com erlaubt');
  const r = await idleFetch(postUrl, { idleMs: 60e3, error: siteDown }).catch(e => { throw germanError(e); });
  if (!r.res.ok) { r.stop(); throw new Error(`Seite nicht erreichbar (${r.res.status})`); }
  return parseDownloads(await r.text().catch(e => { throw germanError(e); }));
}

// Last downloaded list without waiting for the network (may be stale or missing).
function cached(kind, cacheDir) {
  try { return readCache(path.join(cacheDir, `${kind}s.json`)).items; } catch { return []; }
}

module.exports = { list, cached, details, parseDownloads, trackCategory, hostOf, UA, tagClass };
