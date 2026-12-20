// sources.json: which mxb-mods page (link) and which download on it (url) each installed file came from.
// Files from one download form a pack (e.g. a bike pack with 30 bikes), shown and deleted together.

// Old entries have no url: all files from that page count as one download.
const packKey = s => (s && s.link ? `${s.link}|${s.url || ''}` : '');

// Tags each item ({ file }) with `pack` when two or more came from the same download. Returns the packs.
function groupPacks(items, sources) {
  const byKey = new Map();
  for (const m of items) {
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
function superseded(sources, { postUrl, url, offered, placed }) {
  return Object.entries(sources)
    .filter(([file, s]) => s.link === postUrl && !placed.includes(file))
    .filter(([, s]) => (s.url ? s.url === url || !offered.includes(s.url) : offered.length === 1))
    .map(([file]) => file);
}

module.exports = { packKey, groupPacks, superseded };
