// Mods from the official BeamNG repository (beamng.com/resources, no login needed). There is no API, so the public list pages are
// read. The site's own search page only lets browsers in (bot check); a text search here goes through the list pages instead.
const { safeGet, text: readText } = require('./safeget');
const { germanError, hangError } = require('./net');

const site = { url: 'https://www.beamng.com/' };
const CATEGORIES = { land: 'land.3', maps: 'terrains-levels-maps.9', boats: 'boats.6', skins: 'skins.12', sounds: 'sounds.13', parts: 'mods-of-mods.7' };
const SORTS = { relevance: 'rating_weighted', downloads: 'download_count', updated: 'last_update', newest: 'resource_date' };
const PAGES = 5; // list pages (20 mods each) per text search; "Mehr laden" goes on from there
const ID = /^[\w.%~-]{1,200}\.\d{1,9}$/;

const decode = s => s.replace(/<[^>]*>/g, '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();
const picture = html => { const src = html.match(/<img src="(data\/resource_icons\/[^"]+)"/)?.[1]; return src ? site.url + decode(src) : ''; };

const cache = new Map(); // address -> { t, html }, one hour
async function page(rel) {
  const hit = cache.get(rel);
  if (hit && Date.now() - hit.t < 3600e3) return hit.html;
  let html, status;
  try {
    const r = await safeGet(site.url + rel, { idleMs: 20e3, allowPrivate: site.test, error: () => new Error('beamng.com antwortet nicht. Versuch es später noch mal.') });
    status = r.status;
    html = await readText(r.res);
  } catch (e) { throw germanError(e); }
  if (/crowdsec/i.test(html)) throw new Error('beamng.com lässt das Panel gerade nicht rein. Versuch es später noch mal, oder lade die ZIP auf beamng.com herunter und hier hoch.');
  if (status === 404) throw new Error('Diese Mod gibt es auf beamng.com nicht (mehr)');
  if (status !== 200) throw new Error(`beamng.com antwortet mit ${status}`);
  if (cache.size > 200) cache.clear();
  cache.set(rel, { t: Date.now(), html });
  return html;
}

function parseList(html) {
  const hits = html.split(/<li class="resourceListItem/).slice(1).map(b => {
    const m = b.match(/<h3 class="title">[\s\S]*?href="resources\/([^"/]+\.\d+)\/"\s*>([\s\S]*?)<\/a>/);
    if (!m || !ID.test(m[1])) return null;
    const count = b.match(/<dt>Downloads:<\/dt>\s*<dd>([\d,]+)/)?.[1].replace(/,/g, '.');
    const tag = decode(b.match(/<div class="tagLine">([\s\S]*?)<\/div>/)?.[1] || '');
    return { id: m[1], name: decode(m[2]), description: [tag, count && `${count} Downloads`].filter(Boolean).join(' · '), icon: picture(b) };
  }).filter(Boolean);
  return { hits, last: Number(html.match(/data-last="(\d+)"/)?.[1] || 1) };
}

// offset and next count list pages, not mods.
async function search(query = '', offset = 0, { category, sort } = {}) {
  const link = String(query).match(/beamng\.com\/resources\/([^/?#\s]+)/i)?.[1];
  if (link) { const m = await mod(link); return { hits: [m], total: 1, next: 1 }; }
  const cat = Object.hasOwn(CATEGORIES, category) ? CATEGORIES[category] : CATEGORIES.land;
  const order = Object.hasOwn(SORTS, sort) ? SORTS[sort] : SORTS.relevance;
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = [];
  let n = Math.floor(offset), last = n + 1;
  for (const stop = n + (words.length ? PAGES : 1); n < stop && n < last && hits.length < 20; n++) {
    const p = parseList(await page(`resources/categories/${cat}/?order=${order}&page=${n + 1}`));
    if (!n && !p.hits.length) throw new Error('Die Liste von beamng.com ist gerade nicht lesbar. Lade die ZIP dort herunter und hier hoch.');
    last = p.last;
    hits.push(...p.hits.filter(h => words.every(w => `${h.name} ${h.description}`.toLowerCase().includes(w))));
  }
  return { hits, total: last, next: n };
}

async function mod(id) {
  if (!ID.test(id)) throw new Error('Das ist kein Link zu einer Mod auf beamng.com');
  const html = await page(`resources/${id}/`);
  const file = html.match(new RegExp(`href="(resources/${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/download\\?version=\\d+)"[^>]*>([\\s\\S]*?)</a>`));
  const size = decode(file?.[2] || '').match(/[\d.,]+ [KMG]B/)?.[0] || '';
  return { id, name: decode((html.match(/<h1>([\s\S]*?)<\/h1>/)?.[1] || id).replace(/<span[\s\S]*?<\/span>/g, '')), description: size, icon: picture(html), file: file?.[1] || '' };
}

// The running download: { name, size, res } (res is the body stream).
async function open(id) {
  const { file } = await mod(id);
  if (!file) throw new Error('Diese Mod liegt nicht direkt auf beamng.com. Lade sie auf ihrer Seite herunter und dann hier hoch.');
  let r;
  try { r = await safeGet(site.url + file, { allowPrivate: site.test, error: hangError }); } catch (e) { throw germanError(e); }
  // beamng.com redirects to its file storage, which sends no file name: then it is the last part of the address
  let name = String(r.headers['content-disposition'] || '').match(/filename="?([^";]+)/i)?.[1] || '';
  if (!name) try { name = decodeURIComponent(new URL(r.url).pathname.split('/').pop()); } catch {} // not decodable: refused below
  if (r.status !== 200 || !/\.zip$/i.test(name)) { r.res.destroy(); throw new Error('beamng.com hat keine ZIP geliefert. Lade die Mod dort herunter und hier hoch.'); }
  return { name, size: Number(r.headers['content-length']) || 0, res: r.res };
}

module.exports = { search, open, CATEGORIES, _test: { site, cache, parseList } };
