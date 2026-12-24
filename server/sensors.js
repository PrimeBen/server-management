// Temperatures (and GPU load) for the system box on the pages: CPU, GPU, RAM modules, disks, board.
// Linux: /sys/class/hwmon (coretemp, k10temp, amdgpu, nvme, spd5118 ...) and the thermal zones; NVIDIA through nvidia-smi.
// Whatever the machine does not report is simply missing. Read at most every 5 s however many pages ask; no timer of its own.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// hwmon driver name -> kind. "cpu" picks the package value, the others the hottest sensor of the chip.
const KIND = { coretemp: 'cpu', k10temp: 'cpu', zenpower: 'cpu', cpu_thermal: 'cpu', amdgpu: 'gpu', radeon: 'gpu', nouveau: 'gpu',
  nvme: 'disk', drivetemp: 'disk', spd5118: 'ram', jc42: 'ram', ee1004: 'ram' };
const PACKAGE = /package|tctl|tdie|cpu/i;

const num = (fsys, f) => { try { const v = Number(String(fsys.readFileSync(f, 'utf8')).trim()); return Number.isFinite(v) ? v : null; } catch { return null; } };
const text = (fsys, f) => { try { return String(fsys.readFileSync(f, 'utf8')).trim(); } catch { return ''; } };
const ls = (fsys, d) => { try { return fsys.readdirSync(d); } catch { return []; } };
const plausible = c => c != null && c > 0 && c < 150; // a broken sensor reads 0 or 65535 °C (and a server is never below 0)

// -> [{ kind, name, c }]
function readSys(fsys = fs, root = '/sys/class') {
  const out = [];
  for (const h of ls(fsys, path.join(root, 'hwmon'))) {
    const d = path.join(root, 'hwmon', h), chip = text(fsys, path.join(d, 'name')), kind = KIND[chip] || 'board';
    const sensors = ls(fsys, d).filter(f => /^temp\d+_input$/.test(f)).map(f => ({
      label: text(fsys, path.join(d, f.replace('_input', '_label'))), c: num(fsys, path.join(d, f)) / 1000,
    })).filter(s => plausible(s.c));
    if (!sensors.length) continue;
    const pick = kind === 'cpu' ? sensors.find(s => PACKAGE.test(s.label)) || sensors[0] : sensors.reduce((a, b) => (b.c > a.c ? b : a));
    out.push({ kind, name: chip || h, c: Math.round(pick.c * 10) / 10 });
  }
  // Boards without a CPU driver (Raspberry Pi, VMs): the thermal zones
  if (!out.some(s => s.kind === 'cpu')) {
    for (const z of ls(fsys, path.join(root, 'thermal')).filter(f => /^thermal_zone\d+$/.test(f))) {
      const type = text(fsys, path.join(root, 'thermal', z, 'type')), c = num(fsys, path.join(root, 'thermal', z, 'temp')) / 1000;
      if (plausible(c) && /x86_pkg_temp|cpu|soc/i.test(type)) { out.push({ kind: 'cpu', name: type, c: Math.round(c * 10) / 10 }); break; }
    }
  }
  return out;
}

// nvidia-smi csv (no header, no units): name, temperature, utilization %, memory used MB, memory total MB
function parseNvidia(csv) {
  return String(csv).split(/\r?\n/).map(l => l.split(',').map(x => x.trim())).filter(p => p.length >= 5).map(p => ({
    kind: 'gpu', name: p[0].slice(0, 60), c: Math.round(Number(p[1]) * 10) / 10, util: Number(p[2]), memUsedMb: Number(p[3]), memTotalMb: Number(p[4]), // [N/A] on some GPUs gives NaN: the page checks
  })).filter(g => plausible(g.c));
}
const nvidia = (run = execFile) => new Promise(resolve => run('nvidia-smi', ['--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
  { timeout: 2500, windowsHide: true }, (err, out) => resolve(err ? (err.code === 'ENOENT' ? null : []) : parseNvidia(out)))); // null = not installed; [] = asked, nothing (timeout): no long pause

// Windows has no readable sensors without admin rights; LibreHardwareMonitor (or OpenHardwareMonitor), when it is running, publishes them through WMI.
// Rows: { Name, Value, Identifier } like /intelcpu/0/temperature/0, /nvme/0/temperature/0, /lpc/nct6798d/0/temperature/1.
const LHM_KIND = [[/cpu/, 'cpu'], [/gpu/, 'gpu'], [/ram|memory/, 'ram'], [/nvme|hdd|ssd|storage/, 'disk'], [/lpc|mainboard|motherboard|superio|embedded/, 'board']];
function parseLhm(json) {
  let rows;
  try { rows = [].concat(JSON.parse(json || '[]')); } catch { return []; }
  const groups = new Map();
  for (const r of rows) {
    const id = String(r?.Identifier || '').toLowerCase(), hw = id.split('/').slice(0, 3).join('/'), c = Number(r?.Value);
    if (!plausible(c) || !/temperature/.test(id)) continue;
    (groups.get(hw) || groups.set(hw, []).get(hw)).push({ label: String(r.Name || ''), c });
  }
  const out = [];
  for (const [hw, list] of groups) {
    const kind = (LHM_KIND.find(([re]) => re.test(hw)) || [, 'board'])[1];
    const pick = kind === 'cpu' ? list.find(x => PACKAGE.test(x.label)) || list[0] : list.reduce((a, b) => (b.c > a.c ? b : a));
    out.push({ kind, name: hw.split('/')[1] || hw, c: Math.round(pick.c * 10) / 10 });
  }
  return out;
}
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'); // full path: a bare name would look in the working directory first
const lhm = (run = execFile) => new Promise(resolve => run(PS, ['-NoProfile', '-NonInteractive', '-Command',
  "foreach($ns in 'root/LibreHardwareMonitor','root/OpenHardwareMonitor'){try{$r=Get-CimInstance -Namespace $ns -ClassName Sensor -Filter \"SensorType='Temperature'\" -ErrorAction Stop|Select-Object Name,Value,Identifier;if($r){$r|ConvertTo-Json -Compress;break}}catch{}}"],
  { timeout: 6000, windowsHide: true }, (err, out) => resolve(err ? null : parseLhm(out))));

// one read per 5 s; a machine without nvidia-smi is not asked again for 5 minutes
let cache = { at: 0, value: [] }, inflight = null, noNvidiaUntil = 0, noLhmUntil = 0;
// Stale-while-revalidate: a page never waits for nvidia-smi (about 50 ms) once there is an older value; the refresh runs behind its back.
async function read({ now = Date.now, fsys = fs, run, platform = process.platform } = {}) {
  if (now() - cache.at < 5000) return cache.value;
  const fresh = refresh({ now, fsys, run, platform });
  if (cache.at) { fresh.catch(() => {}); return cache.value; }
  return fresh;
}
function refresh({ now, fsys, run, platform }) {
  return inflight ??= (async () => {
    const list = readSys(fsys);
    // both probes at once: the first page load waits for the slower one, not for both
    const askLhm = platform === 'win32' && now() >= noLhmUntil;
    const [g, w] = await Promise.all([now() >= noNvidiaUntil ? nvidia(run) : [], askLhm ? lhm(run) : []]);
    if (g == null) noNvidiaUntil = now() + 300e3;
    else { // the vendor tool knows more than the hwmon entry of the same card (nouveau); AMD cards stay
      if (g.length) for (let i = list.length - 1; i >= 0; i--) if (list[i].name === 'nouveau') list.splice(i, 1);
      list.push(...g);
    }
    if (askLhm && !w?.length) noLhmUntil = now() + 300e3; // not installed or not running: not asked again for 5 minutes
    else for (const x of w || []) if (!(x.kind === 'gpu' && /nvidia/.test(x.name) && list.some(q => q.kind === 'gpu' && q.util != null))) list.push(x); // nvidia-smi already has the NVIDIA GPU
    cache = { at: now(), value: list };
    return list;
  })().finally(() => { inflight = null; });
}
const reset = () => { cache = { at: 0, value: [] }; inflight = null; noNvidiaUntil = 0; noLhmUntil = 0; };

module.exports = { read, readSys, parseNvidia, parseLhm, reset };
