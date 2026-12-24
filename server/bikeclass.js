// mxb-mods.com has no bike class taxonomy (posts only carry category "New Bikes" and a game_version), so the
// class is guessed from the title. First matching rule wins; anything unknown is "other".
// shortcut: 2T/4T and engines without a size in the title are not told apart, add rules when a class gets too big.
const CLASSES = [
  ['mx1', 'MX1'], ['mx2', 'MX2'], ['mx3', 'MX3'],
  ['c125', '125'], ['c250', '250'], ['c350', '350'], ['c450', '450'], ['c500', '500'],
  ['mini', 'Minibike / Pitbike'], ['supermoto', 'Supermoto'], ['enduro', 'Enduro'], ['freeride', 'Freeride'],
  ['vintage', 'Vintage / Classic'], ['electric', 'Elektro'], ['snocross', 'Snocross'], ['pack', 'Bike Pack'], ['other', 'Sonstige'],
];
const LABEL = Object.fromEntries(CLASSES);
const ORDER = CLASSES.map(c => c[0]);

function bikeClass(title = '') {
  const t = String(title).toLowerCase();
  const has = re => re.test(t);
  const year = Number((t.match(/(?<![0-9])(19[4-9][0-9])(?![0-9])/) || [])[1]);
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

module.exports = { bikeClass, CLASSES, LABEL, ORDER };
