const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

process.env.MXB_DATA = require('./tmp')('mxbp-fix271-');
const mc = require('../server/games/minecraft');
const files = require('../server/files');
const tmp = require('./tmp');
const dir = path.join(process.env.MXB_DATA, 'games', 'minecraft');
const server = path.join(dir, 'server');
const put = (root, rel, data = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

test('a pinned dependency does not downgrade a newer installed one', async t => {
  const v = (id, project_id, date, dependencies = []) => ({ id, project_id, date_published: date, game_versions: ['26.1'], dependencies, files: [] });
  const lib1 = v('lib1', 'LIB', '2026-01-01'), lib2 = v('lib2', 'LIB', '2026-02-01');
  const root = v('r1', 'ROOT', '2026-03-01', [
    { dependency_type: 'required', project_id: 'LIB', version_id: 'lib1' },
    { dependency_type: 'required', project_id: null, version_id: null, file_name: 'x.jar' },
  ]);
  const s = http.createServer((req, res) => {
    const out = req.url.startsWith('/version/lib1') ? lib1 : req.url.startsWith('/version/lib2') ? lib2 : req.url.startsWith('/project/ROOT/version') ? [root] : null;
    res.statusCode = out ? 200 : 404;
    res.end(JSON.stringify(out));
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => s.close());
  mc.api.modrinth = `http://127.0.0.1:${s.address().port}`;
  const picked = async () => (await mc._internal.resolve('ROOT', '26.1')).map(x => x.id);
  assert.deepStrictEqual(await picked(), ['r1', 'lib1']);
  put(server, 'mods/lib.jar');
  put(dir, 'mods.json', JSON.stringify({ LIB: { versionId: 'lib2', file: 'lib.jar' } }));
  assert.deepStrictEqual(await picked(), ['r1', 'lib2']);
});

test('an upload replaces a jar by a new file, a reader of the old one keeps the old bytes', async () => {
  const jar = path.join(server, 'mods', 'm.jar');
  put(server, 'mods/m.jar', 'old-bytes');
  const src = path.join(tmp('mxbp-fix271-up-'), 'm.jar');
  fs.writeFileSync(src, 'new-bytes');
  const held = path.join(server, 'held'); // a second name for the old file: what Java has open
  fs.linkSync(jar, held);
  mc.api.modrinth = 'http://127.0.0.1:1';
  await mc.content.upload(src, 'm.jar');
  assert.strictEqual(fs.readFileSync(held, 'utf8'), 'old-bytes');
  assert.strictEqual(fs.readFileSync(jar, 'utf8'), 'new-bytes');
});

test('import: Nether and End of a Paper server move into the world', async () => {
  fs.rmSync(server, { recursive: true, force: true });
  const src = tmp('mxbp-fix271-src-');
  const nbt = zlib.gzipSync(Buffer.from([10, 0, 0, 0]));
  put(src, 'world/level.dat', nbt);
  put(src, 'world_nether/DIM-1/region/n.mca', 'nether');
  put(src, 'world_the_end/DIM1/region/e.mca', 'end');
  put(src, 'server.properties', 'level-name=world\n');
  const zip = path.join(tmp('mxbp-fix271-zip-'), 'i.zip');
  execFileSync(files.TAR, ['--format', 'zip', '-cf', zip, '-C', src, '.']);
  await mc.importer.analyze(zip, 'i.zip');
  await mc.importer.apply({ world: true });
  assert.strictEqual(fs.readFileSync(path.join(server, 'world/DIM-1/region/n.mca'), 'utf8'), 'nether');
  assert.strictEqual(fs.readFileSync(path.join(server, 'world/DIM1/region/e.mca'), 'utf8'), 'end');
});

test('schedule: a start right after a stop waits for the server that is still saving', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const schedule = require('../server/schedule');
  const store = require('../server/store');
  const row = (start, stop) => ({ game: 'minecraft', days: [0, 1, 2, 3, 4, 5, 6], start, stop });
  store.save({ schedule: [row('', '04:00'), row('04:01', '')] });
  let running = true, started = 0;
  const s = { status: () => ({ running, ...(running ? { stopping: true } : {}) }), start: () => { started++; }, stop() {}, push() {} };
  const timer = schedule.run({ minecraft: s }, { bootDelay: 1e9 });
  clearInterval(timer);
  return (async () => {
    const flush = () => new Promise(r => setImmediate(r));
    schedule.tick(new Date(2027, 0, 5, 4, 0, 5)); await flush();
    schedule.tick(new Date(2027, 0, 5, 4, 1, 5)); await flush();
    assert.strictEqual(started, 0);
    running = false;
    t.mock.timers.tick(10000); await flush();
    assert.strictEqual(started, 1);
  })();
});
