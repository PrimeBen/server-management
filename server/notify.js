// Discord notifications through a webhook. The webhook URL is a secret: it is validated strictly (only Discord's
// own host, so the panel can't be pointed at internal addresses), never sent back to the browser and never logged.
const store = require('./store');

const EVENTS = { start: true, stop: true, crash: true, giveup: true, join: false, update: false, playit: false };
const URL_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[\w-]{20,200}$/;
const valid = url => typeof url === 'string' && URL_RE.test(url);

const config = () => {
  const n = store.get().notify || {};
  return { webhook: valid(n.webhook) ? n.webhook : '', events: { ...EVENTS, ...n.events }, seen: n.seen || {} };
};
// What the browser may see: never the URL.
const view = () => {
  const c = config();
  return { set: !!c.webhook, hint: c.webhook ? '…' + c.webhook.slice(-4) : '', events: c.events };
};
function save(body = {}) {
  const c = config(), next = { webhook: c.webhook, events: { ...c.events }, seen: c.seen };
  if (body.webhook !== undefined) {
    const w = String(body.webhook).trim();
    if (w && !valid(w)) throw new Error('Das ist keine Discord-Webhook-URL. Sie beginnt mit https://discord.com/api/webhooks/');
    next.webhook = w;
  }
  for (const k of Object.keys(EVENTS)) if (typeof body.events?.[k] === 'boolean') next.events[k] = body.events[k];
  store.save({ notify: next });
  return view();
}

// Player names and the like: no mentions, no markdown, no line breaks.
const clean = (s, max = 40) => String(s ?? '').replace(/[\x00-\x1f\x7f\u200b-\u200f\u2028\u2029]/g, ' ').trim().slice(0, max)
  .replace(/[\\*_~`|>#[\]()<]/g, '\\$&').replace(/@/g, '@\u200b');
const cap = s => (s.length > 300 ? s.slice(0, 299) + '…' : s);

function createNotifier({ get = config, fetchFn = fetch, gapMs = 1000, timeoutMs = 10000, maxRetryMs = 30000, log = m => console.error(m) } = {}) {
  let queue = [], pumping = false;
  const listeners = new Map(); // other sinks (the Discord bot) get the same events as the webhook; value: can it deliver now?

  // One POST. Resolves with the HTTP status; rejects on network errors (message without the URL).
  async function post(url, content) {
    const res = await fetchFn(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: cap(content), username: 'Server Management', allowed_mentions: { parse: [] } }),
    });
    if (res.status !== 429) res.body?.cancel?.().catch(() => {}); // body already consumed
    return res;
  }
  async function deliver(url, content) {
    let res = await post(url, content);
    if (res.status === 429) { // honour retry_after once, then drop
      const wait = Math.min(Number(await res.json().then(j => j.retry_after, () => 1)) || 1, maxRetryMs / 1000);
      await new Promise(r => setTimeout(r, wait * 1000));
      res = await post(url, content);
    }
    return res.status;
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        if (queue.length > 10) queue = [`Mehrere Ereignisse (${queue.length}), Details stehen im Panel.`];
        const text = queue.shift(), url = get().webhook;
        if (!url) { queue = []; break; }
        try {
          const st = await deliver(url, text);
          if (st >= 300) log(`[Panel] Discord-Benachrichtigung abgelehnt (HTTP ${st}).`);
        } catch (e) { log(`[Panel] Discord-Benachrichtigung fehlgeschlagen: ${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.cause?.code || e.message.replace(/https?:\/\/\S+/g, '')}`); }
        if (queue.length) await new Promise(r => setTimeout(r, gapMs));
      }
    } finally { pumping = false; }
  }

  // Never throws and never waits: callers are the start/stop paths.
  function event(kind, text) {
    try {
      const c = get();
      if (!c.events[kind]) return;
      for (const l of listeners.keys()) { try { l(text, kind); } catch {} } // a broken sink must not stop the others
      if (!c.webhook) return;
      queue.push(text);
      pump().catch(() => {}); // pump logs its own failures
    } catch {} // notifications must never break the start/stop path
  }
  // For the test button: direct, no queue, reports the HTTP status.
  async function test(url = get().webhook) {
    if (!valid(url)) throw new Error('Noch keine Webhook-URL gespeichert');
    try { return await deliver(url, 'Server Management: Testnachricht'); }
    catch (e) { throw new Error(e.name === 'TimeoutError' ? 'Keine Antwort von Discord (Zeitüberschreitung)' : 'Discord ist nicht erreichbar'); }
  }
  const idle = async () => { while (pumping) await new Promise(r => setTimeout(r, 5)); };

  // Hooks into the events the panel already has; nothing polls except the cached update hint (hourly, see below).
  // games: { id: { name, proc, updateHint?, liveState? } }; restartOn(id): the supervisor restarts that game after a crash.
  function wire(games, { restartOn = () => false, playit, hintMs = 3600e3 } = {}) {
    for (const [id, g] of Object.entries(games)) {
      let was = !!g.proc.status().running;
      g.proc.events.on('status', st => {
        if (!!st.running === was) return;
        was = !!st.running;
        if (was) event('start', `${g.name}: Server gestartet`);
        else if (g.proc.wasStopped()) event('stop', `${g.name}: Server gestoppt`);
        else if (!restartOn(id)) event('crash', `${g.name}: Server ist abgestürzt`);
      });
      if (g.updateHint) setInterval(() => updateCheck(id, g), hintMs).unref();
    }
    const mx = games.mxbikes;
    if (mx?.liveState) { // join/leave: the live timing rider list, MX Bikes only
      let known = null, since = 0;
      mx.proc.events.on('live', () => {
        const ls = mx.liveState();
        if (!ls?.connected) { known = null; return; }
        const now = Object.values(ls.riders).filter(r => !/^#\d+$/.test(r.name)).map(r => ({ num: r.num, guid: r.guid, name: r.name }));
        const same = (a, b) => (a.guid && b.guid ? a.guid === b.guid : a.num === b.num); // the number can change or be taken over
        if (!known) { known = []; since = Date.now(); }
        const quiet = Date.now() - since < 5000; // the entry list arrives in pieces right after connecting
        for (const r of now) if (!quiet && !known.some(k => same(k, r))) event('join', `${mx.name}: ${clean(r.name)} ist beigetreten (${now.length} Fahrer)`);
        for (const k of known) if (!now.some(r => same(k, r))) event('join', `${mx.name}: ${clean(k.name)} hat den Server verlassen (${now.length} Fahrer)`);
        known = now;
      });
    }
    if (playit) {
      const sent = {}; // the same message at most once an hour: a long outage retries every 5 minutes
      const once = text => { if (Date.now() - (sent[text] || 0) > 3600e3) { sent[text] = Date.now(); event('playit', text); } };
      playit.events.on('change', () => {
        const { agentError: err, problem } = playit.status();
        if (err) once(/3-mal/.test(err) ? 'playit: Der Tunnel-Agent läuft nicht. Das Panel versucht alle 5 Minuten weiter' : 'playit: Der Tunnel-Agent hat ein Problem, Details stehen im Panel');
        if (problem) once(`Erreichbarkeit: ${problem}`);
      });
    }
    // crash with restart, and giving up: called by supervisor.js
    return {
      crash: (id, { attempt, max, giveup }) => {
        const name = games[id]?.name || id;
        if (giveup) event('giveup', `${name}: Server ist ${max}-mal in 10 Minuten abgestürzt, kein automatischer Neustart mehr`);
        else event('crash', `${name}: Server ist abgestürzt und wird neu gestartet (Versuch ${attempt} von ${max})`);
      },
    };
  }
  // at most once per version and game (remembered in panel.json, so a panel restart doesn't repeat it)
  function updateCheck(id, g) {
    try {
      if (!get().events.update || !(get().webhook || [...listeners.values()].some(on => on()))) return;
      const h = g.updateHint();
      if (!h?.newer || !h.latest || get().seen?.[id] === h.latest) return;
      event('update', `${g.name}: Neue Version verfügbar (${clean(h.latest)}, installiert: ${clean(h.have)})`);
      store.save({ notify: { ...config(), seen: { ...config().seen, [id]: h.latest } } });
    } catch {} // notifications must never break the caller
  }
  return { event, test, wire, idle, updateCheck, listen: (fn, active = () => true) => { listeners.set(fn, active); return () => listeners.delete(fn); } };
}

module.exports = { EVENTS, valid, view, save, clean, createNotifier, notifier: createNotifier() };
