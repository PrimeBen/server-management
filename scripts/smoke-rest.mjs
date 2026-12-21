// Headless-Edge smoke test for everything outside the MX Bikes and new Minecraft pages:
// Assetto Corsa (fake install), login/lockout/Host check, hash routing, settings sections, 390 px layout.
// Usage: node scripts/smoke-rest.mjs [shotDir]. Starts its own panel on a random port with a temp MXB_DATA.
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.argv[2] || path.join(os.tmpdir(), 'smoke-rest');
fs.mkdirSync(SHOTS, { recursive: true });
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PW = 'geheim1234';
const wait = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const check = (ok, what, extra = '') => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + extra}`); };

// ---------- panel ----------
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-rest-'));
const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(data, f)), { recursive: true }); fs.writeFileSync(path.join(data, f), t); };
// fake Assetto Corsa install: binary, CSP-prefixed track, a layout track, a car with skins
const AC = 'games/assetto';
w(`${AC}/server/AssettoServer`, 'x');
w(`${AC}/assetto.json`, '{"version":"v0.0.54"}');
w(`${AC}/releases.json`, JSON.stringify({ at: Date.now(), list: [{ tag: 'v0.0.55', pre: false }, { tag: 'v0.0.54', pre: false }] })); // no GitHub call
w(`${AC}/server/cfg/server_cfg.ini`, '[SERVER]\r\nNAME=Test\r\nCARS=ferrari\r\nTRACK=csp/2144/../monza\r\nCONFIG_TRACK=\r\nMAX_CLIENTS=2\r\nUDP_PORT=9600\r\nTCP_PORT=9600\r\nHTTP_PORT=8081\r\nPASSWORD=\r\nADMIN_PASSWORD=adm\r\n');
w(`${AC}/server/cfg/entry_list.ini`, '[CAR_0]\r\nMODEL=ferrari\r\nSKIN=red\r\n\r\n[CAR_1]\r\nMODEL=ferrari\r\nSKIN=blue\r\n');
w(`${AC}/server/content/cars/ferrari/data/car.ini`, '[HEADER]\n');
w(`${AC}/server/content/cars/ferrari/ui/ui_car.json`, '{"name":"Ferrari <b>F40</b>",}');
w(`${AC}/server/content/cars/ferrari/skins/red/ui_skin.json`, '{}');
w(`${AC}/server/content/cars/ferrari/skins/blue/ui_skin.json`, '{}');
w(`${AC}/server/content/tracks/monza/data/surfaces.ini`, '');
w(`${AC}/server/content/tracks/monza/ui/ui_track.json`, '{"name":"Monza"}');
w(`${AC}/server/content/tracks/spa/gp/data/surfaces.ini`, '');
w(`${AC}/server/content/tracks/spa/short/data/surfaces.ini`, '');
w(`${AC}/server/content/tracks/spa/ui/gp/ui_track.json`, '{"name":"Spa GP"}');

let panel, port, B;
async function startPanel(extra = {}) {
  port = extra.PORT ? Number(extra.PORT) : 18000 + Math.floor(Math.random() * 2000); B = `http://127.0.0.1:${port}`;
  const env = { ...process.env, MXB_DATA: data, PORT: String(port), PANEL_PASSWORD: PW, ...extra };
  if (!fs.existsSync(path.join(data, 'panel.json'))) execFileSync(process.execPath, [path.join(ROOT, 'server/index.js'), '--set-password'], { env }); // again would change the hash and end all sessions
  panel = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; panel.stderr.on('data', d => { err += d; });
  panel.stdout.on('data', () => {});
  panel.errText = () => err;
  for (let i = 0; i < 40; i++) { await wait(250); try { if ((await fetch(B + '/api/me')).ok) return; } catch {} }
  throw new Error('panel did not start: ' + err);
}
const stopPanel = () => new Promise(r => { if (!panel || panel.exitCode !== null) return r(); panel.on('exit', r); panel.kill(); });
const rawGet = (p, host) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p, headers: { Host: host }, agent: false }, r => { let t = ''; r.on('data', d => t += d); r.on('end', () => res({ status: r.statusCode, text: t })); }).on('error', rej));

// ---------- browser ----------
let edge, ws, id = 0; const pend = {}; const errors = [];
async function openBrowser() {
  const dport = 19000 + Math.floor(Math.random() * 900);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-rest-'));
  edge = spawn(EDGE, ['--headless=new', '--disable-extensions', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
  let t; for (let i = 0; i < 60 && !t; i++) { await wait(250); try { t = await (await fetch(`http://127.0.0.1:${dport}/json`)).json(); } catch {} }
  ws = new WebSocket(t.find(x => x.type === 'page').webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push('console.error ' + d.params.args.map(a => a.value ?? a.description).join(' '));
    pend[d.id]?.(d.result);
  };
  await send('Runtime.enable'); await send('Page.enable');
  return { prof };
}
const send = (m, p = {}) => new Promise(r => { pend[++id] = r; ws.send(JSON.stringify({ id, method: m, params: p })); });
const ev = async e => { const r = (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })); return r.result?.value; };
const size = (wd, h = 900) => send('Emulation.setDeviceMetricsOverride', { width: wd, height: h, deviceScaleFactor: 1, mobile: wd < 700 });
const go = async (url, ms = 900) => { await send('Page.navigate', { url }); await wait(ms); };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); };
const setHash = async (h, ms = 700) => { await ev(`location.hash='${h}'`); await wait(ms); };
const visibleView = () => ev(`[...document.querySelectorAll('.view')].filter(v=>!v.hidden).map(v=>v.id).join(',')`);
const typeIn = (sel, val) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.value=${JSON.stringify(val)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const click = sel => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
async function login(pw) {
  await go(B + '/', 1000);
  await typeIn('#loginPw', pw); await ev(`document.querySelector('#loginForm').requestSubmit()`); await wait(1800);
}

async function main() {
  await startPanel();
  await openBrowser();
  await size(1280);
  await ev(`try{localStorage.clear()}catch(e){}`);

  // ----- auth -----
  await go(B + '/', 1000);
  check(await ev(`!document.querySelector('#login').hidden`), 'login page shown when logged out');
  await login('falsch-falsch');
  check(/Falsches Passwort \(noch 4 Versuche\)/.test(await ev(`document.querySelector('#loginErr').textContent`)), 'wrong password message', await ev(`document.querySelector('#loginErr').textContent`));
  await login(PW);
  check(await ev(`document.querySelector('#login').hidden`), 'login ok hides login page');
  // session persists across panel restart
  await stopPanel(); const oldPort = port; await startPanel({ PORT: String(oldPort) });
  await go(B + '/', 1500);
  check(await ev(`document.querySelector('#login').hidden`), 'session survives panel restart');

  // ----- routes -----
  const routes = ['setup', 'live', 'server', 'mods', 'installed', 'settings', 'tracks', 'bikes', 'results', 'g/minecraft/overview', 'g/minecraft/settings', 'g/minecraft/world', 'g/minecraft/content', 'g/minecraft/backups',
    'g/assetto/overview', 'g/assetto/settings', 'g/assetto/content', 'g/assetto/world', 'g/assetto/backups', 'g/nope/overview', 'g/assetto', 'unsinn', '', 'g/assetto/content/'];
  await go(B + '/#setup', 1500);
  for (const r of routes) {
    await setHash(r);
    const v = await visibleView(), h = await ev('location.hash');
    const cur = await ev(`[...document.querySelectorAll('nav:not([hidden]) a[aria-current]')].map(a=>a.getAttribute('href')).join(',')`);
    const gear = await ev(`document.querySelector('#gear').getAttribute('aria-current')`);
    console.log(`     #${r.padEnd(24)} -> view=${v} hash=${h} nav-current=${cur} gear=${JSON.stringify(gear)}`);
    check(v.split(',').length === 1, `route #${r}: exactly one view visible`, v);
    check((gear === 'page') === (r === 'settings'), `route #${r}: gear aria-current only on settings`, JSON.stringify(gear));
  }
  // direct loads
  for (const r of ['g/assetto/content', 'g/minecraft/world', 'settings']) {
    await go(`${B}/#${r}`, 1800);
    check((await visibleView()) === (r.startsWith('g/') ? 'view-g' : 'view-settings'), `direct load #${r}`, await visibleView());
  }

  // ----- Assetto Corsa -----
  await go(`${B}/#g/assetto/overview`, 1800);
  await shot('ac-overview');
  check(!/undefined|\[object/.test(await ev(`document.querySelector('#view-g').innerText`)), 'ac overview has no undefined/[object]');
  await setHash('g/assetto/settings', 1200); await shot('ac-settings');
  const opts = await ev(`[...document.querySelectorAll('#gSettings select, #mcVersion select')].map(s=>s.name+':'+[...s.options].map(o=>o.value).join('|')).join(' ; ')`);
  console.log('     ac settings selects:', opts);
  check(/latest/.test(opts), 'ac version picker has latest');
  await setHash('g/assetto/content', 1200); await shot('ac-content');
  const lu = await ev(`JSON.stringify({track: document.querySelector('#luTrack').value, tracks:[...document.querySelector('#luTrack').options].map(o=>o.value), layouts:[...document.querySelector('#luLayout').options].map(o=>o.value), total: document.querySelector('#luTotal').textContent, html: document.querySelector('#luCars').innerHTML.includes('<b>F40')})`);
  console.log('     lineup:', lu);
  check(JSON.parse(lu).track === 'monza' && !JSON.parse(lu).html, 'lineup shows CSP-prefixed TRACK as monza, names escaped');
  // change to spa/short with 3 cars via UI, save, check cfg keeps csp prefix
  await ev(`(()=>{const s=document.querySelector('#luTrack');s.value='spa';s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await wait(300);
  await ev(`(()=>{const s=document.querySelector('#luLayout');s.value='short';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await ev(`(()=>{const i=document.querySelector('#luCars input[type=number]');i.value='3';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await ev(`document.querySelector('#gLineup').requestSubmit()`); await wait(1000);
  const cfg = fs.readFileSync(path.join(data, AC, 'server/cfg/server_cfg.ini'), 'latin1');
  console.log('     cfg after save:', cfg.split(/\r?\n/).filter(l => /^(TRACK|CONFIG_TRACK|MAX_CLIENTS|CARS)=/.test(l)).join(' '));
  check(/TRACK=csp\/2144\/\.\.\/spa/.test(cfg) && /CONFIG_TRACK=short/.test(cfg) && /MAX_CLIENTS=3/.test(cfg), 'lineup save keeps CSP prefix, layout, slots');
  await shot('ac-lineup-saved');
  // join link / reach check endpoint
  const cookie = await ev(`document.cookie`); // HttpOnly: empty; use fetch inside page
  const chk = await ev(`fetch('/api/g/assetto/check').then(r=>r.status+' '+r.headers.get('content-type'))`);
  console.log('     /check:', chk);
  // upload a car zip via the file input
  const zipDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-zip-'));
  const carDir = path.join(zipDir, 'src', 'lancia'); fs.mkdirSync(path.join(carDir, 'data'), { recursive: true }); fs.mkdirSync(path.join(carDir, 'skins', 's1'), { recursive: true });
  fs.writeFileSync(path.join(carDir, 'data', 'car.ini'), '[HEADER]'); fs.writeFileSync(path.join(carDir, 'skins', 's1', 'ui_skin.json'), '{}');
  execFileSync('C:/Windows/System32/tar.exe', ['-a', '-cf', path.join(zipDir, 'lancia.zip'), '-C', path.join(zipDir, 'src'), 'lancia']);
  const { root } = await send('DOM.getDocument'); const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#gFile' });
  await send('DOM.setFileInputFiles', { nodeId, files: [path.join(zipDir, 'lancia.zip')] });
  await click('#btnGUpload'); await wait(2500);
  const upState = await ev(`document.querySelector('#gUploadState').textContent`);
  console.log('     upload state:', upState);
  check(/Fertig/.test(upState) && fs.existsSync(path.join(data, AC, 'server/content/cars/lancia')), 'car zip upload installs the car');
  // non-archive upload message
  fs.writeFileSync(path.join(zipDir, 'x.txt'), 'x');
  const n2 = (await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#gFile' })).nodeId;
  await send('DOM.setFileInputFiles', { nodeId: n2, files: [path.join(zipDir, 'x.txt')] });
  await click('#btnGUpload'); await wait(1500);
  check(/Bitte eine \.zip/.test(await ev(`document.querySelector('#gUploadState').textContent`)), 'wrong file type gives a clear message', await ev(`document.querySelector('#gUploadState').textContent`));
  // console: command without server running
  await setHash('g/assetto/overview', 800);
  await typeIn('#gCmdInput', '/help'); await ev(`document.querySelector('#gCmdForm').requestSubmit()`); await wait(800);
  console.log('     console after command:', (await ev(`document.querySelector('#gConsole').textContent`)).slice(-160).replace(/\n/g, ' | '));

  // ----- settings page sections -----
  await go(`${B}/#settings`, 2500);
  errors.length = 0;
  await shot('settings');
  const texts = await ev(`[...document.querySelectorAll('#view-settings .state')].map(e=>e.id+'='+e.textContent.trim().slice(0,80)).join('\\n')`);
  console.log('     settings states:\n' + texts.split('\n').map(l => '       ' + l).join('\n'));
  const hist = await ev(`document.querySelector('#histBody').innerText.slice(0,120)`);
  console.log('     history:', hist.replace(/\n/g, ' | '));
  check(!/undefined|\[object|NaN/.test(await ev(`document.querySelector('#view-settings').innerText`)), 'settings page has no undefined/NaN');
  // password form: too short rejected by server
  const short = await ev(`fetch('/api/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({current:'${PW}',next:'abc'})}).then(r=>r.status+' '+r.text())`);
  console.log('     short pw:', short);
  // theme toggle
  const t1 = await ev(`document.documentElement.dataset.theme`); await click('#btnTheme'); const t2 = await ev(`document.documentElement.dataset.theme`);
  check(t1 !== t2, `theme toggles (${t1} -> ${t2})`);
  await shot('settings-' + t2);
  await click('#btnTheme');

  // ----- responsive 390 -----
  await size(390, 800);
  for (const r of ['setup', 'server', 'settings', 'g/assetto/content', 'g/assetto/overview']) {
    await go(`${B}/#${r}`, 1500);
    const ov = await ev(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    check(ov <= 1, `390px: no horizontal overflow on #${r}`, `overflow ${ov}px`);
    await shot('m-' + r.replace(/\//g, '_'));
  }
  await size(1280);

  // ----- keyboard focus order of the nav -----
  await go(`${B}/#setup`, 1500);
  await ev(`document.body.focus()`);
  const order = [];
  for (let i = 0; i < 14; i++) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); order.push(await ev(`(document.activeElement.id||document.activeElement.getAttribute('href')||document.activeElement.textContent.trim().slice(0,20))`)); }
  console.log('     tab order:', order.join(' > '));

  // ----- logout -----
  await click('#btnLogout'); await wait(1200);
  check(await ev(`!document.querySelector('#login').hidden`), 'logout shows login page');
  check((await fetch(B + '/api/setup')).status === 401, 'api 401 after logout');

  // ----- Host check -----
  const bad = await rawGet('/', 'evil.example.org');
  console.log('     421 text:', bad.status, bad.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300));
  check(bad.status === 421, 'unknown Host gets 421');
  await stopPanel(); await startPanel({ MXB_ALLOWED_HOSTS: "evil.example.org", PORT: String(port) });
  check((await rawGet('/', 'evil.example.org')).status === 200, 'MXB_ALLOWED_HOSTS lets the name in');
  await stopPanel(); await startPanel({ PORT: String(port) });

  // ----- lockout (last: it blocks this IP) -----
  await login('x1x1x1x1'); // fresh browser state: first tries
  let msg = '';
  for (let i = 0; i < 6; i++) { await typeIn('#loginPw', 'bad-' + i + 'xxxx'); await ev(`document.querySelector('#loginForm').requestSubmit()`); await wait(1500); msg = await ev(`document.querySelector('#loginErr').textContent`); }
  console.log('     lockout msg:', msg);
  check(/Zu viele Fehlversuche|gesperrt/.test(msg), 'lockout message shown');
  await shot('login-lockout');

  console.log(errors.length ? 'JS errors:\n' + errors.join('\n') : 'JS errors: none');
  if (errors.length) fails++;
}

try { await main(); } catch (e) { fails++; console.log('ERROR', e.stack); }
try { ws?.close(); edge?.kill(); } catch {}
await stopPanel();
await wait(500);
try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
console.log(fails ? `${fails} Problem(e)` : 'alles ok');
process.exit(fails ? 1 : 0);
