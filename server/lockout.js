// Failed logins per IP, not per account: with one shared password a global lockout would let anyone lock you out.
// An attempt is counted before the (async) password check, so parallel requests can't all read the same
// old count and get past the limit.
module.exports = function createLockout({ max = 5, lockMs = 15 * 60e3, now = Date.now } = {}) {
  const fails = new Map(); // ip -> { count, until, at }
  return {
    // { lockedMs } while locked; otherwise counts the attempt and returns { left }: tries left if it fails
    attempt(ip) {
      const t = now();
      for (const [k, v] of fails) if (Math.max(v.until, v.at + lockMs) < t) fails.delete(k); // old entries would pile up forever
      let f = fails.get(ip);
      if (f?.until > t) return { lockedMs: f.until - t };
      if (!f || f.until) fails.set(ip, f = { count: 0, until: 0, at: t }); // after a lockout the count starts over
      f.count++;
      f.at = t;
      if (f.count >= max) f.until = t + lockMs;
      return { left: max - f.count };
    },
    success: ip => fails.delete(ip),
  };
};
