// Weekly start/stop times. Entries: { game: 'mxbikes', days: [0-6, 0 = Sunday], start: "19:00", stop: "23:00" } (either time may be empty).
const store = require('./store');

let servers = {}; // id -> { status(), start(), stop(), push() }, set by run()

const hhmm = d => d.toTimeString().slice(0, 5);
const MINUTE = 60e3;
const CATCH_UP = 15; // minutes a late tick (busy machine, sleep, clock change) still makes up for

// A stop earlier than the start (e.g. 22:00 to 01:00) belongs to the next day.
const overnight = e => !!(e.start && e.stop && e.stop < e.start);
// Rows saved before start === stop was refused would start and never stop: they are skipped.
const usable = e => !(e.start && e.start === e.stop);
const list = entries => (Array.isArray(entries) ? entries : []).filter(e => e && usable(e));

// Does a start-stop window of these entries cover this minute?
function covers(entries, now) {
  const time = hhmm(now), today = now.getDay(), yesterday = (today + 6) % 7;
  return list(entries).some(e => e.start && e.stop && (overnight(e)
    ? (e.days?.includes(today) && time >= e.start) || (e.days?.includes(yesterday) && time < e.stop)
    : e.days?.includes(today) && time >= e.start && time < e.stop));
}

// Returns the action for this minute, if any. Exported for the test.
// A start wins over a stop in the same minute, and a stop is skipped while another entry's time still
// covers this minute (18-22 next to 20-23 keeps the server on until 23).
function due(entries, now) {
  const time = hhmm(now);
  const today = now.getDay(), yesterday = (today + 6) % 7;
  const l = list(entries);
  if (l.some(e => e.days?.includes(today) && e.start === time)) return 'start';
  const stop = l.some(e => e.stop === time && e.days?.includes(overnight(e) ? yesterday : today));
  return stop && !covers(l, now) ? 'stop' : null;
}

const entriesOf = id => (Array.isArray(store.get().schedule) ? store.get().schedule : []).filter(e => (e?.game || 'mxbikes') === id);

function apply(s, action, running) {
  // a start right after a stop (04:00 / 04:01) waits for a server that is still saving, instead of being dropped
  if (action === 'start' && s.status().stopping) return void setTimeout(() => apply(s, action, s.status().running), 10000).unref();
  Promise.resolve().then(() => {
    if (action === 'start' && !running) { s.push('[Panel] Zeitplan: Server wird gestartet.'); return s.start(); }
    // stop() also when down: a crash restart may be waiting and would bring it back after the stop time
    if (action === 'stop') { if (running) s.push('[Panel] Zeitplan: Server wird gestoppt.'); return s.stop(); }
  }).catch(e => s.push(`[Panel] Zeitplan: ${e.message}`));
}

// Every minute since the last tick, at most the last 15: a tick that came late (busy machine, sleep)
// still runs what it skipped, but only the last action per game.
// It goes by the wall clock: the hour skipped in spring is made up for, the repeated one in autumn does not run twice.
let lastTick = 0, lastWall = 0;
const wallOf = m => m - new Date(m * MINUTE).getTimezoneOffset(); // local time as a minute number
const wallTime = w => { const d = new Date(w * MINUTE); return { getDay: () => d.getUTCDay(), toTimeString: () => d.toISOString().slice(11) }; };
function tick(now = new Date()) {
  const minute = Math.floor(now.getTime() / MINUTE);
  if (minute === lastTick) return;
  const first = lastTick ? Math.max(lastTick + 1, minute - CATCH_UP + 1) : minute;
  lastTick = minute;
  const times = [];
  for (let m = first; m <= minute; m++) {
    const w = wallOf(m);
    for (let v = Math.min(wallOf(m - 1) + 1, w); v <= w; v++) {
      if (v <= lastWall && lastWall - v < 90) continue; // had it already; further back means the clock was set
      lastWall = v;
      times.push(wallTime(v));
    }
  }
  for (const [id, s] of Object.entries(servers)) {
    try {
      const entries = entriesOf(id);
      let action = null;
      for (const t of times) action = due(entries, t) || action;
      if (action) apply(s, action, s.status().running);
    } catch (e) { s.push?.(`[Panel] Zeitplan: ${e.message}`); }
  }
}

// After a panel start (update, reboot): a game whose window covers now is started, it would otherwise
// wait until the next start time.
function reconcile(now = new Date()) {
  for (const [id, s] of Object.entries(servers)) {
    try {
      if (!covers(entriesOf(id), now) || s.status().running) continue;
      s.push('[Panel] Zeitplan: Laut Zeitplan läuft der Server gerade, er wird nach dem Panel-Start gestartet.');
      Promise.resolve().then(() => s.start()).catch(e => s.push(`[Panel] Zeitplan: ${e.message}`));
    } catch (e) { s.push?.(`[Panel] Zeitplan: ${e.message}`); }
  }
}

const scheduled = id => entriesOf(id).some(e => e.start && e.stop); // a row with only one time never starts the server by itself: boot autostart must not defer to it

const DAY_NAMES = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
// Minutes of the week a row's window covers, as [from, to) ranges (overnight rows run into the next day).
function windows(e) {
  if (!e.start || !e.stop) return [];
  return e.days.map(d => {
    const a = d * 1440 + toMin(e.start);
    return [a, a + ((toMin(e.stop) - toMin(e.start) + 1440) % 1440)];
  });
}
// Stop/start time of row e on day d, as minute of the week (overnight stops on the next day)
const at = (e, d, t, next) => ((d + (next ? 1 : 0)) % 7) * 1440 + toMin(t);
const inside = (m, rows) => rows.some(r => windows(r).some(([a, b]) => (m >= a && m < b) || (m + 10080 >= a && m + 10080 < b)));

// Errors name the row (1-based, as on the page). Rows of a game that is not loaded right now keep
// their game; they are never moved to another game.
function validate(entries) {
  if (!Array.isArray(entries)) throw new Error('Ungültiger Zeitplan');
  if (entries.length > 20) throw new Error('Höchstens 20 Zeilen');
  const time = t => t === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const out = entries.map((e, i) => {
    const row = `Zeile ${i + 1}`;
    const days = [...new Set((Array.isArray(e?.days) ? e.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))];
    const start = String(e?.start || ''), stop = String(e?.stop || '');
    const game = e?.game ?? 'mxbikes'; // rows from before there were several games
    if (typeof game !== 'string' || !/^[a-z]{1,20}$/.test(game)) throw new Error(`${row}: Unbekanntes Spiel`);
    if (!days.length) throw new Error(`${row}: Wähle mindestens einen Tag`);
    if (!time(start) || !time(stop)) throw new Error(`${row}: Ungültige Uhrzeit`);
    if (!start && !stop) throw new Error(`${row}: Gib eine Start- oder Stoppzeit an`);
    if (start === stop) throw new Error(`${row}: Start und Stopp brauchen verschiedene Uhrzeiten`);
    return { game, days, start, stop };
  });
  // A lone stop inside another row's window of the same game would never act (due() keeps it running).
  out.forEach((e, i) => {
    if (!e.stop || e.start) return;
    for (const d of e.days) {
      const m = at(e, d, e.stop, false);
      const hit = out.find((o, j) => j !== i && o.game === e.game && inside(m, [o]));
      if (hit) throw new Error(`Zeile ${i + 1}: Stopp ${DAY_NAMES[d]} ${e.stop} liegt im Zeitfenster von Zeile ${out.indexOf(hit) + 1} (${hit.start}–${hit.stop}) und würde nie greifen.`);
    }
  });
  return out;
}

// Problems of rows already saved (from older versions), for the page: { index: message }
function problems(entries) {
  const out = {};
  (Array.isArray(entries) ? entries : []).forEach((e, i) => {
    try { validate([e]); } catch (err) { out[i] = err.message.replace(/^Zeile 1: /, ''); }
  });
  return out;
}

const run = (s, { bootDelay = 5000, ready = async () => {} } = {}) => {
  servers = s;
  setTimeout(() => ready().then(() => reconcile()), bootDelay).unref();
  return setInterval(() => tick(), 20000).unref();
};

module.exports = { due, covers, validate, problems, run, tick, reconcile, scheduled };
