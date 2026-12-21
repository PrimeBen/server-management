const test = require('node:test');
const assert = require('node:assert');
const { redact } = require('../server/logs');

test('logs: passwords, keys and webhook URLs are blanked, normal lines stay', () => {
  const t = redact([
    '[Panel] Admin-Passwort war leer und wurde gesetzt: abc123XYZ',
    'secret_key = "deadbeef"',
    'password=geheim und weiter',
    'management-server-secret=1FuoSeKc',
    'token: tok_999',
    'webhook https://discord.com/api/webhooks/123/ABCdef-ghi gesendet',
    'Der Server läuft auf Port 25565 und Spieler Ben ist beigetreten',
  ].join('\n'));
  for (const s of ['abc123XYZ', 'deadbeef', 'geheim', '1FuoSeKc', 'tok_999', 'ABCdef']) assert.ok(!t.includes(s), s);
  assert.match(t, /Port 25565 und Spieler Ben ist beigetreten/);
});

test('logs: the download needs the login and is a text attachment', async t => {
  const { startPanel } = require('./panel-harness');
  const p = await startPanel();
  t.after(p.stop);
  assert.equal((await p.request('GET', '/api/logs')).status, 401);
  const r = await p.request('GET', '/api/logs', { cookie: await p.login() });
  assert.equal(r.status, 200);
  assert.match(r.headers['content-disposition'], /attachment; filename="panel-logs-.*\.txt"/);
  assert.match(r.headers['content-type'], /text\/plain/);
  assert.match(r.text, /^Server Management \d+\.\d+\.\d+/);
  assert.match(r.text, /===== Panel =====/);
});

test('logs: JSON keys, bearer tokens and -pass arguments are blanked', () => {
  const t = redact('{"token": "abc123"} Authorization: Bearer xyz789 start -pass hunter2 ok');
  for (const s of ['abc123', 'xyz789', 'hunter2']) assert.ok(!t.includes(s), s);
});
