// Login tokens with a sliding expiry. Past `max` the least recently used token is dropped.
// With `file`, they are kept on disk (only SHA-256 hashes, never the tokens), so a panel restart
// (update, reboot) does not log everyone out.
const fs = require('fs');
const crypto = require('crypto');

module.exports = function createSessions({ ttl = 30 * 864e5, max = 200, now = Date.now, file = null } = {}) {
  const seen = new Map(); // hash -> last use; Map order = least recently used first
  const key = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  const fresh = k => now() - seen.get(k) <= ttl;
  if (file) {
    try { for (const [k, t] of JSON.parse(fs.readFileSync(file, 'utf8'))) if (/^[0-9a-f]{64}$/.test(k) && Number.isFinite(t)) seen.set(k, t); } catch {}
  }
  let dirty = false;
  function save() {
    dirty = false;
    if (!file) return;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify([...seen]), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    } catch (e) { console.error(`Sitzungen speichern: ${e.message}`); }
  }
  // last-use updates are written at most once a minute; logins and logouts at once
  if (file) setInterval(() => { if (dirty) save(); }, 60e3).unref();
  return {
    add(token) {
      for (const k of seen.keys()) { if (fresh(k)) break; seen.delete(k); } // expired ones sit at the front
      seen.set(key(token), now());
      while (seen.size > max) seen.delete(seen.keys().next().value);
      save();
    },
    has(token) {
      if (!token) return false;
      const k = key(token);
      if (!seen.has(k)) return false;
      if (!fresh(k)) { seen.delete(k); dirty = true; return false; }
      seen.delete(k);
      seen.set(k, now());
      dirty = true;
      return true;
    },
    // still valid, without counting as a use (open live connections are checked with this)
    alive: token => !!token && seen.has(key(token)) && fresh(key(token)),
    delete(token) { if (seen.delete(key(token))) save(); },
    keepOnly(token) { const k = key(token); for (const x of seen.keys()) if (x !== k) seen.delete(x); save(); },
    get size() { return seen.size; },
  };
};
