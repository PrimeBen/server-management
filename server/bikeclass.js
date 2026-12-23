// mxb-mods.com has no bike class taxonomy (posts only carry category "New Bikes" and a game_version), so the
// class is guessed from the title. First matching rule wins; anything unknown is "other".
// shortcut: 2T/4T and engines without a size in the title are not told apart, add rules when a class gets too big.
const CLASSES = [
  // the OEM pack's classes, named and ordered like in the game
  ['mx1oem', 'MX1 OEM'], ['mx1oem2t', 'MX1-2T OEM'], ['mx2oem', 'MX2 OEM'], ['mx2oem2t', 'MX2-2T OEM'], ['mx3oem', 'MX3 OEM'],
  ['mxeoem', 'MX-E OEM'], ['cmx1oem', 'Classic MX1 OEM'], ['cmx2oem', 'Classic MX2 OEM'],
  ['mx1', 'MX1'], ['mx2', 'MX2'], ['mx3', 'MX3'],
  ['c125', '125'], ['c250', '250'], ['c350', '350'], ['c450', '450'], ['c500', '500'],
  ['mini', 'Minibike / Pitbike'], ['supermoto', 'Supermoto'], ['enduro', 'Enduro'], ['freeride', 'Freeride'],
  ['vintage', 'Vintage / Classic'], ['electric', 'Elektro'], ['snocross', 'Snocross'], ['pack', 'Bike Pack'], ['other', 'Sonstige'],
];
const LABEL = Object.fromEntries(CLASSES);
const ORDER = CLASSES.map(c => c[0]);

// "MX1OEM_2023_KTM_450_SX-F": the OEM pack's file names say the class, except classic and two-stroke, which the
// game tells apart: classic = built before 2010, two-stroke = these model names (four-strokes end in F, -F or Fi).
function oemClass(t) {
  const m = t.match(/^mx([123e])oem_(\d{4})?/);
  if (!m) return '';
  if (m[1] === 'e' || m[1] === '3') return `mx${m[1]}oem`;
  if (m[2] && m[2] < '2010') return `cmx${m[1]}oem`;
  return `mx${m[1]}oem${/(_xx\d+|_tc_\d+|_mc_\d+|_yz\d+|_tm_mx_\d+|_ktm_\d+_sx)$/.test(t) ? '2t' : ''}`;
}

function bikeClass(title = '') {
  const t = String(title).toLowerCase();
  const has = re => re.test(t);
  const year = Number((t.match(/(?<![0-9])(19[4-9][0-9])(?![0-9])/) || [])[1]);
  const oem = oemClass(t); // the pack's own names beat any guess
  if (oem) return oem;
  if (has(/snocross|snowmobile/)) return 'snocross';
  if (has(/sur-?ron|talaria|electric|elektro/)) return 'electric';
  if (year || has(/vintage|classic/)) return 'vintage';
  if (has(/mini ?bike|pit ?bike|pitter|monkey|motocompo|(?<![0-9])(50|65|70|75|80|85|90|110|144)(cc)?(?![0-9])/)) return 'mini';
  if (has(/mx1\b/)) return 'mx1';
  if (has(/mx2\b/)) return 'mx2';
  if (has(/mx3\b/)) return 'mx3';
  if (has(/supermoto|motard|(^|[^a-z/])sm\b/) && !has(/\bmx\b/)) return 'supermoto';
  if (has(/enduro/)) return 'enduro';
  if (has(/freeride/)) return 'freeride';
  const cc = t.match(/(?<![0-9])(125|250|350|450|500)(?![0-9])/);
  if (cc) return 'c' + cc[1];
  if (has(/pack|fleet|oem/)) return 'pack';
  return 'other';
}

// Class of an installed bike. A pack's post ("MX OEM Bike Pack") says nothing about the single bike: then its name does.
function installedClass({ name, title, post }) {
  const c = post?.cls || bikeClass(title || name);
  if (c !== 'pack' && c !== 'other') return c;
  const own = bikeClass(name);
  return own === 'other' ? c : own;
}

module.exports = { bikeClass, installedClass, CLASSES, LABEL, ORDER };
