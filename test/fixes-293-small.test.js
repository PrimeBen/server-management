// "stop" typed in a console counts as a wanted stop for Minecraft only; an NVIDIA card does not hide an AMD one.
const test = require('node:test');
const assert = require('node:assert');
const { createProc } = require('../server/proc');
const sensors = require('../server/sensors');

// a fake server: ends with code 1 on "quit", ignores everything else
const CHILD = "process.stdin.on('data', d => { if (String(d).includes('quit')) process.exit(1); })";

for (const [what, opts, wanted] of [['other games', {}, false], ['Minecraft', { wantedExit: () => false }, true]]) {
  test(`console "stop", ${what}: wasStopped is ${wanted}`, async () => {
    const p = createProc('Test', opts);
    const ended = new Promise(r => p.events.on('status', s => { if (!s.running) r(); }));
    p.start(process.execPath, ['-e', CHILD]);
    p.write('stop');
    p.write('quit');
    await ended;
    assert.strictEqual(p.wasStopped(), wanted);
  });
}

test('sensors: nvidia-smi replaces the nouveau entry, the AMD GPU stays (also with LibreHardwareMonitor)', async () => {
  const files = { 'hwmon0/name': 'amdgpu', 'hwmon0/temp1_input': '50000', 'hwmon1/name': 'nouveau', 'hwmon1/temp1_input': '60000' };
  const key = p => p.replace(/\\/g, '/').replace('/sys/class/hwmon', '').replace(/^\//, '');
  const fsys = {
    readFileSync: p => { if (!(key(p) in files)) throw new Error('ENOENT'); return files[key(p)]; },
    readdirSync: d => [...new Set(Object.keys(files).filter(f => !key(d) || f.startsWith(key(d) + '/')).map(f => (key(d) ? f.split('/')[1] : f.split('/')[0])))],
  };
  const smi = 'RTX 3060, 61, 35, 2100, 12288\n';
  sensors.reset();
  const linux = await sensors.read({ fsys, platform: 'linux', run: (c, a, o, cb) => cb(null, smi) });
  assert.deepStrictEqual(linux.map(s => s.name), ['amdgpu', 'RTX 3060']);

  const lhm = JSON.stringify([{ Name: 'GPU Core', Value: 60, Identifier: '/gpu-nvidia/0/temperature/0' }, { Name: 'GPU Core', Value: 45, Identifier: '/gpu-amd/0/temperature/0' }]);
  sensors.reset();
  const win = await sensors.read({ fsys: { readFileSync: () => { throw new Error('ENOENT'); }, readdirSync: () => [] }, platform: 'win32', run: (c, a, o, cb) => cb(null, /powershell/.test(c) ? lhm : smi) });
  assert.deepStrictEqual(win.map(s => s.name), ['RTX 3060', 'gpu-amd']);
  sensors.reset();
});
