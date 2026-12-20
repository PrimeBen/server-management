// Failed logins per IP, not per account: with one shared password a global lockout would let anyone lock you out.
// IPv6 counts per /64 (one connection gets a whole /64, so single addresses would be free to change),
// and on top a cap for all failures together per hour stops guessing from many addresses.
// An attempt is counted before the (async) password check, so parallel requests can't all read the same
// old count and get past the limit.
const net = require('net');

// "::ffff:1.2.3.4" is IPv4; other IPv6 addresses become their first 64 bits
function group(ip = '') {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4 || !net.isIPv6(ip)) return v4 ? v4[1] : ip;
  const [head, tail = ''] = ip.split('%')[0].split('::');
  const a = head ? head.split(':') : [], b = ip.includes('::') && tail ? tail.split(':') : [];
  const full = [...a, ...Array(8 - a.length - b.length).fill('0'), ...b];
  return full.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(':') + '::/64';
}

module.exports = function createLockout({ max = 5, lockMs = 15 * 60e3, maxPerHour = 50, now = Date.now } = {}) {
  const fails = new Map(); // ip group -> { count, until, at }
  let all = []; // times of all counted attempts in the last hour
  return {
    // { lockedMs } while locked; otherwise counts the attempt and returns { left }: tries left if it fails
    attempt(ip) {
      const t = now();
      const key = group(ip);
      for (const [k, v] of fails) if (Math.max(v.until, v.at + lockMs) < t) fails.delete(k); // old entries would pile up forever
      all = all.filter(x => t - x < 3600e3);
      let f = fails.get(key);
      if (f?.until > t) return { lockedMs: f.until - t };
      if (all.length >= maxPerHour) return { lockedMs: all[0] + 3600e3 - t };
      if (!f || f.until) fails.set(key, f = { count: 0, until: 0, at: t }); // after a lockout the count starts over
      f.count++;
      f.at = t;
      all.push(t);
      if (f.count >= max) f.until = t + lockMs;
      return { left: max - f.count };
    },
    success(ip) {
      fails.delete(group(ip));
      all.pop(); // the attempt just counted was not a failure
    },
  };
};
module.exports.group = group;
