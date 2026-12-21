'use strict';
// Currently free games from Epic and Steam for the Discord bot; every field is read defensively.

const EPIC_URL = 'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=de&country=DE&allowCountries=DE';
const STEAM_URL = 'https://store.steampowered.com/api/featuredcategories?cc=de&l=german';
const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 10000;

const str = (v) => (typeof v === 'string' ? v : '');
// Control characters would break Discord messages.
const clean = (v, max) => str(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const httpsOnly = (v) => (/^https:\/\//i.test(str(v)) ? str(v) : '');
const slugOf = (v) => str(v).replace(/^\/+|\/+$/g, '').trim();

async function getJson(fetchFn, url, label) {
  const res = await fetchFn(url, {
    headers: { 'User-Agent': 'ServerManagement-FreeGames' },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res || !res.ok) throw new Error(`${label}: HTTP ${res ? res.status : '?'}`);
  const declared = Number(res.headers?.get?.('content-length'));
  if (declared > MAX_BYTES) throw new Error(`${label}: Antwort zu groß`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error(`${label}: Antwort zu groß`);
  try { return JSON.parse(text); } catch { throw new Error(`${label}: ungültige Antwort`); }
}

function epicSlug(e) {
  const cands = [e?.offerMappings?.[0]?.pageSlug, e?.catalogNs?.mappings?.[0]?.pageSlug, e?.productSlug, e?.urlSlug];
  for (const c of cands) {
    const s = slugOf(c);
    if (s && s !== '[]') return s;
  }
  return '';
}

function epicImage(e) {
  const imgs = Array.isArray(e?.keyImages) ? e.keyImages : [];
  const pick = (t) => imgs.find((i) => i?.type === t && httpsOnly(i.url));
  const img = pick('OfferImageWide') || pick('Thumbnail') || imgs.find((i) => httpsOnly(i?.url));
  return img ? httpsOnly(img.url) : '';
}

async function fetchEpic(fetchFn = fetch, now = Date.now()) {
  const json = await getJson(fetchFn, EPIC_URL, 'Epic');
  const elements = json?.data?.Catalog?.searchStore?.elements;
  if (!Array.isArray(elements)) return [];
  const out = [];
  for (const e of elements) {
    const title = clean(e?.title, 100);
    if (!title || /mystery game/i.test(title)) continue;
    if (/epic dev test account/i.test(str(e?.seller?.name))) continue;
    const total = e?.price?.totalPrice;
    // A real giveaway costs 0 now but has a normal price; permanent freebies have original 0.
    if (!(total?.discountPrice === 0 && total?.originalPrice > 0)) continue;
    const groups = Array.isArray(e?.promotions?.promotionalOffers) ? e.promotions.promotionalOffers : [];
    let end = null;
    for (const g of groups) {
      for (const o of Array.isArray(g?.promotionalOffers) ? g.promotionalOffers : []) {
        const s = Date.parse(o?.startDate), n = Date.parse(o?.endDate);
        if (o?.discountSetting?.discountPercentage === 0 && s <= now && now < n) end = end === null ? n : Math.min(end, n);
      }
    }
    if (end === null) continue;
    const slug = epicSlug(e);
    if (!slug) continue;
    out.push({
      key: `epic:${clean(e?.id, 80) || slug}:${end}`,
      store: 'Epic',
      title,
      url: `https://store.epicgames.com/de/p/${slug}`,
      image: epicImage(e),
      endsAt: end,
      regular: clean(total?.fmtPrice?.originalPrice, 30),
    });
  }
  return out;
}

async function fetchSteam(fetchFn = fetch, now = Date.now()) { // eslint-disable-line no-unused-vars
  const json = await getJson(fetchFn, STEAM_URL, 'Steam');
  const items = json?.specials?.items;
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const i of items) {
    if (i?.discounted !== true || i?.discount_percent !== 100 || !(i?.original_price > 0)) continue;
    const id = Number(i?.id);
    const title = clean(i?.name, 100);
    if (!Number.isInteger(id) || id <= 0 || !title) continue;
    const exp = Number(i?.discount_expiration);
    const endsAt = exp > 0 ? exp * 1000 : null;
    out.push({
      key: `steam:${id}:${endsAt ?? 0}`,
      store: 'Steam',
      title,
      url: `https://store.steampowered.com/app/${id}/`,
      image: httpsOnly(i?.large_capsule_image),
      endsAt,
      regular: (i.original_price / 100).toFixed(2).replace('.', ',') + ' €',
    });
  }
  return out;
}

async function current(fetchFn = fetch) {
  const errors = [];
  const run = async (fn, label) => {
    try { return await fn(fetchFn); } catch (e) {
      const m = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `${label}: Zeitüberschreitung` : clean(e?.message, 100);
      errors.push(m.startsWith(label) ? m : `${label}: ${m || 'Fehler'}`);
      return [];
    }
  };
  const [a, b] = await Promise.all([run(fetchEpic, 'Epic'), run(fetchSteam, 'Steam')]);
  const games = [...a, ...b].sort((x, y) => (x.endsAt ?? Infinity) - (y.endsAt ?? Infinity));
  return { games, errors };
}

module.exports = { fetchEpic, fetchSteam, current };
