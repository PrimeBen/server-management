'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { fetchEpic, fetchSteam, current } = require('../server/freegames');

const NOW = Date.parse('2026-12-21T12:00:00Z');
Date.now = () => NOW; // the offers below have fixed dates
const END = Date.parse('2026-12-25T16:00:00Z');
const win = (s, e) => ({ promotionalOffers: [{ startDate: s, endDate: e, discountSetting: { discountPercentage: 0 } }] });
const price = (o, d) => ({ totalPrice: { originalPrice: o, discountPrice: d, fmtPrice: { originalPrice: o ? '19,99 €' : '0' } } });

const epicJson = { data: { Catalog: { searchStore: { elements: [
  { id: 'g1', title: 'Echtes Spiel', seller: { name: 'Studio' }, productSlug: 'echt/home', offerMappings: [{ pageSlug: '/echtes-spiel/' }],
    keyImages: [{ type: 'Thumbnail', url: 'https://img/t.jpg' }, { type: 'OfferImageWide', url: 'https://img/w.jpg' }],
    price: price(1999, 0), promotions: { promotionalOffers: [win('2026-12-18T16:00:00.000Z', '2026-12-25T16:00:00.000Z')], upcomingPromotionalOffers: [] } },
  { id: 'm', title: 'Mystery Game 7', seller: { name: 'Epic Dev Test Account' }, productSlug: '[]', urlSlug: 'mystery', price: price(0, 0),
    promotions: { promotionalOffers: [], upcomingPromotionalOffers: [win('2026-12-22T16:00:00.000Z', '2026-12-23T16:00:00.000Z')] } },
  { id: 'u', title: 'Bald gratis', productSlug: 'bald', price: price(999, 999), promotions: { promotionalOffers: [], upcomingPromotionalOffers: [win('2026-12-26T16:00:00.000Z', '2027-01-01T16:00:00.000Z')] } },
  { id: 'd', title: 'Dauerhaft gratis', productSlug: 'dauer', price: price(0, 0), promotions: { promotionalOffers: [win('2026-12-18T16:00:00.000Z', '2026-12-25T16:00:00.000Z')] } },
  { id: 'n', title: 'Ohne Slug', productSlug: '[]', price: price(1999, 0), promotions: { promotionalOffers: [win('2026-12-18T16:00:00.000Z', '2026-12-25T16:00:00.000Z')] } },
  { id: 'x', title: 'Kaputt' }, null,
] } } } };

const steamJson = { specials: { items: [
  { id: 111, name: 'Gratis\u0007 Spiel', discounted: true, discount_percent: 100, original_price: 1999, final_price: 0, discount_expiration: 1798000000, large_capsule_image: 'https://img/s.jpg' },
  { id: 222, name: 'Fast gratis', discounted: true, discount_percent: 75, original_price: 1999, final_price: 500 },
  { id: 333, name: 'F2P', discounted: false, discount_percent: 100, original_price: 0, final_price: 0 },
] } };

const ok = (body, extra = {}) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), ...extra });
const router = (epic, steam) => async (url) => {
  const r = url.includes('epicgames') ? epic : steam;
  if (typeof r === 'function') return r();
  return r;
};

test('Epic: nur echtes aktives Gratisspiel', async () => {
  const g = await fetchEpic(async () => ok(epicJson), NOW);
  assert.strictEqual(g.length, 1);
  assert.deepStrictEqual(g[0], { key: `epic:g1:${END}`, store: 'Epic', title: 'Echtes Spiel',
    url: 'https://store.epicgames.com/de/p/echtes-spiel', image: 'https://img/w.jpg', endsAt: END, regular: '19,99 €' });
});

test('Epic: Keys sind stabil', async () => {
  const a = await fetchEpic(async () => ok(epicJson), NOW);
  const b = await fetchEpic(async () => ok(epicJson), NOW + 1000);
  assert.strictEqual(a[0].key, b[0].key);
});

test('Epic: Slug-Fallback auf productSlug', async () => {
  const j = JSON.parse(JSON.stringify(epicJson));
  delete j.data.Catalog.searchStore.elements[0].offerMappings;
  const g = await fetchEpic(async () => ok(j), NOW);
  assert.strictEqual(g[0].url, 'https://store.epicgames.com/de/p/echt/home');
});

test('Steam: nur 100 % mit Originalpreis', async () => {
  const g = await fetchSteam(async () => ok(steamJson), NOW);
  assert.deepStrictEqual(g, [{ key: 'steam:111:1798000000000', store: 'Steam', title: 'Gratis Spiel',
    url: 'https://store.steampowered.com/app/111/', image: 'https://img/s.jpg', endsAt: 1798000000000, regular: '19,99 €' }]);
});

test('current: sortiert und kombiniert beide Quellen', async () => {
  const r = await current(router(ok(epicJson), ok(steamJson)));
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.games.map((x) => x.store).sort(), ['Epic', 'Steam']);
});

const failures = {
  'HTTP 500': [() => ({ ok: false, status: 500, headers: { get: () => null }, text: async () => '' }), 'Epic: HTTP 500'],
  'kaputtes JSON': [() => ok('{nicht json'), 'Epic: ungültige Antwort'],
  'zu große Antwort (Header)': [() => ok('{}', { headers: { get: () => String(4 * 1024 * 1024) } }), 'Epic: Antwort zu groß'],
  'zu große Antwort (Text)': [() => ok('x'.repeat(3 * 1024 * 1024 + 1)), 'Epic: Antwort zu groß'],
  'Zeitüberschreitung': [() => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, 'Epic: Zeitüberschreitung'],
};
for (const [name, [bad, msg]] of Object.entries(failures)) {
  test(`current: Epic ${name} -> Fehler, Steam läuft weiter`, async () => {
    const r = await current(router(bad, ok(steamJson)));
    assert.deepStrictEqual(r.errors, [msg]);
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].store, 'Steam');
  });
}

test('current: Steam-Fehler lässt Epic weiterlaufen', async () => {
  const r = await current(router(ok(epicJson), () => ({ ok: false, status: 503, headers: { get: () => null }, text: async () => '' })));
  assert.deepStrictEqual(r.errors, ['Steam: HTTP 503']);
  assert.strictEqual(r.games.length, 1);
});
