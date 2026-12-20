// Browser benchmark with headless Edge over CDP: first-load requests/bytes/time, long tasks, DOM size and render cost
// of the mods pages, console append cost under a busy log.   node scripts/bench-browser.mjs [--json out.json]
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startPanel, wait } from './bench-lib.mjs';

const P = await startPanel({ mods: 1000 });
const B = `http://localhost:${P.port}`;
const cdpPort = 19500 + Math.floor(Math.random() * 400);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-edge-'));
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-extensions', '--disable-gpu', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let t;
for (let i = 0; i < 60 && !t; i++) { await wait(250); try { t = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json(); } catch {} }
const ws = new WebSocket(t.find(x => x.type === 'page').webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const pend = {}, reqs = new Map(), errors = [];
ws.onmessage = m => {
  const d = JSON.parse(m.data);
  if (d.id) return pend[d.id]?.(d.result);
  if (d.method === 'Network.requestWillBeSent') reqs.set(d.params.requestId, { url: d.params.request.url, t: d.params.timestamp });
  if (d.method === 'Network.loadingFinished') Object.assign(reqs.get(d.params.requestId) || {}, { bytes: d.params.encodedDataLength, end: d.params.timestamp });
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description);
};
const send = (method, params = {}) => new Promise(r => { pend[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value; };
const metrics = async () => Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
await send('Runtime.enable'); await send('Network.enable'); await send('Performance.enable'); await send('Page.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.setBlockedURLs', { urls: ['*mxb-mods.com*', 'https://x/*'] }); // offline images
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Network.setCookie', { name: 'mxbp', value: P.cookie.slice(5), url: B });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__lt=[];new PerformanceObserver(l=>{for(const e of l.getEntries())window.__lt.push(e.duration)}).observe({type:'longtask',buffered:true})` });

const out = { coldStartMsServer: P.coldStartMs };
const t0 = Date.now();
await send('Page.navigate', { url: B + '/' });
// "ready" = the game switcher and the first page are drawn: no request in flight for 300 ms
let quietSince = 0;
for (let i = 0; i < 100; i++) {
  await wait(50);
  const open = [...reqs.values()].filter(r => !r.end && !/\/api\/events/.test(r.url)).length;
  if (open === 0 && reqs.size > 3) { quietSince ||= Date.now(); if (Date.now() - quietSince > 300) break; } else quietSince = 0;
}
const nav = await ev(`(() => { const n = performance.getEntriesByType('navigation')[0]; const p = performance.getEntriesByType('paint'); return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), fcp: Math.round(p.find(x => x.name === 'first-contentful-paint')?.startTime || 0) }; })()`);
const rs = [...reqs.values()].filter(r => !/\/api\/events/.test(r.url));
const first = Math.min(...rs.map(r => r.t));
out.firstLoad = { ...nav, requests: rs.length, kbTransferred: Math.round(rs.reduce((s, r) => s + (r.bytes || 0), 0) / 1024),
  lastResponseMs: Math.round(1000 * (Math.max(...rs.map(r => r.end || 0)) - first)), longTasks: await ev('window.__lt.length'), longTaskMs: Math.round(await ev('window.__lt.reduce((a,b)=>a+b,0)')),
  sequence: rs.map(r => r.url.replace(B, '') + ' +' + Math.round(1000 * (r.t - first))).join(' | ') };

// repeat visit over a 60 ms-latency link (a phone or a remote panel): browser cache on, how long until the last response
await send('Network.setCacheDisabled', { cacheDisabled: false });
await send('Network.emulateNetworkConditions', { offline: false, latency: 60, downloadThroughput: -1, uploadThroughput: -1 });
for (const pass of ['coldCache', 'repeat']) {
  reqs.clear();
  const t1 = Date.now();
  await send('Page.navigate', { url: B + '/' });
  let quiet = 0;
  for (let i = 0; i < 200; i++) { await wait(25); const open = [...reqs.values()].filter(r => !r.end && !/\/api\/events/.test(r.url)).length; if (!open && reqs.size > 3) { quiet ||= Date.now(); if (Date.now() - quiet > 250) break; } else quiet = 0; }
  const rr = [...reqs.values()].filter(r => !/\/api\/events/.test(r.url)), f0 = Math.min(...rr.map(r => r.t));
  (out.slowLink ??= {})[pass] = { requests: rr.length, lastResponseMs: Math.round(1000 * (Math.max(...rr.map(r => r.end || 0)) - f0)), kbTransferred: Math.round(rr.reduce((a, r) => a + (r.bytes || 0), 0) / 1024) };
}
await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await send('Network.setCacheDisabled', { cacheDisabled: true });
// installed mods page (1000 tracks + 1000 bikes)
{
  await ev(`location.hash = '#installed'`); await wait(1500);
  out.installedPage = await ev(`(async () => { const s = performance.now(); await loadInstalled(); const ms = performance.now() - s; document.body.offsetHeight; const withLayout = performance.now() - s; return { loadAndRenderMs: Math.round(ms), withLayoutMs: Math.round(withLayout), domNodes: document.getElementsByTagName('*').length, rows: document.querySelectorAll('#trackList li, #bikeList li').length }; })()`);
  out.renderTracksMs = await ev(`(() => { const s = performance.now(); for (let i = 0; i < 5; i++) { renderTracks(); renderBikes(); } return +((performance.now() - s) / 5).toFixed(1); })()`);
}
// mxb-mods browser: 1500 cards (all pages scrolled in)
await ev(`location.hash = '#mods'`); await wait(500);
out.browsePage = await ev(`(async () => { const s = performance.now(); await loadBrowse('track'); const first = performance.now() - s;
  const s2 = performance.now(); while (!$('#btnMore').hidden) showMore(); const all = performance.now() - s2;
  const s3 = performance.now(); browse.q = 'Mod 1'; browse.shown = 48; renderGrid(); const search = performance.now() - s3; browse.q = ''; browse.shown = 48; renderGrid();
  return { firstRenderMs: Math.round(first), showAllMs: Math.round(all), searchRenderMs: +search.toFixed(1), domNodesAll: (() => { while (!$('#btnMore').hidden) showMore(); return document.getElementsByTagName('*').length; })() }; })()`);
// live table: 30 riders re-rendered 200x
out.renderLiveMs = await ev(`(() => { const riders = {}; for (let i = 0; i < 30; i++) riders[i] = { num: i, name: 'Rider ' + i, bike: 'KTM 450', laps: i, last: 61234, best: 60000 + i, lastLapAt: i, status: '' };
  const s = performance.now(); for (let i = 0; i < 200; i++) { riders[0].laps = i; renderLive({ connected: true, event: { name: 'E', track: 'T' }, session: { name: 'RACE1' }, weather: null, riders }); } return +((performance.now() - s) / 200).toFixed(2); })()`);
// console under load
await ev(`location.hash = '#server'`); await wait(1000);
await ev(`window.__lt.length = 0`);
const m0 = await metrics();
await P.ask('pump', { rate: 2000 });
await wait(5000);
await P.ask('pump', { rate: 0 });
await wait(500);
const m1 = await metrics();
out.consoleLoad5s = { linesPerSec: 2000, mainThreadBusyPct: +(100 * (m1.TaskDuration - m0.TaskDuration) / 5.5).toFixed(1), scriptPct: +(100 * (m1.ScriptDuration - m0.ScriptDuration) / 5.5).toFixed(1),
  layoutPct: +(100 * (m1.LayoutDuration - m0.LayoutDuration) / 5.5).toFixed(1), stylePct: +(100 * (m1.RecalcStyleDuration - m0.RecalcStyleDuration) / 5.5).toFixed(1), layoutCount: m1.LayoutCount - m0.LayoutCount, styleRecalc: m1.RecalcStyleCount - m0.RecalcStyleCount, longTasks: await ev('window.__lt.length'), consoleChildren: await ev(`$('#console').childNodes.length`) };
out.jsErrors = errors.length ? errors : 'none';

ws.close(); edge.kill(); P.stop();
await wait(300); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
const j = process.argv.indexOf('--json');
if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
process.exit(0);
