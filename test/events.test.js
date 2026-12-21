// The panel as a whole (own port, own data folder): live connections end with their session.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const INDEX = path.join(__dirname, '..', 'server', 'index.js');
const freePort = require('./free-port');

test('events: logging out the others ends their live connection; init carries every game; sessions survive a restart', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-ev-'));
  const PORT = await freePort();
  const env = { ...process.env, MXB_DATA: DATA, PORT: String(PORT) };
  execFileSync(process.execPath, [INDEX, '--set-password', 'geheim123'], { env });
  let panel;
  const startPanel = () => new Promise((resolve, reject) => {
    panel = spawn(process.execPath, [INDEX], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    panel.stdout.on('data', d => { if (/läuft auf/.test(d)) resolve(); });
    panel.on('exit', c => reject(new Error(`panel exited ${c}`)));
  });
  const stopPanel = () => new Promise(r => {
    if (panel.exitCode !== null || panel.signalCode) return r();
    panel.removeAllListeners('exit'); panel.on('exit', r); panel.kill('SIGKILL');
  });
  const req = (method, p, { cookie, body } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } }, res => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => resolve({ res, data }));
    });
    r.on('error', reject);
    r.end(body ? JSON.stringify(body) : undefined);
  });
  const login = async () => (await req('POST', '/api/login', { body: { password: 'geheim123' } })).res.headers['set-cookie'][0].split(';')[0];
  await startPanel();
  try {
    const mine = await login(), other = await login();
    const stream = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: { Cookie: other } }, resolve).on('error', reject);
    });
    assert.equal(stream.headers['x-accel-buffering'], 'no');
    let text = '';
    const ended = new Promise(r => { stream.on('data', d => { text += d; }); stream.on('end', r); });
    await new Promise(r => setTimeout(r, 100));
    const init = JSON.parse(text.match(/event: init\ndata: (.*)\n/)[1]);
    assert.deepEqual(Object.keys(init.games).sort(), ['assetto', 'minecraft', 'mxbikes']);
    await req('POST', '/api/settings/logout-others', { cookie: mine });
    await Promise.race([ended, new Promise((_, rej) => setTimeout(() => rej(new Error('stream still open')), 2000))]);

    await stopPanel();
    await startPanel(); // update or reboot
    assert.equal(JSON.parse((await req('GET', '/api/me', { cookie: mine })).data).authed, true);
    assert.equal(JSON.parse((await req('GET', '/api/me', { cookie: other })).data).authed, false);

    // password reset from the shell (forgotten or leaked password): old sessions are void
    await stopPanel();
    execFileSync(process.execPath, [INDEX, '--set-password', 'anderes456'], { env });
    await startPanel();
    assert.equal(JSON.parse((await req('GET', '/api/me', { cookie: mine })).data).authed, false);
  } finally { await stopPanel(); }
});

test('events: lines of a busy console are batched, but arrive in order and exactly once (also for a client joining midway)', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-ev-'));
  const port = await freePort();
  const env = { ...process.env, MXB_DATA: DATA, PORT: String(port) };
  execFileSync(process.execPath, [INDEX, '--set-password', 'geheim123'], { env });
  const panel = spawn(process.execPath, ['-r', path.join(__dirname, '..', 'scripts', 'bench-hook.cjs'), INDEX], { env, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  await new Promise(r => panel.stdout.on('data', d => /läuft auf/.test(d) && r()));
  const ask = (cmd, extra) => new Promise(r => { panel.once('message', r); panel.send({ cmd, id: 1, ...extra }); });
  const streams = [];
  try {
    const cookie = await new Promise(r => {
      const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/login', headers: { 'Content-Type': 'application/json' } }, res => { res.resume(); r(res.headers['set-cookie'][0].split(';')[0]); });
      q.end(JSON.stringify({ password: 'geheim123' }));
    });
    const open = () => { const c = { text: '' }; streams.push(http.get({ host: '127.0.0.1', port, path: '/api/events', headers: { Cookie: cookie } }, res => res.on('data', d => { c.text += d; })).on('error', () => {})); return c; };
    const nums = text => {
      const out = [];
      for (const m of text.matchAll(/event: (init|log)\ndata: (.*)\n/g)) {
        const d = JSON.parse(m[2]);
        for (const l of m[1] === 'init' ? d.log : [d]) { const n = /^\[bench\] (\d+) /.exec(l)?.[1]; if (n) out.push(Number(n)); }
      }
      return out;
    };
    const a = open();
    await new Promise(r => setTimeout(r, 100));
    await ask('pump', { rate: 3000 });
    await new Promise(r => setTimeout(r, 300));
    const b = open(); // joins while lines are flowing
    await new Promise(r => setTimeout(r, 300));
    await ask('pump', { rate: 0 });
    await new Promise(r => setTimeout(r, 200));
    const ra = nums(a.text), rb = nums(b.text);
    assert.ok(ra.length > 300, `got ${ra.length} lines`);
    assert.deepEqual(ra, ra.map((_, i) => i + 1), 'client A: every line once, in order');
    assert.equal(rb.at(-1), ra.at(-1), 'client B ends with the same line');
    assert.deepEqual(rb, rb.map((_, i) => rb[0] + i), 'client B: no gap and no duplicate between init and the following events');
    assert.ok(a.text.split('event: log').length - 1 === ra.length);
    for (const q of streams) q.destroy();
  } finally { panel.kill('SIGKILL'); }
});
