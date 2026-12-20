// Preload for scripts/bench.mjs (node -r): reports RSS, CPU time and event-loop delay of the panel through
// IPC and can pump fake console lines into MX Bikes' log. Never used in normal operation.
const { monitorEventLoopDelay } = require('perf_hooks');
const h = monitorEventLoopDelay({ resolution: 1 });
h.enable();
let pump = null;
process.on('message', m => {
  if (m.cmd === 'stats') {
    const cpu = process.cpuUsage();
    process.send({ id: m.id, rss: process.memoryUsage().rss, heap: process.memoryUsage().heapUsed, cpuMs: (cpu.user + cpu.system) / 1000,
      eldP99: h.percentile(99) / 1e6, eldMax: h.max / 1e6 });
    h.reset();
  } else if (m.cmd === 'pump') {
    const { proc } = require(require('path').join(__dirname, '..', 'server', 'games', 'mxbikes'));
    clearInterval(pump);
    if (m.rate) {
      let n = 0;
      pump = setInterval(() => { for (let i = 0; i < m.rate / 100; i++) proc.push(`[bench] ${++n} 2026-12-20 12:00:00 Wine fixme:ntdll:NtQuerySystemInformation stub class 76 padding padding padding`); }, 10);
    }
    process.send({ id: m.id });
  }
});
