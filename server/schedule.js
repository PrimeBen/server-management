// Weekly start/stop times. Entries: { game: 'mxbikes', days: [0-6, 0 = Sunday], start: "19:00", stop: "23:00" } (either time may be empty).
const store = require('./store');

let servers = {}; // id -> { status(), start(), stop(), push() }, set by run()

const hhmm = d => d.toTimeString().slice(0, 5);
let lastFired = '';

// Returns the action for this minute, if any. Exported for the test.
// A start wins over a stop in the same minute, and a stop is skipped while another entry's time still
// covers this minute (18-22 next to 20-23 keeps the server on until 23).
function due(entries, now) {
  const time = hhmm(now);
  const today = now.getDay(), yesterday = (today + 6) % 7;
  // A stop earlier than the start (e.g. 22:00 to 01:00) belongs to the next day.
  const overnight = e => e.start && e.stop && e.stop < e.start;
  const covers = e => e.start && e.stop && (overnight(e)
    ? (e.days?.includes(today) && time >= e.start) || (e.days?.includes(yesterday) && time < e.stop)
    : e.days?.includes(today) && time >= e.start && time < e.stop);
  const list = entries || [];
  if (list.some(e => e.days?.includes(today) && e.start === time)) return 'start';
  const stop = list.some(e => e.stop === time && e.days?.includes(overnight(e) ? yesterday : today));
  return stop && !list.some(covers) ? 'stop' : null;
}

function tick(now = new Date()) {
  const key = `${now.toDateString()} ${hhmm(now)}`; // local minute, matches how entries are compared
  if (key === lastFired) return;
  lastFired = key;
  for (const [id, s] of Object.entries(servers)) {
    const action = due((store.get().schedule || []).filter(e => (e.game || 'mxbikes') === id), now);
    const running = s.status().running;
    Promise.resolve().then(() => {
      if (action === 'start' && !running) { s.push('[Panel] Zeitplan: Server wird gestartet.'); return s.start(); }
      // stop() also when down: a crash restart may be waiting and would bring it back after the stop time
      if (action === 'stop') { if (running) s.push('[Panel] Zeitplan: Server wird gestoppt.'); return s.stop(); }
    }).catch(e => s.push(`[Panel] Zeitplan: ${e.message}`));
  }
}

function validate(entries, games = ['mxbikes']) {
  if (!Array.isArray(entries) || entries.length > 20) throw new Error('Ungültiger Zeitplan');
  const time = t => t === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  return entries.map(e => {
    const days = (Array.isArray(e?.days) ? e.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
    const start = String(e?.start || ''), stop = String(e?.stop || '');
    if (!days.length || !time(start) || !time(stop) || (!start && !stop)) throw new Error('Jede Zeile braucht mindestens einen Tag und eine Uhrzeit');
    if (start === stop) throw new Error('Start und Stopp brauchen verschiedene Uhrzeiten');
    const game = games.includes(e?.game) ? e.game : 'mxbikes';
    return { game, days, start, stop };
  });
}

const run = s => { servers = s; return setInterval(() => tick(), 20000).unref(); };

module.exports = { due, validate, run, tick };
