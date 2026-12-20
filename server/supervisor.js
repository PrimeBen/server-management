// Per game: restart after a crash, and start when the panel starts (i.e. after a reboot of the machine,
// since the panel itself runs as a systemd service).
const path = require('path');
const store = require('./store');

const FILE = path.join(store.paths.data, 'autostart.json');
let cfg = store.readJson(FILE); // a damaged file is kept aside, not silently replaced (store.js)

const get = id => ({ restart: false, boot: false, ...cfg[id] });
// Only the switches sent as true/false change; the file is written before memory changes.
function set(id, patch = {}) {
  const entry = get(id);
  for (const k of ['restart', 'boot']) if (typeof patch[k] === 'boolean') entry[k] = patch[k];
  const next = { ...cfg, [id]: entry };
  store.writeJson(FILE, next);
  cfg = next;
  return entry;
}

const MAX_CRASHES = 3, WINDOW_MS = 10 * 60e3;

// servers: { id: { status(), start(), wasStopped(), events, push(line) } }
function watch(servers, { restartDelay = 10000, bootDelay = 5000 } = {}) {
  for (const [id, s] of Object.entries(servers)) {
    let crashes = [];
    s.events.on('status', st => {
      if (st.running || s.wasStopped() || !get(id).restart) return;
      crashes = crashes.filter(t => Date.now() - t < WINDOW_MS);
      if (crashes.length >= MAX_CRASHES) return s.push('[Panel] Der Server ist 3-mal in 10 Minuten abgestürzt. Kein automatischer Neustart mehr, bitte die Ausgabe prüfen.');
      crashes.push(Date.now());
      s.push(`[Panel] Der Server ist abgestürzt. Neustart in ${restartDelay / 1000} Sekunden …`);
      setTimeout(() => {
        // stopped by hand or restart switched off during the wait: leave it off
        if (s.status().running || s.wasStopped() || !get(id).restart) return;
        Promise.resolve().then(() => s.start()).catch(e => s.push(`[Panel] Neustart fehlgeschlagen: ${e.message}`));
      }, restartDelay);
    });
  }
  setTimeout(() => {
    for (const [id, s] of Object.entries(servers)) {
      if (!get(id).boot || s.status().running) continue;
      s.push('[Panel] Server wird automatisch gestartet.');
      Promise.resolve().then(() => s.start()).catch(e => s.push(`[Panel] Automatischer Start fehlgeschlagen: ${e.message}`));
    }
  }, bootDelay);
}

module.exports = { get, set, watch };
