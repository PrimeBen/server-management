// The rules themselves need a Linux kernel; here tc and ip are stand-ins: right values, and a failure leaves nothing behind.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');

const script = path.join(__dirname, '..', 'scripts', 'upload-shaper.sh').replace(/\\/g, '/');
const run = (args, fail = '') => {
  const d = require('./tmp')('mxbs-tc-');
  const log = path.join(d, 'log').replace(/\\/g, '/');
  fs.writeFileSync(log, '');
  // exported functions instead of files in PATH: works the same in Git Bash
  const pre = `ip() { echo "default via 192.168.1.1 dev eth0 proto dhcp"; }; tc() { echo "$*" >> "${log}"; case "$*" in ${fail || 'nothing'}) return 2;; esac; }; export -f ip tc; bash "${script}" ${args}`;
  const r = spawnSync('bash', ['-c', pre], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, calls: fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
};
const skip = spawnSync('bash', ['--version']).status !== 0 && 'bash missing';

test('upload shaper: 90 % of the line, UDP first, home network unlimited', { skip }, () => {
  const { code, calls } = run('start 40');
  assert.equal(code, 0);
  assert.ok(calls.includes('class add dev eth0 parent 1: classid 1:1 htb rate 36000kbit ceil 36000kbit'));
  assert.ok(calls.includes('class add dev eth0 parent 1:1 classid 1:10 htb rate 32400kbit ceil 36000kbit prio 0'));
  assert.ok(calls.some(c => c.includes('match ip protocol 17 0xff flowid 1:10')));
  assert.ok(calls.some(c => c.includes('match ip dst 192.168.0.0/16 flowid 1:30')));
});
test('upload shaper: an error removes everything again, stop too, nonsense changes nothing', { skip }, () => {
  const bad = run('start 40', '*"parent 1:20 fq_codel"*');
  assert.notEqual(bad.code, 0);
  assert.equal(bad.calls.at(-1), 'qdisc del dev eth0 root');
  assert.match(bad.out, /läuft normal weiter/);
  assert.deepEqual(run('stop').calls, ['qdisc del dev eth0 root']);
  for (const v of ['0', 'abc', '40;id', '']) { const r = run(`start '${v}'`); assert.equal(r.code, 1); assert.deepEqual(r.calls, []); }
});
