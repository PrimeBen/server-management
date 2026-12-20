// Login tokens in memory with a sliding expiry. Past `max` the least recently used token is dropped.
module.exports = function createSessions({ ttl = 30 * 864e5, max = 200, now = Date.now } = {}) {
  const seen = new Map(); // token -> last use; Map order = least recently used first
  const fresh = t => now() - seen.get(t) <= ttl;
  return {
    add(token) {
      for (const t of seen.keys()) { if (fresh(t)) break; seen.delete(t); } // expired ones sit at the front
      seen.set(token, now());
      while (seen.size > max) seen.delete(seen.keys().next().value);
    },
    has(token) {
      if (!token || !seen.has(token)) return false;
      if (!fresh(token)) { seen.delete(token); return false; }
      seen.delete(token);
      seen.set(token, now());
      return true;
    },
    delete: token => seen.delete(token),
    keepOnly(token) { for (const t of seen.keys()) if (t !== token) seen.delete(t); },
    get size() { return seen.size; },
  };
};
