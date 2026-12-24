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

test('logs: „Problem melden“ needs the login and says when the bot is missing', async t => {
  const { startPanel } = require('./panel-harness');
  const p = await startPanel();
  t.after(p.stop);
  assert.equal((await p.json('POST', '/api/logs/report', { game: '' })).status, 401);
  const r = await p.json('POST', '/api/logs/report', { game: 'minecraft' }, { cookie: await p.login() });
  assert.equal(r.status, 400);
  assert.match(r.text, /nicht verbunden/);
});

test('logs: the report goes as a file into the backup channel', async () => {
  const { createReports } = require('../server/discord-bot');
  const sent = [];
  const reports = createReports({ svc: { live: () => ({ send: async (ch, m) => sent.push([ch, m]) }) }, getConfig: () => ({ backupChannel: '', resultsChannel: '1' }) });
  await reports.problem('Minecraft', 'zeile');
  assert.equal(sent[0][0], '1'); // no backup channel: like the backup reports, the results channel
  assert.equal(String(sent[0][1].files[0].attachment), 'zeile');
  assert.match(sent[0][1].files[0].name, /^panel-logs-.*\.txt$/);
});

test('logs: JSON keys, bearer tokens and -pass arguments are blanked', () => {
  const t = redact('{"token": "abc123"} Authorization: Bearer xyz789 start -pass hunter2 ok');
  for (const s of ['abc123', 'xyz789', 'hunter2']) assert.ok(!t.includes(s), s);
});
