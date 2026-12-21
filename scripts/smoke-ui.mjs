// Headless-Edge smoke test of the new views. Starts the panel itself (random port, temp data, fake Minecraft install, fake third-party hosts).
// Usage: node scripts/smoke-ui.mjs [outDir]   (screenshots go to outDir; exit code 1 on findings)
import { spawn, execFileSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'));
fs.mkdirSync(out, { recursive: true });
const PW = 'geheim1234';
const findings = [];
const bad = (where, msg) => { findings.push(`${where}: ${msg}`); console.log('FINDING', where, msg); };

// ---- fake third-party hosts
const hits = [];
const fake = http.createServer((req, res) => {
  hits.push(req.method + ' ' + req.url);
  const u = new URL(req.url, 'http://x');
  const json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  if (u.pathname === '/fabric/versions/game') return json([{ version: '1.21.5', stable: true }, { version: '1.21.4', stable: true }]);
  if (u.pathname === '/fabric/versions/loader') return json([{ version: '0.16.9', stable: true }]);
  if (u.pathname === '/fabric/versions/installer') return json([{ version: '1.0.1', stable: true }]);
  if (u.pathname === '/mojang/manifest.json') return json({ versions: [] });
  if (u.pathname.startsWith('/modrinth/search')) return json({ hits: [{ project_id: 'AAA', title: 'Fake Mod', description: 'd', downloads: 5, icon_url: null, categories: ['utility'] }], total_hits: 1 });
  if (u.pathname.startsWith('/modrinth/version_files')) return json({});
  if (u.pathname.startsWith('/modrinth/projects')) return json([]);
  if (u.pathname.startsWith('/playit')) { res.statusCode = 401; return json({ status: 'fail', data: 'no' }); }
  res.statusCode = 404; res.end('{}');
});
await new Promise(r => fake.listen(0, '127.0.0.1', r));
const FAKE = `http://127.0.0.1:${fake.address().port}`;

// ---- panel
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-smoke-'));
const mcDir = path.join(data, 'games', 'minecraft');
fs.mkdirSync(path.join(mcDir, 'server', 'mods'), { recursive: true });
fs.writeFileSync(path.join(mcDir, 'state.json'), JSON.stringify({ mcVersion: '1.21.4', loaderVersion: '0.16.9' }));
fs.writeFileSync(path.join(mcDir, 'server', 'fabric-server-launch.jar'), '');
for (const n of ['lithium-1.0.jar', 'odd [name] ä&.jar', 'off.jar.disabled']) fs.writeFileSync(path.join(mcDir, 'server', 'mods', n), 'x' + n);
fs.writeFileSync(path.join(mcDir, 'server', 'server.properties'), 'motd=Hallo\nmax-players=10\ndifficulty=normal\ngamemode=survival\n');
fs.writeFileSync(path.join(mcDir, 'mods.json'), JSON.stringify({ AAA: { file: 'lithium-1.0.jar', title: 'Lithium', version: '1.0', versionId: 'v1', hash: 'h', icon: '', description: 'Schneller' } }));
const port = 18000 + Math.floor(Math.random() * 2000);
const env = { ...process.env, MXB_DATA: data, PORT: String(port), PANEL_PASSWORD: PW, SMOKE_FAKE: FAKE };
execFileSync(process.execPath, [path.join(root, 'server', 'index.js'), '--set-password', PW], { env });
const panel = spawn(process.execPath, ['-r', path.join(root, 'scripts', 'smoke-preload.cjs'), path.join(root, 'server', 'index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let panelOut = '';
panel.stderr.on('data', d => { panelOut += d; });
await new Promise((res, rej) => { panel.stdout.on('data', d => /läuft auf/.test(d) && res()); panel.on('exit', c => rej(new Error('panel exit ' + c + panelOut))); });
const B = `http://127.0.0.1:${port}`;
const login = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PW }) });
const token = login.headers.get('set-cookie').match(/mxbp=([^;]+)/)[1];

// ---- browser
const dbg = 9300 + Math.floor(Math.random() * 500);
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-extensions', `--remote-debugging-port=${dbg}`, `--user-data-dir=${path.join(out, 'prof')}`, 'about:blank'], { stdio: 'ignore' });
let t; for (let i = 0; i < 60 && !t; i++) { await new Promise(r => setTimeout(r, 250)); try { t = await (await fetch(`http://127.0.0.1:${dbg}/json`)).json(); } catch {} }
const ws = new WebSocket(t.find(x => x.type === 'page').webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = {}; let where = 'start';
ws.onmessage = m => {
  const d = JSON.parse(m.data);
  if (d.method === 'Runtime.exceptionThrown') bad(where, 'exception ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(d.params.type)) bad(where, 'console.' + d.params.type + ' ' + d.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 200));
  if (d.method === 'Network.responseReceived' && d.params.response.url.startsWith(B + '/api/') && d.params.response.status >= 400) { const w = where, u = d.params.response.url.replace(B, ''), st = d.params.response.status; setTimeout(async () => { const b = await send('Network.getResponseBody', { requestId: d.params.requestId }).catch(() => null); const body = (b?.body || '').slice(0, 120); if (st < 500 && /"error"/.test(body)) console.log('note', w, st, u, body); else bad(w, `HTTP ${st} ${u} ${body}`); }, 300); }
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !/status of (4|5)\d\d/.test(d.params.entry.text)) bad(where, 'log ' + d.params.entry.text);
  pend[d.id]?.(d.result);
};
const send = (m, pa = {}) => new Promise(r => { pend[++id] = r; ws.send(JSON.stringify({ id, method: m, params: pa })); });
const ev = async e => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.value;
const wait = ms => new Promise(r => setTimeout(r, ms));
for (const d of ['Runtime', 'Network', 'Log', 'Page']) await send(d + '.enable');
await send('Network.setCookie', { name: 'mxbp', value: token, url: B });
const shot = async name => { // whole page height (main scroll area), capped
  const hgt = await ev('Math.min(5000, Math.max(innerHeight, document.documentElement.scrollHeight, Math.max(0, ...[...document.querySelectorAll("*")].map(e => e.scrollHeight))))');
  await send('Emulation.setDeviceMetricsOverride', { width: curW, height: hgt, deviceScaleFactor: 1, mobile: curW < 700 });
  await wait(200); await shotNow(name);
  await send('Emulation.setDeviceMetricsOverride', { width: curW, height: curW < 700 ? 844 : 1000, deviceScaleFactor: 1, mobile: curW < 700 });
};
const shotNow = async name => fs.writeFileSync(path.join(out, name + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
let curW = 1440;
const viewport = (w, h) => (curW = w, send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }));

// in-page checks: literal junk text, horizontal overflow, empty/unfilled labels
const CHECK = `(() => {
  const o = [], t = document.body.innerText;
  for (const w of ['undefined', 'NaN', '[object Object]', 'null']) if (new RegExp('(^|[^\\\\w])' + w.replace(/[\\[\\]]/g, '\\\\$&') + '([^\\\\w]|$)').test(t)) o.push('text contains ' + w);
  if (document.documentElement.scrollWidth > innerWidth + 1) o.push('horizontal overflow ' + document.documentElement.scrollWidth + '>' + innerWidth);
  return o;
})()`;
// clickable things that are safe: nothing that starts a game server, updates the panel or logs out
const UNSAFE = /mx-bikes|start|stopp|neustart|restart|beenden|abmelden|logout|panel.*aktualis|aktualisieren.*panel|passwort|installier/i;
const CLICKS = `(async () => {
  const done = [];
  const view = document.querySelector('.view:not([hidden])') || document.body;
  for (const el of [...view.querySelectorAll('button, input[type=checkbox], select, summary')]) {
    if (el.disabled || el.offsetParent === null) continue;
    const label = (el.textContent || el.id || el.name || el.type).trim().slice(0, 40);
    if (${UNSAFE}.test(label + ' ' + (el.id || ''))) continue;
    if (el.tagName === 'SELECT') { if (el.options.length > 1) { el.selectedIndex = (el.selectedIndex + 1) % el.options.length; el.dispatchEvent(new Event('change', { bubbles: true })); } }
    else el.click();
    done.push(label);
    await new Promise(r => setTimeout(r, 150));
  }
  return done;
})()`;

const pages = process.env.SMOKE_PAGES?.split(',') || ['setup', 'server', 'mods', 'installed', 'settings', 'g/minecraft/overview', 'g/minecraft/settings', 'g/minecraft/world', 'g/minecraft/content', 'g/minecraft/backups', 'g/assetto/overview'];
for (const theme of ['dark', 'light']) {
  for (const [w, h] of [[1440, 1000], [390, 844]]) {
    await viewport(w, h);
    where = 'load';
    await send('Page.navigate', { url: B + '/' }); await wait(1500);
    await ev(`localStorage.setItem('theme','${theme}'); document.documentElement.dataset.theme='${theme}'`);
    for (const pg of pages) {
      const tag = `${theme}-${w}-${pg.replace(/\//g, '_')}`;
      where = tag + ' (hash)';
      await ev(`location.hash='#${pg}'`); await wait(1800);
      const cur = await ev('location.hash');
      if (cur !== '#' + pg && !(pg === 'g/assetto/overview')) bad(where, 'hash became ' + cur);
      for (const m of await ev(CHECK)) bad(where, m);
      await shot(tag);
      if (theme === 'dark' && w === 1440) {
        where = tag + ' (clicks)';
        const done = await ev(CLICKS); await wait(1500);
        console.log(pg, 'clicked', done.length);
        for (const m of await ev(CHECK)) bad(where, m);
        await shot(tag + '-after');
      }
    }
    // sidebar link navigation
    if (w === 1440) {
      await ev(`location.hash='#g/minecraft/overview'`); await wait(1200);
      for (const sec of ['settings', 'world', 'content', 'backups', 'overview']) {
        where = `${theme} sidebar ${sec}`;
        const ok = await ev(`(() => { const a = [...document.querySelectorAll('#navG a')].find(a => a.hash === '#g/minecraft/${sec}'); if (!a) return false; a.click(); return true; })()`);
        await wait(1200);
        if (!ok) bad(where, 'no sidebar link'); else if ((await ev('location.hash')) !== '#g/minecraft/' + sec) bad(where, 'sidebar click gave ' + await ev('location.hash'));
      }
    }
  }
}
ws.close(); edge.kill(); panel.kill('SIGKILL'); fake.close();
if (/Error|Unhandled/.test(panelOut)) bad('panel stderr', panelOut.slice(0, 500));
console.log('screenshots:', out, '\nfake hits:', hits.length, '\nfindings:', findings.length);
fs.writeFileSync(path.join(out, 'findings.txt'), findings.join('\n'));
setTimeout(() => { fs.rmSync(data, { recursive: true, force: true }); process.exit(findings.length ? 1 : 0); }, 800);
