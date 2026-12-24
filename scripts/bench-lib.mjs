// Shared by bench.mjs and bench-browser.mjs: seeded fake data in a temp MXB_DATA, panel on a random port
// (18000-19999, never 8095), IPC to bench-hook.cjs. Only the child it started is ever killed.
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const wait = ms => new Promise(r => setTimeout(r, ms));
export const get = (port, p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ port, path: p, headers: { 'Accept-Encoding': 'gzip', ...headers } }, res => {
    const chunks = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => { const body = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: res.headers, bytes: body.length, body }); });
  }).on('error', reject);
});

function seedData(data, port, N) {
  let seed = 42; // fixed pseudo-random numbers: runs are comparable
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const game = path.join(data, 'game');
  const mods = path.join(game, 'mods');
  const sources = {};
  fs.mkdirSync(game, { recursive: true });
  fs.writeFileSync(path.join(game, 'mxbikes.exe'), '');
  fs.writeFileSync(path.join(game, 'dedicated.ini'), '[event]\ncategory=MX1\nallowed_bikes=\nrotation=\n\n[connection]\nname=Bench\npassword=\nport=54210\n');
  const cats = ['motocross', 'supercross', 'enduro', 'supermoto'];
  for (let i = 0; i < N; i++) {
    const cat = cats[i % 4], t = `track_${i}`, b = `bike_${i}`;
    fs.mkdirSync(path.join(mods, 'tracks', cat), { recursive: true });
    fs.mkdirSync(path.join(mods, 'bikes'), { recursive: true });
    fs.writeFileSync(path.join(mods, 'tracks', cat, t + '.pkz'), '');
    fs.writeFileSync(path.join(mods, 'bikes', b + '.pkz'), '');
    sources[t + '.pkz'] = { title: `Track ${i}`, link: `https://mxb-mods.com/t${i % 150}/`, url: `https://x/${i}`, image: `https://x/i${i}.jpg`, installedAt: '2026-01-01T00:00:00.000Z' };
    sources[b + '.pkz'] = { title: `Bike ${i}`, link: `https://mxb-mods.com/b${i % 150}/`, url: `https://x/b${i}`, image: `https://x/bi${i}.jpg`, installedAt: '2026-01-01T00:00:00.000Z' };
  }
  for (let i = 0; i < 60; i++) fs.mkdirSync(path.join(game, 'tracks', cats[i % 4], `stock_${i}`), { recursive: true });
  fs.writeFileSync(path.join(data, 'sources.json'), JSON.stringify(sources, null, 2));
  fs.mkdirSync(path.join(data, 'cache'), { recursive: true });
  for (const kind of ['track', 'bike']) {
    const items = Array.from({ length: 1500 }, (_, i) => ({ id: i, title: `Mod ${i} ${'x'.repeat(10 + (i % 20))}`, link: `https://mxb-mods.com/${kind[0]}${i}/`, date: '2026-01-01T00:00:00', modified: '2026-02-01T00:00:00', types: ['motocross'], image: `https://mxb-mods.com/wp-content/uploads/2026/01/img-${i}-768x432.jpg` }));
    fs.writeFileSync(path.join(data, 'cache', `${kind}s.json`), JSON.stringify(items));
  }
  const now = Date.now(), pts = []; // 7 days of minute samples
  for (let i = 7 * 24 * 60; i >= 1; i--) pts.push([now - i * 60e3, Math.round(rnd() * 1000) / 10, 2000 + Math.round(rnd() * 500), 1, 3, null, null]);
  fs.writeFileSync(path.join(data, 'history.json'), JSON.stringify({ v: 1, points: pts }));
  const mc = path.join(data, 'games', 'minecraft', 'server');
  fs.mkdirSync(path.join(mc, 'mods'), { recursive: true });
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(mc, 'mods', `mod${i}.jar`), 'x');
  fs.writeFileSync(path.join(data, 'panel.json'), JSON.stringify({ panelPort: port, gameDir: game, configFile: 'dedicated.ini', gamePort: 54210, passwordHash: '' }));
}

export async function startPanel({ mods = Number(process.env.BENCH_MODS || 200) } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-bench-'));
  const port = 18000 + Math.floor(Math.random() * 1999);
  seedData(data, port, mods);
  const env = { ...process.env, MXB_DATA: data, PORT: String(port) };
  delete env.PANEL_PASSWORD;
  execFileSync(process.execPath, [path.join(root, 'server', 'index.js'), '--set-password', 'testtest'], { env, stdio: 'ignore' });
  const waiting = new Map();
  let nid = 0;
  const t0 = performance.now();
  const child = spawn(process.execPath, ['-r', path.join(root, 'scripts', 'bench-hook.cjs'), path.join(root, 'server', 'index.js')], { env, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  child.on('message', m => waiting.get(m.id)?.(m));
  const ask = (cmd, extra) => new Promise(r => { const id = ++nid; waiting.set(id, r); child.send({ cmd, id, ...extra }); });
  await new Promise(r => child.stdout.on('data', d => /läuft auf/.test(d) && r()));
  const coldStartMs = Math.round(performance.now() - t0);
  const cookie = await new Promise(r => {
    const req = http.request({ port, path: '/api/login', method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => { res.resume(); r(res.headers['set-cookie'][0].split(';')[0]); });
    req.end('{"password":"testtest"}');
  });
  return { port, data, child, ask, cookie, auth: { Cookie: cookie }, coldStartMs, stop() { child.kill(); if (!process.env.BENCH_KEEP) fs.rmSync(data, { recursive: true, force: true }); } };
}
