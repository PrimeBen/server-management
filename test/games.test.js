// All game modules share one server shape; the shared routes (start, reach, check, schedule, autostart) rely on it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MXB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-games-'));
const store = require('../server/store');
const mx = require('../server/games/mxbikes');
const games = [mx, require('../server/games/minecraft'), require('../server/games/assetto')];

test('games: every module has the server shape the shared routes use', () => {
  for (const g of games) {
    assert.match(g.id, /^[a-z]+$/);
    assert.ok(g.name, g.id);
    for (const f of ['start', 'stop', 'routerPorts', 'tunnels', 'applyPublicPorts', 'usePlayit', 'connectHint']) assert.strictEqual(typeof g[f], 'function', `${g.id}.${f}`);
    for (const f of ['status', 'push', 'wasStopped']) assert.strictEqual(typeof g.proc[f], 'function', `${g.id}.proc.${f}`);
    assert.ok(Array.isArray(g.proc.log) && g.proc.events.on, g.id);
    assert.deepStrictEqual(g.proc.status(), { running: false, since: 0 });
    for (const p of g.routerPorts()) assert.ok(['udp', 'tcp'].includes(p.proto) && Number.isInteger(p.port), g.id);
    assert.ok(g.tunnels().every(t => t.key), g.id);
  }
});

test('mxbikes: router gets UDP+TCP on the game port, playit moves the game to the public port', () => {
  store.save({ gamePort: 54210 });
  assert.deepStrictEqual(mx.routerPorts(), [{ proto: 'udp', port: 54210 }, { proto: 'tcp', port: 54210 }]);
  assert.deepStrictEqual(mx.tunnels().map(t => [t.key, t.portType]), [['game', 'udp']]);
  mx.applyPublicPorts({ game: 41234 });
  assert.strictEqual(store.get().gamePort, 41234);
  assert.strictEqual(mx.routerPorts()[0].port, 41234);
  assert.strictEqual(mx.password(), ''); // no game folder yet: no crash
});
