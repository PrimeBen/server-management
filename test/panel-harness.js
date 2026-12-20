// Starts the whole panel as a child process on a random port with its own data folder (never the real one).
// MXB_INDEX points to another copy of the panel (e.g. an old checkout, to see a test fail before the fix).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const INDEX = process.env.MXB_INDEX || path.join(__dirname, '..', 'server', 'index.js');
const PASSWORD = 'geheim1234';

async function startPanel({ env: extra = {}, setup } = {}) {
  const port = 18000 + Math.floor(Math.random() * 2000);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-sec-'));
  const env = { ...process.env, MXB_DATA: data, PORT: String(port), PANEL_PASSWORD: PASSWORD, ...extra };
  execFileSync(process.execPath, [INDEX, '--set-password', PASSWORD], { env });
  if (setup) setup(data);
  const child = spawn(process.execPath, [INDEX], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stderr.on('data', d => { out += d; });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', d => { if (/läuft auf/.test(d)) resolve(); });
    child.on('exit', c => reject(new Error(`panel exited ${c}: ${out}`)));
  });
  child.removeAllListeners('exit');

  // raw request: headers exactly as given, body string or Buffer
  const request = (method, p, { headers = {}, body, cookie } = {}) => new Promise((resolve, reject) => {
    const h = { ...(cookie ? { Cookie: cookie } : {}), ...headers };
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h, agent: false }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }); });
    });
    r.on('error', reject);
    r.end(body);
  });
  const json = (method, p, body, opts = {}) => request(method, p, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const login = async () => {
    const r = await json('POST', '/api/login', { password: PASSWORD });
    if (r.status !== 200) throw new Error(`login: ${r.status} ${r.text}`);
    return r.headers['set-cookie'][0].split(';')[0];
  };
  const stop = () => new Promise(r => {
    if (child.exitCode !== null || child.signalCode) return r();
    child.on('exit', () => { fs.rmSync(data, { recursive: true, force: true }); r(); });
    child.kill('SIGKILL');
  });
  return { port, data, child, request, json, login, stop, output: () => out };
}

module.exports = { startPanel, PASSWORD };
