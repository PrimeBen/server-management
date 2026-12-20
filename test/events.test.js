// The panel as a whole (own port, own data folder): live connections end with their session.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const INDEX = path.join(__dirname, '..', 'server', 'index.js');
const PORT = 18000 + Math.floor(Math.random() * 2000);

test('events: logging out the others ends their live connection; init carries every game; sessions survive a restart', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-ev-'));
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
