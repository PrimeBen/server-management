// Temperatures: hwmon and thermal zones from a fake /sys, NVIDIA from a fake nvidia-smi.
const test = require('node:test');
const assert = require('node:assert');
const sensors = require('../server/sensors');

// files: { 'hwmon/hwmon0/name': 'coretemp', ... } under the root '/sys/class'
const fake = files => {
  const norm = p => p.replace(/\\/g, '/').replace(/\/+$/, '');
  return {
    readFileSync: p => { const k = norm(p).replace('/sys/class/', ''); if (!(k in files)) throw new Error('ENOENT'); return files[k]; },
    readdirSync: d => { const k = norm(d).replace('/sys/class/', '') + '/'; const names = new Set(Object.keys(files).filter(f => f.startsWith(k)).map(f => f.slice(k.length).split('/')[0])); if (!names.size) throw new Error('ENOENT'); return [...names]; },
  };
};

test('sensors: CPU package, RAM module, nvme and a broken value', () => {
  const t = sensors.readSys(fake({
    'hwmon/hwmon0/name': 'coretemp\n', 'hwmon/hwmon0/temp1_input': '48000\n', 'hwmon/hwmon0/temp1_label': 'Core 0\n', 'hwmon/hwmon0/temp2_input': '55000\n', 'hwmon/hwmon0/temp2_label': 'Package id 0\n',
    'hwmon/hwmon1/name': 'spd5118\n', 'hwmon/hwmon1/temp1_input': '37250\n',
    'hwmon/hwmon2/name': 'nvme\n', 'hwmon/hwmon2/temp1_input': '41000\n', 'hwmon/hwmon2/temp2_input': '46000\n',
    'hwmon/hwmon3/name': 'acpitz\n', 'hwmon/hwmon3/temp1_input': '0\n',
  }));
  assert.deepStrictEqual(t, [{ kind: 'cpu', name: 'coretemp', c: 55 }, { kind: 'ram', name: 'spd5118', c: 37.3 }, { kind: 'disk', name: 'nvme', c: 46 }]);
});

test('sensors: thermal zone as a fallback for the CPU (Raspberry Pi), nothing at all is an empty list', () => {
  assert.deepStrictEqual(sensors.readSys(fake({ 'thermal/thermal_zone0/type': 'cpu-thermal\n', 'thermal/thermal_zone0/temp': '51234\n' })), [{ kind: 'cpu', name: 'cpu-thermal', c: 51.2 }]);
  assert.deepStrictEqual(sensors.readSys(fake({})), []);
});

test('sensors: nvidia-smi output, cached for 5 s, a missing tool is not asked again', async () => {
  assert.deepStrictEqual(sensors.parseNvidia('NVIDIA GeForce RTX 3060, 61, 35, 2100, 12288\n'), [{ kind: 'gpu', name: 'NVIDIA GeForce RTX 3060', c: 61, util: 35, memUsedMb: 2100, memTotalMb: 12288 }]);
  assert.deepStrictEqual(sensors.parseNvidia('Müll'), []);
  sensors.reset();
  let calls = 0, t = 1e6;
  const run = (cmd, args, opts, cb) => { calls++; cb(null, 'GPU X, 70, 10, 1000, 8000\n'); };
  const a = await sensors.read({ now: () => t, fsys: fake({}), run, platform: 'linux' });
  const b = await sensors.read({ now: () => t + 1000, fsys: fake({}), run, platform: 'linux' });
  assert.equal(calls, 1); assert.equal(a, b); assert.equal(a[0].c, 70);
  sensors.reset();
  let miss = 0;
  const none = (cmd, args, opts, cb) => { miss++; cb(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })); };
  await sensors.read({ now: () => t, fsys: fake({}), run: none, platform: 'linux' });
  await sensors.read({ now: () => t + 6000, fsys: fake({}), run: none, platform: 'linux' });
  assert.equal(miss, 1, 'not asked again within 5 minutes');
  sensors.reset();
});

test('sensors: LibreHardwareMonitor rows (Windows) become CPU, RAM, disk, board; GPU stays with nvidia-smi; not running = not asked again', async () => {
  const rows = JSON.stringify([
    { Name: 'Core #1', Value: 50, Identifier: '/intelcpu/0/temperature/0' }, { Name: 'CPU Package', Value: 58.4, Identifier: '/intelcpu/0/temperature/1' },
    { Name: 'DIMM #1', Value: 39, Identifier: '/memory/dimm/0/temperature/0' }, { Name: 'Temperature', Value: 44, Identifier: '/nvme/0/temperature/0' },
    { Name: 'Temperature #1', Value: 33, Identifier: '/lpc/nct6798d/0/temperature/1' }, { Name: 'GPU Core', Value: 60, Identifier: '/gpu-nvidia/0/temperature/0' }, { Name: 'kaputt', Value: 0, Identifier: '/lpc/x/0/temperature/2' },
  ]);
  assert.deepStrictEqual(sensors.parseLhm(rows).map(x => [x.kind, x.c]), [['cpu', 58.4], ['ram', 39], ['disk', 44], ['board', 33], ['gpu', 60]]);
  assert.deepStrictEqual(sensors.parseLhm('kein json'), []);
  sensors.reset();
  let t = 1e6, ps = 0;
  const run = (cmd, args, opts, cb) => { if (/powershell/.test(cmd)) { ps++; return cb(null, rows); } cb(null, 'GPU X, 70, 10, 1000, 8000\n'); };
  const a = await sensors.read({ now: () => t, fsys: fake({}), run, platform: 'win32' });
  assert.deepStrictEqual(a.map(x => x.kind).sort(), ['board', 'cpu', 'disk', 'gpu', 'ram']);
  assert.equal(a.find(x => x.kind === 'gpu').util, 10, 'the GPU row comes from nvidia-smi');
  sensors.reset();
  let n = 0; const none = (cmd, args, opts, cb) => { if (/powershell/.test(cmd)) n++; cb(/powershell/.test(cmd) ? null : new Error('x'), ''); };
  await sensors.read({ now: () => t, fsys: fake({}), run: none, platform: 'win32' });
  await sensors.read({ now: () => t + 6000, fsys: fake({}), run: none, platform: 'win32' });
  assert.equal(n, 1);
  sensors.reset();
});
