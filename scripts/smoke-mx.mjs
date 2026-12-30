// Headless-Edge smoke test for the MX Bikes pages against a panel this script starts itself
// (random port, temp MXB_DATA, fake MX install). Nothing leaves the machine.
// Usage: node scripts/smoke-mx.mjs [outDir]    (screenshots go to outDir, default: os.tmpdir()/smoke-mx)
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { startPanel } = require('../test/panel-harness.js');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const out = process.argv[2] || path.join(os.tmpdir(), 'smoke-mx');
fs.mkdirSync(out, { recursive: true });

// ---------- fake MX install ----------
const w = (p, c = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
const DEDICATED = [
  '; Server settings, written by hand', '[connection]', 'name = Müller\'s Server', 'maxclient = 16', 'password =', 'admin_password = secret',
  'MOTD = Grüße äöü', '', '# a comment', '[event]', 'name = Training', 'track = Hawkstone Park', 'track_layout = Short', 'tracks_shuffle = 0',
  'category = MX1', 'allowed_bikes = Bike 1/Bike 3', '', '[events]', 'track2 = Pack Track 1', 'track2_layout = Long', '',
  '[weather]', 'conditions = 5', 'temperature = 18', '', '[race]', 'practice_length = 20', 'race_length_format = 0', 'race_length = 100', 'restart_delay = 300', '',
].join('\r\n');
const seed = data => {
  const game = path.join(data, 'game', 'mxbikes-1.0'), mods = path.join(game, 'mods');
  w(path.join(game, 'mxbikes.exe'), '');
  fs.writeFileSync(path.join(game, 'dedicated.ini'), Buffer.from(DEDICATED, 'latin1'));
  w(path.join(game, 'mxbikes.ini'), '[mods]\nfolder=\n');
  w(path.join(game, 'tracks', 'Hawkstone Park.pkz'));
  w(path.join(game, 'tracks', 'Stock Folder Track', 'x.txt'));
  w(path.join(game, 'tracks', 'motocross', 'Glen Helen.pkz'));
  w(path.join(game, 'results', 'event1.html'), '<html><body>Ergebnis</body></html>');
  const src = {}, pack = { title: 'Big <Pack> "10"', link: 'https://mxb-mods.com/pack/', url: 'https://mega.nz/file/a', image: '', installedAt: '2020-01-01T00:00:00Z' };
  for (let i = 1; i <= 10; i++) { w(path.join(mods, 'bikes', `Bike ${i}.pkz`)); src[`Bike ${i}.pkz`] = pack; }
  w(path.join(mods, 'bikes', 'Ünï çød€ Bike.pkz')); w(path.join(mods, 'bikes', 'Single.pkz'));
  src['Single.pkz'] = { title: 'Single', link: 'https://mxb-mods.com/single/', url: 'https://mega.nz/file/b', installedAt: '2020-01-01T00:00:00Z' };
  for (const f of ['Old A', 'Old B']) { w(path.join(mods, 'bikes', f + '.pkz')); src[f + '.pkz'] = { title: 'Old', link: 'https://mxb-mods.com/old/' }; } // no url
  for (let i = 1; i <= 3; i++) { w(path.join(mods, 'tracks', 'motocross', `Pack Track ${i}.pkz`)); src[`Pack Track ${i}.pkz`] = { ...pack, title: 'Track pack' }; }
  for (let i = 1; i <= 9; i++) w(path.join(mods, 'tracks', 'supercross', `SX ${i}.pkz`));
  w(path.join(mods, 'tyres', 'tyre.pkz'));
  w(path.join(data, 'sources.json'), JSON.stringify(src));
  const items = (n, k) => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, title: i === 0 ? 'Ünïcode &amp; <b>Track</b>' : `${k} ${i}`, link: `https://mxb-mods.com/${k}-${i}/`, date: '2024-01-01T00:00:00', modified: '2025-01-01T00:00:00', types: i % 2 ? ['motocross'] : ['supercross', 'compound'], image: '' }));
  w(path.join(data, 'cache', 'tracks.json'), JSON.stringify(items(130, 'Track')));
  w(path.join(data, 'cache', 'bikes.json'), JSON.stringify(items(60, 'Bike').map(i => ({ ...i, types: [] }))));
  const p = path.join(data, 'panel.json');
  fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), gameDir: game }));
  return game;
};

// a real ZeroTier adapter on this PC must not count: the checks below expect "not connected"
const fakeZt = new URL("../test/fake-zerotier.js", import.meta.url);
const panel = await startPanel({ env: { NODE_OPTIONS: `--require ${JSON.stringify(require("url").fileURLToPath(fakeZt).replace(/\\/g, "/"))}` }, setup: d => { seed(d); } });
const game = path.join(panel.data, 'game', 'mxbikes-1.0');
const B = `http://127.0.0.1:${panel.port}`;
const cookie = (await panel.login()).split('=')[1];

// ---------- CDP ----------
const port = 9400 + Math.floor(Math.random() * 400);
const edge = spawn(EDGE, ['--headless=new', '--disable-extensions', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(out, 'prof')}`, 'about:blank'], { stdio: 'ignore' });
let t; for (let i = 0; i < 60 && !t; i++) { await new Promise(r => setTimeout(r, 250)); try { t = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch {} }
const ws = new WebSocket(t.find(x => x.type === 'page').webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
let id = 0; const pend = {}; const problems = [];
const where = { page: '' };
const bad = msg => problems.push(`[${where.page}] ${msg}`);
ws.onmessage = m => {
  const d = JSON.parse(m.data);
  if (d.method === 'Runtime.exceptionThrown') bad('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(d.params.type)) bad('console.' + d.params.type + ': ' + d.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 200));
  if (d.method === 'Network.responseReceived' && d.params.response.url.includes('/api/') && d.params.response.status >= 400 && !expectFail.some(r => r.test(d.params.response.url))) bad(`HTTP ${d.params.response.status} ${d.params.response.url.replace(B, '')}`);
  pend[d.id]?.(d.result);
};
const expectFail = [];
const send = (m, pa = {}) => new Promise(r => { pend[++id] = r; ws.send(JSON.stringify({ id, method: m, params: pa })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) bad('eval: ' + (r.exceptionDetails.exception?.description || '').slice(0, 200)); return r.result?.value; };
const wait = ms => new Promise(r => setTimeout(r, ms));
await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCookie', { name: 'mxbp', value: cookie, url: B });
const size = async (wd, ht = 900) => send('Emulation.setDeviceMetricsOverride', { width: wd, height: ht, deviceScaleFactor: 1, mobile: wd < 700 });
const shot = async name => fs.writeFileSync(path.join(out, name + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
const scan = async () => {
  const text = await ev('document.body.innerText');
  for (const bw of ['undefined', 'NaN', '[object Object]', 'null']) if (new RegExp(`(^|[^\\w])${bw.replace(/[[\]]/g, '\\$&')}([^\\w]|$)`).test(text)) bad(`page text contains "${bw}"`);
  const over = await ev('document.documentElement.scrollWidth > innerWidth + 1');
  if (over) bad('horizontal overflow (scrollWidth > viewport)');
};
const go = async (hash, ms = 900) => { where.page = hash; await ev(`location.hash='${hash}'`); await wait(ms); };
const ok = (c, msg) => { if (!c) bad('CHECK FAILED: ' + msg); };
const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)},{method:'${m}',headers:{'Content-Type':'application/json'},body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))`);

await size(1280);
await send('Page.navigate', { url: B + '/' }); await wait(1800);
await ev(`localStorage.setItem('theme','light');document.documentElement.dataset.theme='light'`);

// ---- static audit: every button/id in index.html is referenced by app.js (dead buttons) ----
{
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  for (const m of html.matchAll(/<button[^>]*\sid="(\w+)"/g)) if (!js.includes(`#${m[1]}`) && !js.includes(`'${m[1]}'`)) bad(`button #${m[1]} has no handler in app.js`);
  for (const m of html.matchAll(/data-admin="(\w+)"/g)) if (!js.includes('data-admin') && !js.includes('dataset.admin')) bad(`data-admin ${m[1]} unhandled`);
}

// ---- Einrichtung ----
await go('#setup', 1500); await scan(); await shot('setup-light');
await ev(`document.querySelectorAll('#steps > details').forEach(d=>d.open=true);document.querySelector('#manual').open=true`);
await wait(300); await scan();
ok((await ev(`document.querySelector('#basicsForm [name="connection.name"]').value`)) === "Müller's Server", 'basics shows server name with umlaut');
ok((await ev(`document.querySelector('#basicsForm [type=submit]').disabled`)) === false, 'basics save enabled');
// basics round trip: change max players, other lines untouched
const before = fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
await ev(`(()=>{const f=document.querySelector('#basicsForm');f.elements['connection.maxclient'].value='20';f.requestSubmit()})()`); await wait(700);
const after = fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
ok(/maxclient = 20/.test(after) && /Grüße äöü/.test(after), 'basics saved, umlauts intact (latin1)');
ok(/allowed_bikes = Bike 1\/Bike 3/.test(after) && /track2_layout = Long/.test(after), 'basics save kept allowed_bikes and layouts');
if (/; Server settings, written by hand/.test(before) && !/; Server settings, written by hand/.test(after)) bad('comment at top of dedicated.ini lost on save');
if (/# a comment/.test(before) && !/# a comment/.test(after)) bad('comment line lost on save');
expectFail.push(/\/api\/config$/);
const pr = await api('POST', '/api/config', { values: {}, gamePort: 80 });
expectFail.pop();
ok(pr.s === 400 && /1024/.test(pr.j.error), 'invalid port refused by the server');
await shot('setup-open-light');
// one-click setup job UI, fed with fake jobs (the real run needs the network)
await go('#setup', 800);
const steps = [['system','Programme prüfen','ok',''],['game','MX Bikes laden und entpacken','run','wird entpackt …'],['wine','Wine einrichten','','' ],['track','Erste Strecke installieren','fail','<b>x</b> & Co'],['start','Server starten','skip','nur auf dem Linux-Server']].map(([key,name,state,note])=>({key,name,state,note}));
await ev(`renderSetupJob({id:'setup',title:'Einrichtung',state:'lädt',progress:0.4,bytes:1e9,steps:${JSON.stringify(steps)}})`); await wait(200); await scan(); await shot('setup-job-light');
ok(!(await ev(`!!document.querySelector('#autoSteps b')`)), 'setup step note is escaped');
await ev(`renderSetupJob({id:'setup',title:'Einrichtung',state:'fertig',progress:1,steps:${JSON.stringify(steps)},result:{port:54210,ips:['192.168.1.5'],upnp:false,external:null,cgnat:true}})`); await wait(200); await scan(); await shot('setup-done-light');
await ev(`renderSetupJob({id:'setup',title:'Einrichtung',state:'fehler',error:'Zu wenig Speicher <i>',steps:${JSON.stringify(steps)}})`); await wait(200); await scan();
ok(!(await ev(`!!document.querySelector('#autoDone i')`)), 'setup error text is escaped');
// one-click setup: form validation only (no real run: needs the network)
ok(await ev(`document.querySelector('#autoForm [name=name]').required`), 'auto form name required');

// ---- Live ----
await go('#live', 1200); await scan(); await shot('live-light');
ok((await ev(`document.querySelectorAll('#resultList button').length`)) === 1, 'result list shows the one result');
await ev(`renderLive({connected:true,event:{type:'x',name:'Training',track:'Hawkstone Park'},session:{name:'RACE1',state:'x'},weather:{conditions:'CLEAR',temp:'20'},riders:{5:{num:'5',name:'<img src=x onerror=alert(1)>',bike:'KTM',laps:3,last:61234,best:60001,lastLapAt:5,status:''},7:{num:'7',name:'Bob',bike:'',laps:0,last:null,best:0,lastLapAt:0,status:''}}})`);
await wait(200); await scan(); await shot('live-riders-light');
ok((await ev(`document.querySelectorAll('#liveTable tbody tr').length`)) === 2 && !(await ev(`!!document.querySelector('#liveTable img')`)), 'live rows rendered, name escaped');
await ev(`renderLive({connected:true,event:null,session:null,weather:null,riders:{undefined:{laps:1,last:null,best:0,lastLapAt:0,status:''}}})`);
await wait(150); await scan();
await ev(`renderLive(null)`);

// ---- Server ----
await go('#server', 1500); await scan(); await shot('server-light');
ok(await ev(`!document.querySelector('#cfgForm [type=submit]').disabled`), 'cfg save enabled');
// round trip: change the event name only, nothing else may change
const s0 = fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
await ev(`(()=>{const f=document.querySelector('#cfgForm');f.elements['event.name'].value='Abend Rennen';f.requestSubmit()})()`); await wait(800);
const s1 = fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
const norm = s => s.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => l.replace(/\s*=\s*/, '=').trim());
const a = norm(s0), b = norm(s1);
const lost = a.filter(l => !b.includes(l) && !/^name=Training$/.test(l)), added = b.filter(l => !a.includes(l) && l !== 'name=Abend Rennen');
if (lost.length) bad('config save lost/changed lines: ' + JSON.stringify(lost));
if (added.length) bad('config save added lines the user did not touch: ' + JSON.stringify(added));
await go('#server', 800);
ok((await ev(`document.querySelector('#cfgForm [name="event.name"]').value`)) === 'Abend Rennen', 'event name persisted after reload');
ok((await ev(`document.querySelector('#cfgForm [name="weather.conditions"]').value`)) !== '', 'weather select shows the stored value 5 (select has no option for it)');
// raw editor
await ev(`document.querySelector('#cfgForm details.more').open=true`);
const rawOk = await ev(`document.querySelector('#rawCfg').value.includes('allowed_bikes')`); ok(rawOk, 'raw editor holds config');
expectFail.push(/\/api\/config$/);
await ev(`document.querySelector('#rawCfg').value='[connection]\\nname=x';window.confirm=()=>true;document.querySelector('#btnRawSave').click()`); await wait(500);
ok(/fehlt \[event\]/.test(await ev(`document.querySelector('#cfgState').textContent`)), 'raw save without [event] refused');
expectFail.pop();
// profiles
await ev(`(()=>{document.querySelector('#profileName').value='Test Profil äö';document.querySelector('#profileForm').requestSubmit()})()`); await wait(600);
ok((await ev(`document.querySelectorAll('#profileList li .name').length`)) === 1, 'profile saved and listed');
await ev(`window.confirm=()=>true;document.querySelector('[data-load]').click()`); await wait(700);
ok(/geladen/.test(await ev(`document.querySelector('#profileState').textContent`)), 'profile loads');
await ev(`window.confirm=()=>true;document.querySelector('[data-delprofile]').click()`); await wait(600);
ok((await ev(`document.querySelectorAll('#profileList li .name').length`)) === 0, 'profile deleted');
// schedule: overnight row, save, reload
await ev(`document.querySelector('#schedRows').closest('details').open=true;document.querySelector('#btnSchedAdd').click()`);
await ev(`(()=>{const r=document.querySelector('.sched-row');r.querySelector('[data-f=start]').value='22:00';r.querySelector('[data-f=stop]').value='01:00';r.querySelector('[data-f=stop]').dispatchEvent(new Event('input',{bubbles:true}))})()`);
ok(/Mitternacht/.test(await ev(`document.querySelector('[data-overnight]').textContent`)), 'overnight hint shown');
await ev(`document.querySelector('#btnSchedSave').click()`); await wait(700);
ok((await ev(`document.querySelectorAll('.sched-row').length`)) === 1, 'schedule row persisted');
await ev(`(()=>{const r=document.querySelector('.sched-row');r.querySelector('[data-f=stop]').value='22:00'})()`);
expectFail.push(/schedule/);
await ev(`document.querySelector('#btnSchedSave').click()`); await wait(500);
ok(/verschiedene/.test(await ev(`document.querySelector('#schedState').textContent`)), 'equal start/stop refused');
expectFail.pop();
await ev(`document.querySelector('#schedRows').closest('details').open=true`); await wait(200); await shot('server-open-light');
await scan();
// console: scroll + command without running server
expectFail.push(/command/);
await ev(`(()=>{document.querySelector('#cmdInput').value='!restart';document.querySelector('#cmdForm').requestSubmit()})()`); await wait(500);
expectFail.pop();
ok(/läuft nicht/.test(await ev(`document.querySelector('#console').textContent`)), 'command without server: message in console');

// ---- typed input survives reloads; a restore or a save refills ----
const type = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
const valueOf = sel => ev(`document.querySelector(${JSON.stringify(sel)}).value`);
const EVENT = '#cfgForm [name="event.name"]';
await ev(`document.querySelector('#btnMxBackup').click()`); await wait(800);
await type(EVENT, 'Nach dem Backup'); await ev(`document.querySelector('#cfgForm').requestSubmit()`); await wait(800);
await type(EVENT, 'nur getippt'); await type('#rawCfg', 'roh getippt');
await go('#live', 500); await go('#server', 1200);
ok((await valueOf(EVENT)) === 'nur getippt' && (await valueOf('#rawCfg')) === 'roh getippt', 'reload keeps typed input');
await ev(`window.confirm=()=>true;document.querySelector('#mxBackups [data-restore]').click()`); await wait(1500);
ok((await valueOf(EVENT)) === 'Abend Rennen' && /Abend Rennen/.test(await valueOf('#rawCfg')), 'restore refills form and raw text: ' + await valueOf(EVENT));

// typed raw text is dropped once the file behind it changed, else saving it would undo that change
await type('#rawCfg', 'alt getippt');
await ev(`fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({values:{'event.name':'Von anderswo'}})})`); await wait(500);
await go('#live', 500); await go('#server', 1200);
ok(/Von anderswo/.test(await valueOf('#rawCfg')), 'raw text follows a change of the file: ' + (await valueOf('#rawCfg')).slice(0, 40));

// a running upload keeps its bar and message after a visit to another game
await go('#g/minecraft/content', 1000);
await ev(`(()=>{window.__send=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.send=function(){};const t=new DataTransfer();t.items.add(new File(['x'],'a.jar'));document.querySelector('#gFile').files=t.files;document.querySelector('#btnGUpload').click()})()`); await wait(300);
await go('#g/assetto/content', 800);
ok(await ev(`document.querySelector('#gProgress').hidden && !document.querySelector('#gUploadState').textContent`), 'upload bar stays with its game');
await go('#g/minecraft/content', 800);
ok(await ev(`!document.querySelector('#gProgress').hidden && /hochgeladen/.test(document.querySelector('#gUploadState').textContent)`), 'upload bar is back after switching games');
await ev(`XMLHttpRequest.prototype.send=window.__send`);

// a half typed ZeroTier ID survives a redraw of the block; a list that fails to load does not stay on "Wird geladen"
await go('#setup', 1000);
await ev(`document.querySelector('[data-ztopen]').click()`); await wait(800);
await type('#ztNetwork', 'abc123');
await ev(`window.__f=window.fetch;window.fetch=async(u,o)=>{const r=await window.__f(u,o);if(!String(u).endsWith('/api/playit'))return r;const d=await r.json();d.linked=!d.linked;return new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}})};document.querySelector('[data-ztopen]').click()`); await wait(800);
ok((await valueOf('#ztNetwork')) === 'abc123', 'half typed ZeroTier ID survives a redraw: ' + await valueOf('#ztNetwork'));
await ev(`window.fetch=(u,o)=>String(u).endsWith('/api/installed')?Promise.resolve(new Response('{"error":"Erst die Spieldateien hochladen"}',{status:400,headers:{'Content-Type':'application/json'}})):window.__f(u,o);document.querySelector('#trackList').innerHTML='';document.querySelector('#bikeList').innerHTML=''`);
await go('#installed', 1000);
ok(await ev(`!/Wird geladen/.test(document.querySelector('#trackList').textContent)`), 'a failed list does not stay on "Wird geladen"');
await ev(`window.fetch=window.__f`);

// a BeamMP search left for an MX page does not claim to be still running
await ev(`window.fetch=(u,o)=>String(u).includes('/search')?new Promise(r=>setTimeout(r,1500)).then(()=>new Response('{"hits":[],"next":0,"total":0}',{headers:{'Content-Type':'application/json'}})):window.__f(u,o)`);
await go('#g/beammp/content', 2500);
await type('#gQ', 'kart'); await wait(600);
await go('#live', 2000); await go('#g/beammp/content', 1000);
ok(await ev(`!/gelesen|läuft/.test(document.querySelector('#gSearchState').textContent)`), 'left BeamMP search: ' + await ev(`document.querySelector('#gSearchState').textContent`));
await ev(`window.fetch=window.__f`);
await size(1264);
await go('#server', 1500);
ok(await ev(`(()=>{const g=document.querySelector('#gear').getBoundingClientRect();return [...document.querySelectorAll('#view-server select, #view-server input')].every(e=>{const r=e.getBoundingClientRect();return !r.width||r.right<=g.left})})()`), 'gear stays clear of fields');

// overjump crash is on in the game when the key is missing: "Aus" has to be written even if nothing was saved before
await go('#server', 1500);
await ev(`document.querySelector('[name="hardcore.overjump_crash"]').value='0';document.querySelector('#cfgForm [type="submit"]').click()`); await wait(1500);
ok(await ev(`fetch('/api/config').then(r=>r.json()).then(j=>/overjump_crash = 0/.test(j.raw))`), 'overjump crash off is saved');
await ev(`for (const [n, v] of [['race.quick_race', '1'], ['reset.type', '1']]) { const el = document.querySelector('[name="' + n + '"]'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }`);
ok(await ev(`!document.querySelector('#resetTime').hidden`), 'fixed reset time is shown for type 1');
await ev(`document.querySelector('#cfgForm [type="submit"]').click()`); await wait(1500);
ok(await ev(`fetch('/api/config').then(r=>r.json()).then(j=>/quick_race = 1/.test(j.raw))`), 'quick race is saved');

// the track and wind fields are saved too
await go('#server', 1500);
await type('[name="deformation.scale"]', '0.5'); await ev(`const w=document.querySelector('[name="weather.wind_direction"]');w.value='2';w.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#cfgForm [type="submit"]').click()`); await wait(1500);
ok(await ev(`fetch('/api/config').then(r=>r.json()).then(j=>{const t=JSON.stringify(j);return t.includes('wind_direction')&&t.includes('0.5')})`), 'track and wind fields are saved');

// ---- one-click setup sends the password only if there is one, or the user emptied the field ----
await go('#setup', 1200);
await ev(`window.__orig=window.fetch;window.__auto=[];window.fetch=(u,o)=>{if(String(u).includes('/api/setup/auto')){window.__auto.push(JSON.parse(o.body));return Promise.resolve(new Response('{}',{status:200,headers:{'Content-Type':'application/json'}}))}return window.__orig(u,o)}`);
const auto = async () => { await ev(`document.querySelector('#btnAuto').disabled=false;document.querySelector('#autoForm').requestSubmit()`); await wait(300); return ev('window.__auto.at(-1)'); };
const PWF = '#autoForm [name=password]';
ok(!('password' in await auto()), 'untouched empty password: key left out');
await type(PWF, 'abc'); ok((await auto()).password === 'abc', 'typed password sent');
await type(PWF, ''); ok((await auto()).password === '', 'emptied password sent as empty');
await ev(`window.fetch=window.__orig;document.querySelector('#btnAuto').disabled=false;document.querySelector('#autoDone').hidden=true`);

// ---- Mods finden ----
await go('#mods', 1500); await scan(); await shot('mods-light');
ok((await ev(`document.querySelectorAll('#grid .card').length`)) === 24, 'first 24 cards');
ok(/130 Strecken/.test(await ev(`document.querySelector('#browseState').textContent`)), '130 tracks counted');
ok((await ev(`document.querySelector('#grid .card b').innerHTML`)).includes('&lt;b&gt;'), 'title with markup escaped');
await ev(`(()=>{const s=document.querySelector('#search');s.value='ünï';s.dispatchEvent(new Event('input',{bubbles:true}))})()`); await wait(500);
ok((await ev(`document.querySelectorAll('#grid .card').length`)) === 1, 'search with umlaut finds the one card');
await ev(`(()=>{const s=document.querySelector('#search');s.value='zzzz';s.dispatchEvent(new Event('input',{bubbles:true}))})()`); await wait(400);
ok(/^0 /.test(await ev(`document.querySelector('#browseState').textContent`)), 'no hits: count 0');
await ev(`(()=>{const s=document.querySelector('#search');s.value='';s.dispatchEvent(new Event('input',{bubbles:true}))})()`); await wait(400);
await ev(`document.querySelector('#typeChips [data-type=supercross]').click()`); await wait(300);
ok((await ev(`document.querySelectorAll('#grid .card').length`)) === 24 && /65 Strecken/.test(await ev(`document.querySelector('#browseState').textContent`)), 'supercross filter: 65');
await ev(`document.querySelector('#kindChips [data-kind=bike]').click()`); await wait(900); await scan();
ok(/60 Bikes/.test(await ev(`document.querySelector('#browseState').textContent`)), 'bikes list 60');
// detail dialog with a faked details/install API (nothing leaves the machine)
await ev(`window.__orig=window.fetch;window.__calls=[];window.fetch=(u,o)=>{if(String(u).includes('/api/mxb-details'))return Promise.resolve(new Response(JSON.stringify({links:[{label:'MEGA: Server Version',url:'https://mega.nz/file/q',server:true,host:'mega'},{label:'Shop',url:'https://example.com/x',server:false,host:'other'}],shop:false}),{status:200,headers:{'Content-Type':'application/json'}}));if(String(u).includes('/api/mxb-install')){window.__calls.push(o.body);return Promise.resolve(new Response('{"id":"x"}',{status:200,headers:{'Content-Type':'application/json'}}))}return window.__orig(u,o)}`);
await ev(`document.querySelector('#grid .card').click()`); await wait(600); await scan(); await shot('mods-detail-light');
ok((await ev(`document.querySelectorAll('#dLinks .dl').length`)) === 2, 'detail shows both links');
await ev(`document.querySelector('#dLinks [data-url]').click()`); await wait(400);
ok(/mega\.nz\/file\/q/.test(await ev(`window.__calls[0]||''`)), 'install click posts the chosen link');
await ev(`document.querySelector('#detail').close();window.fetch=window.__orig`);

// ---- ZeroTier: the steps open without switching; the command appears once an ID is saved ----
await go('#setup', 1200);
await ev(`document.querySelector('[data-reach=mxbikes] [data-ztopen]').click()`); await wait(600);
ok((await ev(`!!document.querySelector('#ztNetwork') && document.querySelector('[data-mode=zerotier]').disabled`)), 'ZeroTier steps open, switching locked while the server is not in the network');
await ev(`(()=>{document.querySelector('#ztNetwork').value='8056c2e21c000001';document.querySelector('[data-ztsave]').click()})()`); await wait(800);
ok((await ev(`document.querySelector('.addr-list .cmd')?.textContent`))?.includes('zerotier-cli join 8056c2e21c000001; sudo ufw allow 9993/udp'), 'join command with the network ID and the firewall rule');
await ev(`document.querySelector('[data-reach=mxbikes]').scrollIntoView()`); await scan(); await shot('zerotier');

// ---- Auf dem Server ----
await go('#installed', 1500); await scan(); await shot('installed-light');
// bikes: only to update and delete; which ones are allowed is the class dropdown
ok((await ev(`document.querySelectorAll('#category input').length`)) >= 8, 'every game class has a box');
await ev(`document.querySelectorAll('#category input:checked').forEach(c => c.click())`);
for (const n of ['MX1 OEM', 'MX2 OEM']) await ev(`document.querySelector('#category input[value="${n}"]').click()`);
await wait(800);
ok((await ev(`fetch('/api/installed').then(r => r.json()).then(d => d.category)`)) === 'MX1 OEM/MX2 OEM', 'two classes saved with a slash');
ok((await ev(`document.querySelectorAll('#bikeList input').length`)) === 0, 'no bike checkboxes');
ok((await ev(`document.body.innerText.includes('Aus dem Spiel')`)), 'stock tracks section');
ok((await ev(`document.querySelectorAll('#trackList input[data-track="Stock Folder Track"], #trackList input[data-track="Glen Helen"]').length`)) === 2, 'stock folder + category stock track listed');
ok((await ev(`document.querySelectorAll('#trackList li.missing').length`)) === 0, 'no missing tracks (Hawkstone Park is stock)');
ok((await ev(`document.querySelector('#trackList .plate')?.textContent`)) === '1', 'rotation position 1 first');
// 10 limit
for (let k = 0; k < 12; k++) await ev(`(()=>{const c=document.querySelector('#trackList input[data-track]:not(:checked)');if(c&&document.querySelectorAll('#trackList input:checked').length<10){c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))}})()`);
const n = await ev(`document.querySelectorAll('#trackList input:checked').length`);
ok(n === 10, '10 tracks checked: ' + n);
await wait(800); // the saves of those ticks are done, else their "Gespeichert" lands on the refusal
await ev(`(()=>{const c=document.querySelector('#trackList input[data-track]:not(:checked)');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))})()`);
ok(/10/.test(await ev(`document.querySelector('#rotState').textContent`)), '11th refused with message');
await wait(600); // saved by itself
const r10 = fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1');
ok((r10.match(/^track\d*\s*=/gim) || []).length === 10, 'ten track keys in ini');
ok(/track = Hawkstone Park/.test(r10) && /track_layout = Short/.test(r10) && /track2_layout = Long/.test(r10), 'layouts followed their tracks');
// "Jetzt fahren": the track moves to the start, the page is locked meanwhile and free again after
await go('#installed', 800);
await ev(`window.confirm=()=>true`);
const next = await ev(`document.querySelectorAll('#trackList [data-now]')[1].dataset.now`);
const locked = await ev(`(()=>{document.querySelectorAll('#trackList [data-now]')[1].click();return [...document.querySelectorAll('#trackList input[data-track], #trackList [data-now]')].every(e=>e.disabled)})()`);
ok(locked, 'all track controls locked while switching');
await wait(1500);
ok(fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1').includes('\ntrack = ' + next), 'Jetzt fahren writes the track first: ' + next);
ok((await ev(`[...document.querySelectorAll('#trackList input[data-track]')].some(e=>!e.disabled)`)), 'controls free again');
// delete pack that the rotation uses
await ev(`window.confirm=()=>true`);
await go('#installed', 800);
const key = (await api('GET', '/api/installed')).j.trackPacks[0].key;
const del = await api('DELETE', '/api/packs/track?key=' + encodeURIComponent(key)); ok(del.s === 200, 'pack delete answered ' + del.s);
const cfgNow = (await api('GET', '/api/config')).j.raw;
ok(!/Pack Track/.test(cfgNow) && !fs.existsSync(path.join(game, 'mods', 'tracks', 'motocross', 'Pack Track 1.pkz')), 'deleted pack: files gone and rotation no longer names its tracks');
// upload: unknown extension
await shot('installed-after-light');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
for (const hsh of ['#setup', '#live', '#server', '#mods', '#installed']) { await go(hsh, 900); await scan(); await shot('m390-' + hsh.slice(1) + '-light'); }
await ev(`localStorage.setItem('theme','dark');document.documentElement.dataset.theme='dark'`);
for (const hsh of ['#server', '#installed']) { await go(hsh, 900); await scan(); await shot('m390-' + hsh.slice(1) + '-dark'); }
await size(1280);
for (const hsh of ['#setup', '#live', '#server', '#mods', '#installed']) { await go(hsh, 900); await scan(); await shot(hsh.slice(1) + '-dark'); }

// ---- uploads and API edge cases (node side) ----
{
  const { execFileSync } = await import('child_process');
  const ck = await panel.login();
  const src = path.join(out, 'zsrc'); fs.rmSync(src, { recursive: true, force: true });
  for (const f of ['Pack/Neue Strecke ü.pkz', 'Pack/Zweite.pkz', 'Pack/Zweite Server.pkz']) w(path.join(src, f));
  const zip = path.join(out, 'm.zip'); fs.rmSync(zip, { force: true });
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', src, '.']);
  const up = await panel.request('PUT', '/api/upload/mod?kind=track&category=enduro&name=' + encodeURIComponent('Mäx Mods.zip'), { cookie: ck, body: fs.readFileSync(zip) });
  ok(up.status === 200 && up.json().placed.length === 2, 'zip upload placed 2 tracks: ' + up.text);
  ok(fs.existsSync(path.join(game, 'mods', 'tracks', 'enduro', 'Neue Strecke ü.pkz')), 'unicode track name kept');
  const bad = await panel.request('PUT', '/api/upload/mod?kind=bike&name=x.exe', { cookie: ck, body: 'x' });
  ok(bad.status === 400 && /Dateiformat/.test(bad.text), 'unknown extension refused');
  const rot = await panel.json('POST', '/api/rotation', { tracks: Array(11).fill('a').map((x, i) => x + i) }, { cookie: ck });
  ok(rot.status === 400 && /10/.test(rot.text), '11 tracks refused by the server');
  const rot2 = await panel.json('POST', '/api/rotation', { tracks: ['Glen Helen', 'Neue Strecke ü', 'Missing Track'] }, { cookie: ck });
  ok(rot2.status === 200, 'rotation with stock, mod and missing track saved');
  const inst = (await panel.request('GET', '/api/installed', { cookie: ck })).json();
  ok(JSON.stringify(inst.rotation) === JSON.stringify(['Glen Helen', 'Neue Strecke ü', 'Missing Track']), 'rotation round trip: ' + JSON.stringify(inst.rotation));
  const del = await panel.request('DELETE', '/api/mods/track?category=enduro&file=' + encodeURIComponent('Neue Strecke ü.pkz'), { cookie: ck });
  ok(del.status === 200, 'delete mod with unicode name');
  const inst2 = (await panel.request('GET', '/api/installed', { cookie: ck })).json();
  ok(!inst2.rotation.includes('Neue Strecke ü'), 'deleted track dropped from rotation');
  const trav = await panel.request('DELETE', '/api/mods/bike?file=' + encodeURIComponent('../../mxbikes.exe'), { cookie: ck });
  ok(trav.status === 400 && fs.existsSync(path.join(game, 'mxbikes.exe')), 'path traversal refused');
  fs.rmSync(path.join(game, 'results'), { recursive: true, force: true });
  const res = await panel.request('GET', '/api/results', { cookie: ck });
  ok(res.status === 200 && res.json().length === 0, 'results folder missing: empty list');
  const empty = await panel.json('POST', '/api/bikes/allowed', { bikes: [], category: '' }, { cookie: ck });
  ok(empty.status === 200 && !/allowed_bikes = [^\r\n]/.test(fs.readFileSync(path.join(game, 'dedicated.ini'), 'latin1')), 'no bikes ticked: allowed_bikes empty');
}
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no problems');
ws.close(); edge.kill(); await panel.stop();
process.exit(problems.length ? 1 : 0);
