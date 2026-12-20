// Server benchmark: cold start, RSS, hot-route latency, static sizes, SSE load with fake console, idle CPU.
//   node scripts/bench.mjs [--json out.json]     env: BENCH_MODS (default 200), BENCH_LOGRATE (default 2000/s)
import fs from 'fs';
import zlib from 'zlib';
import http from 'http';
import { startPanel, get as rawGet, wait } from './bench-lib.mjs';

const P = await startPanel();
await wait(Number(process.env.BENCH_AGE_MS || 2500)); // seeded files count as 'old' (the caches do not trust mtimes of the last 2 s)
const { port, auth, ask } = P;
const get = (p, h) => rawGet(port, p, h);
const out = { coldStartMs: P.coldStartMs };
await wait(300);
out.rssIdleMB = Math.round((await ask('stats')).rss / 1048576);

const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
async function route(p, n = 100, headers = {}) {
  for (let i = 0; i < 5; i++) await get(p, { ...auth, ...headers });
  const ts = []; let r;
  for (let i = 0; i < n; i++) { const t = performance.now(); r = await get(p, { ...auth, ...headers }); ts.push(performance.now() - t); }
  return { status: r.status, bytes: r.bytes, p50: +pct(ts, 0.5).toFixed(2), p95: +pct(ts, 0.95).toFixed(2) };
}
out.routes = {};
for (const p of ['/api/system', '/api/games', '/api/installed', '/api/g/minecraft', '/api/history?range=7d', '/api/schedule', '/api/settings', '/api/notify', '/api/setup', '/api/config', '/api/mxb/track', '/api/results'])
  out.routes[p] = await route(p);
for (const p of ['/api/installed', '/api/history?range=7d']) { // revalidation as the browser does it
  const r1 = await get(p, auth);
  if (r1.headers.etag) out.routes[p + ' (If-None-Match)'] = await route(p, 100, { 'If-None-Match': r1.headers.etag });
}

out.static = {};
for (const f of ['/', '/app.js', '/style.css', '/manifest.webmanifest', '/sw.js']) {
  const r = await get(f);
  const raw = r.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(r.body).length : r.bytes;
  out.static[f] = { gz: r.bytes, raw, cache: r.headers['cache-control'] || '' };
}
{
  const ts = [], r1 = await get('/app.js');
  for (let i = 0; i < 100; i++) { const t = performance.now(); await get('/app.js', { 'If-None-Match': r1.headers.etag }); ts.push(performance.now() - t); }
  out.static['/app.js 304 p50 ms'] = +pct(ts, 0.5).toFixed(2);
}

// SSE: a full console (1000 lines) first, so init has a realistic size; then 20 clients under 2000 lines/s.
const CLIENTS = 20, RATE = Number(process.env.BENCH_LOGRATE || 2000), SECS = 5;
await ask('pump', { rate: 20000 }); await wait(100); await ask('pump', { rate: 0 });
const sse = [];
for (let i = 0; i < CLIENTS; i++) {
  const c = { bytes: 0, events: 0, init: 0, text: '' };
  sse.push(c);
  http.get({ port, path: '/api/events', headers: auth }, res => {
    res.on('data', d => { c.bytes += d.length; c.text = (c.text + d.toString()).slice(-200); c.events += (d.toString().match(/^event: /gm) || []).length; if (!c.init) c.init = d.length; });
  });
}
await wait(1000);
out.sseInitBytes = sse[0].bytes;
const a = await ask('stats');
await ask('pump', { rate: RATE });
const w0 = sse[0].bytes, e0 = sse[0].events;
await wait(SECS * 1000);
await ask('pump', { rate: 0 });
const b = await ask('stats');
out.sse = {
  clients: CLIENTS, linesPerSec: RATE,
  bytesPerClientPerSec: Math.round((sse[0].bytes - w0) / SECS),
  chunksOrEventsPerClientPerSec: Math.round((sse[0].events - e0) / SECS),
  serverCpuPct: +(100 * (b.cpuMs - a.cpuMs) / (SECS * 1000)).toFixed(1),
  eventLoopP99ms: +b.eldP99.toFixed(2), eventLoopMaxMs: +b.eldMax.toFixed(1),
};
await ask('pump', { rate: RATE });
out.routesUnderLoad = { '/api/installed': await route('/api/installed', 50), '/api/system': await route('/api/system', 50) };
await ask('pump', { rate: 0 });
await wait(500);
const i0 = await ask('stats');
await wait(10000);
const i1 = await ask('stats');
out.idleCpuPct20Clients = +(100 * (i1.cpuMs - i0.cpuMs) / 10000).toFixed(2);
out.rssLoadedMB = Math.round(i1.rss / 1048576);

P.stop();
const j = process.argv.indexOf('--json');
if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
process.exit(0);
