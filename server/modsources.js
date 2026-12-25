// sources.json: which mxb-mods page (link) and which download on it (url) each installed file came from.
// Files from one download form a pack (e.g. a bike pack with 30 bikes), shown and deleted together.

// Old entries have no url: all files from that page count as one download.
const packKey = s => (s && s.link ? `${s.link}|${s.url || ''}` : '');

// sources.json knows bare file names only: with the same name in two categories it cannot say which copy was
// downloaded, so neither is deleted as part of a pack.
const single = items => items.filter(m => items.filter(x => x.file === m.file).length === 1);

// Tags each item ({ file }) with `pack` when two or more came from the same download. Returns the packs.
function groupPacks(items, sources) {
  const byKey = new Map();
  for (const m of single(items)) {
    const key = packKey(sources[m.file]);
    if (key) (byKey.get(key) || byKey.set(key, []).get(key)).push(m);
  }
  const packs = [];
  for (const [key, list] of byKey) {
    if (list.length < 2) continue;
    const s = sources[list[0].file];
    for (const m of list) m.pack = key;
    packs.push({ key, title: s.title || '', link: s.link, image: s.image || '', files: list.map(m => m.file) });
  }
  return packs;
}

// Files of an earlier install from the same page that the new download replaces: the same link (url),
// or a link the page no longer offers (new version, new url). Other downloads still on the page stay.
// Old entries without url are only replaced when the page has a single download.
// A gone link is only the old version when it is the one link that changed, or when the names match apart from
// a version ending (_v2, v1.3). In doubt the old file stays: an extra file is harmless, a deleted mod is not.
const stem = f => f.toLowerCase().replace(/\.pkz$/, '').replace(/[ _.-]*v\d+([._]\d+)*$/, '');
function superseded(sources, { postUrl, url, offered, placed }) {
  const page = Object.entries(sources).filter(([, s]) => s.link === postUrl);
  const gone = new Set(page.map(([, s]) => s.url).filter(u => u && !offered.includes(u)));
  const known = new Set(page.map(([, s]) => s.url));
  const fresh = offered.filter(u => !known.has(u));
  const swapped = gone.size === 1 && fresh.length === 1 && fresh[0] === url;
  const same = file => placed.some(p => stem(p) === stem(file));
  return page
    .filter(([file]) => !placed.includes(file))
    .filter(([file, s]) => (s.url ? s.url === url || (!offered.includes(s.url) && (swapped || same(file))) : offered.length === 1))
    .map(([file]) => file);
}

module.exports = { packKey, single, groupPacks, superseded, stem };
