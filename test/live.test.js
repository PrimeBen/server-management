const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const { LiveTiming, RemoteAdmin } = require('../server/live');
const { due, validate } = require('../server/schedule');

const until = require('./until');
const pkt = (...lines) => Buffer.from(lines.map(l => l + '\n').join(''));

// A fake dedicated server speaking the documented UDP protocol.
function fakeServer(onMessage) {
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf, rinfo) => onMessage(buf.toString().split('\n'), (...l) => sock.send(pkt(...l), rinfo.port, rinfo.address)));
  return new Promise(r => sock.bind(0, '127.0.0.1', () => r(sock)));
}

test('live timing: handshake, ACK and rider data', async () => {
  const seen = [];
  let acked = false;
  const srv = await fakeServer((lines, reply) => {
    seen.push(lines[0]);
    if (lines[0] === 'CONNECT') reply(lines[1] === 'pw' ? 'OK' : 'WRONGPASSWORD');
    if (lines[0] === 'START') reply('MSG', '1',
      'EVENT', 'RACE', 'Freitag', 'Redwick', '1500', '', '',
      'ENTRY', '7', 'Ben', 'KTM 450', 'K450', 'MX1', 'abc', '', '',
      'ENTRY', '9', 'Freund', 'YZ 250', 'Y250', 'MX2', 'def', '', '',
      'LASTLAP', '7', '60000', '61234', '1', '20000', '40000', '15', '',
      'LAP', '7', '0', '60000', '61234', '20000', '40000', '15', '',
      'BESTLAP', '7', '60000', '61234', '1', '20000', '40000', '15', '',
      'LAP', '9', '0', '62000', '63000', '20000', '40000', '15', '',
      'LAP', '9', '1', '120000', '58000', '20000', '40000', '15', '');
    if (lines[0] === 'ACK' && lines[1] === '1') acked = true;
  });
  const live = new LiveTiming(srv.address().port, 'pw');
  const joined = [];
  live.on('join', r => joined.push(`${r.num} ${r.guid}`));
  const state = await new Promise(r => live.on('update', r));
  await until(() => acked && live.state.riders['9']?.laps === 2);
  live.close(); srv.close();
  assert.deepEqual(seen.slice(0, 2), ['CONNECT', 'START']);
  assert.ok(acked, 'MSG must be acknowledged');
  assert.equal(state.event.track, 'Redwick');
  assert.deepEqual(state.riders['7'], { num: '7', name: 'Ben', bike: 'KTM 450', laps: 1, last: 61234, best: 61234, lastLapAt: 60000, status: '', guid: 'abc' });
  live.apply('ENTRY', ['7', 'Ben', 'KTM 450', 'K450', 'MX1', 'abc']); // repeated: not a new join
  assert.deepEqual(joined, ['7 abc', '9 def']);
  // second rider: the invalid (cut) lap counts but doesn't become the best lap
  assert.equal(state.riders['9'].laps, 2);
  assert.equal(state.riders['9'].best, 63000);
});

test('remote admin: command is sent as CMD id MSG text and resolved on ACK', async () => {
  let got;
  const srv = await fakeServer((lines, reply) => {
    if (lines[0] === 'CONNECT') reply('OK');
    if (lines[0] === 'CMD') { got = lines.slice(0, 4); reply('ACK', lines[1]); }
  });
  const admin = new RemoteAdmin(srv.address().port, 'x');
  await until(() => admin.connected);
  await admin.say('!kick #7');
  admin.close(); srv.close();
  assert.deepEqual(got, ['CMD', '1', 'MSG', '!kick #7']);
});

test('remote admin: a command the server never ACKs is rejected and frees the queue', async () => {
  const cmds = [];
  const srv = await fakeServer((lines, reply) => {
    if (lines[0] === 'CONNECT') reply('OK');
    if (lines[0] === 'CMD') { cmds.push(lines[3]); if (lines[3] === 'second') reply('ACK', lines[1]); }
  });
  const admin = new RemoteAdmin(srv.address().port, 'x');
  await until(() => admin.connected);
  await assert.rejects(admin.say('first', 300));
  await admin.say('second', 3000);
  admin.close(); srv.close();
  assert.ok(cmds.includes('second'));
});

test('remote admin: close() with pending commands does not throw later (regression)', async () => {
  const srv = await fakeServer((lines, reply) => { if (lines[0] === 'CONNECT') reply('OK'); });
  const admin = new RemoteAdmin(srv.address().port, 'x');
  await until(() => admin.connected);
  const crashes = [];
  const onCrash = e => crashes.push(e.code || e.message);
  process.on('uncaughtException', onCrash);
  const first = admin.say('a', 300).catch(() => {});
  admin.say('b', 300).catch(() => {});
  admin.close();
  await first;
  await new Promise(r => setTimeout(r, 500));
  process.off('uncaughtException', onCrash);
  srv.close();
  assert.deepEqual(crashes, []);
});

test('schedule: due and validate', () => {
  const entries = validate([{ days: [5], start: '19:00', stop: '23:00' }]);
  const fri = h => new Date(2026, 11, 4, ...h.split(':').map(Number)); // 4 Dec 2026 is a Friday
  assert.equal(due(entries, fri('19:00')), 'start');
  assert.equal(due(entries, fri('23:00')), 'stop');
  assert.equal(due(entries, fri('20:00')), null);
  assert.equal(due(entries, new Date(2026, 11, 5, 19, 0)), null);
  assert.throws(() => validate([{ days: [], start: '19:00', stop: '' }]));
  assert.throws(() => validate([{ days: [1], start: '25:00', stop: '' }]));
});

test('schedule: overnight stop belongs to the next day', () => {
  const entries = validate([{ days: [5], start: '22:00', stop: '01:00' }]);
  assert.equal(due(entries, new Date(2026, 11, 4, 22, 0)), 'start'); // Friday
  assert.equal(due(entries, new Date(2026, 11, 5, 1, 0)), 'stop'); // Saturday night
  assert.equal(due(entries, new Date(2026, 11, 4, 1, 0)), null); // Friday 01:00 belongs to Thursday's entry
});

test('live timing: a resent MSG with the same id is acknowledged but not counted twice', async () => {
  let sent = 0;
  const msg = ['MSG', '5', 'LAP', '3', '0', '60000', '61000', '1', '2', '3', ''];
  const srv = await fakeServer((lines, reply) => {
    if (lines[0] === 'CONNECT') reply('OK');
    if (lines[0] === 'START') { reply(...msg); reply(...msg); }
    if (lines[0] === 'ACK') sent++;
  });
  const live = new LiveTiming(srv.address().port, '');
  await until(() => sent === 2);
  const laps = live.state.riders['3']?.laps;
  live.close(); srv.close();
  assert.equal(sent, 2, 'both copies must be ACKed');
  assert.equal(laps, 1);
});

test('live timing: packets from other hosts are ignored, a local answer from another port counts, rider "__proto__" pollutes nothing', async () => {
  const srv = await fakeServer((lines, reply) => {
    if (lines[0] === 'CONNECT') reply('OK');
    if (lines[0] === 'START') reply('DATA', 'ENTRY', '__proto__', 'x', 'polluted', '', '');
  });
  const live = new LiveTiming(srv.address().port, 'pw');
  await new Promise(r => live.on('update', r));
  // a sender that is not 127.0.0.1 (another loopback address stands in for a remote host)
  const other = dgram.createSocket('udp4');
  await new Promise(r => other.bind(0, '127.0.0.2', r));
  await new Promise(r => other.send(pkt('DATA', 'ENTRY', '5', 'Fake', 'Bike', ''), live.sock.address().port, '127.0.0.1', r));
  // Wine may answer from another local port than the one we send to (C5)
  const wine = dgram.createSocket('udp4');
  await new Promise(r => wine.send(pkt('DATA', 'ENTRY', '7', 'Wine', 'Bike', ''), live.sock.address().port, '127.0.0.1', r));
  await until(() => live.state.riders['7']);
  live.close(); srv.close(); other.close(); wine.close();
  assert.equal(({}).bike, undefined);
  assert.equal(live.state.riders['5'], undefined);
  assert.equal(live.state.riders['7']?.name, 'Wine');
});

test('schedule: overlapping entries; a stop does not end a time another entry still covers', () => {
  const fri = (h, m = 0) => new Date(2026, 11, 4, h, m); // Friday
  // 18-22 and 20-23: running until 23
  const a = validate([{ days: [5], start: '18:00', stop: '22:00' }, { days: [5], start: '20:00', stop: '23:00' }]);
  assert.equal(due(a, fri(22)), null);
  assert.equal(due(a, fri(23)), 'stop');
  // back to back, the ending one listed first: keeps running
  const b = validate([{ days: [5], start: '18:00', stop: '20:00' }, { days: [5], start: '20:00', stop: '23:00' }]);
  assert.equal(due(b, fri(20)), 'start');
  // overnight Thursday 22-02 next to Friday 01-04: the 02:00 stop is covered by Friday's entry
  const c = validate([{ days: [4], start: '22:00', stop: '02:00' }, { days: [5], start: '01:00', stop: '04:00' }]);
  assert.equal(due(c, fri(2)), null);
  assert.equal(due(c, fri(4)), 'stop');
  // a start and stop at the same minute in one entry would never stop
  assert.throws(() => validate([{ days: [5], start: '20:00', stop: '20:00' }]));
});
