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
// scheduled(id): the game has schedule rows; then the schedule decides at panel start (schedule.js), not "boot".
// ready(): resolves when old processes stopped at panel start are gone (their port is free).
function watch(servers, { restartDelay = 10000, bootDelay = 5000, scheduled = () => false, ready = async () => {}, onCrash = () => {} } = {}) {
  for (const [id, s] of Object.entries(servers)) {
    let crashes = [];
    const crashed = () => {
      crashes = crashes.filter(t => Date.now() - t < WINDOW_MS);
      if (crashes.length >= MAX_CRASHES) { onCrash(id, { giveup: true, max: MAX_CRASHES }); return s.push('[Panel] Der Server ist 3-mal in 10 Minuten abgestürzt. Kein automatischer Neustart mehr, bitte die Ausgabe prüfen.'); }
      crashes.push(Date.now());
      onCrash(id, { attempt: crashes.length, max: MAX_CRASHES });
      s.push(`[Panel] Der Server ist abgestürzt. Neustart in ${restartDelay / 1000} Sekunden …`);
      setTimeout(() => {
        // stopped by hand or restart switched off during the wait: leave it off
        if (s.status().running || s.wasStopped() || !get(id).restart) return;
        // a start that fails brings no status event (an upload or a restore is running): it counts like a crash
        Promise.resolve().then(() => s.start()).catch(e => { s.push(`[Panel] Neustart fehlgeschlagen: ${e.message}`); crashed(); });
      }, restartDelay);
    };
    s.events.on('status', st => { if (!st.running && !s.wasStopped() && get(id).restart) crashed(); });
  }
  setTimeout(async () => {
    await ready();
    for (const [id, s] of Object.entries(servers)) {
      if (!get(id).boot || s.status().running) continue;
      if (scheduled(id)) { s.push('[Panel] Kein automatischer Start: Der Zeitplan hat Vorrang.'); continue; }
      s.push('[Panel] Server wird automatisch gestartet.');
      Promise.resolve().then(() => s.start()).catch(e => s.push(`[Panel] Automatischer Start fehlgeschlagen: ${e.message}`));
    }
  }, bootDelay);
}

module.exports = { get, set, watch };
