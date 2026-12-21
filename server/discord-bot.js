// Discord bot (PREPARED, off by default, see docs/discord-bot.md). Slash commands to look at, start and stop the game servers.
// Layers: createBot = pure command logic (tested with fakes), discord-transport.js = the optional discord.js adapter,
// createService = connect/retry/stop, wire = config + routes, called by index.js unless MXB_DISCORD_BOT=0.
// The token is a secret like the webhook URL: never sent back to the browser, never logged. The bot never runs console commands.
const store = require('./store');
const { clean } = require('./notify');

const SESSIONS = ['practice', 'pre-qualify', 'qualifypractice', 'qualify', 'warmup', 'race1', 'race2'];
const SNOWFLAKE = /^\d{17,20}$/;
const TOKEN_RE = /^[\w-]{20,}\.[\w-]{4,12}\.[\w-]{20,}$/; // loose: three base64url-ish parts
const validToken = t => typeof t === 'string' && t.length >= 50 && t.length <= 100 && TOKEN_RE.test(t);
const ids = list => (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && SNOWFLAKE.test(x));

const config = () => {
  const c = store.get().discordBot || {};
  return {
    enabled: c.enabled === true, token: validToken(c.token) ? c.token : '', statusPublic: c.statusPublic !== false,
    allowedUsers: ids(c.allowedUsers), allowedRoles: ids(c.allowedRoles),
    statusChannel: SNOWFLAKE.test(c.statusChannel) ? c.statusChannel : '', commandChannels: ids(c.commandChannels),
  };
};
const parseIds = (v, what) => {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(Boolean);
  const bad = list.find(x => !SNOWFLAKE.test(x));
  if (bad) throw new Error(`${what}: „${clean(bad, 24)}“ ist keine Discord-ID (17 bis 20 Ziffern)`);
  return [...new Set(list)];
};
function save(body = {}) {
  const c = config(), next = { ...c };
  if (body.token !== undefined) {
    const t = String(body.token).trim();
    if (t && !validToken(t)) throw new Error('Das sieht nicht wie ein Discord-Bot-Token aus');
    next.token = t;
  }
  if (body.allowedUsers !== undefined) next.allowedUsers = parseIds(body.allowedUsers, 'Personen');
  if (body.allowedRoles !== undefined) next.allowedRoles = parseIds(body.allowedRoles, 'Rollen');
  if (body.commandChannels !== undefined) next.commandChannels = parseIds(body.commandChannels, 'Befehlskanäle');
  if (body.statusChannel !== undefined) {
    const ch = String(body.statusChannel).trim();
    if (ch && !SNOWFLAKE.test(ch)) throw new Error('Kanal: „' + clean(ch, 24) + '“ ist keine Discord-ID (17 bis 20 Ziffern)');
    next.statusChannel = ch;
  }
  if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
  if (typeof body.statusPublic === 'boolean') next.statusPublic = body.statusPublic;
  store.save({ discordBot: next });
}

const R = { parse: [] }; // allowed_mentions: the bot never pings anybody
const say = (content, extra) => ({ content, ephemeral: false, allowed_mentions: R, ...extra });
const deny = content => say(content, { ephemeral: true });
const span = ms => {
  const m = Math.floor(ms / 60e3);
  if (m < 1) return 'weniger als 1 Min.';
  return m < 60 ? `${m} Min.` : `${Math.floor(m / 60)} Std. ${m % 60} Min.`;
};

// games: { id: { name } }; status(id) -> { running, since, players: number|null, riders: string[]|null };
// config(): current config (read per call, so saved changes apply at once).
function createBot({ games, startGame, stopGame, status, admin = async () => { throw new Error('keine Admin-Befehle'); }, players = async () => null, laps = async () => null, config: getConfig = config, log = m => console.error(m), now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), cooldownMs = 5000, capPerMin = 10 }) {
  const gameIds = Object.keys(games);
  const last = new Map(), busy = new Set();
  let actions = [];

  const commands = () => {
    const sub = (name, description, options = []) => ({ type: 1, name, description, options });
    const str = (name, description, extra = {}) => ({ type: 3, name, description, required: true, ...extra });
    const common = [sub('status', 'Läuft er, seit wann, wie viele Fahrer'), sub('start', 'Server starten'), sub('stop', 'Server stoppen'),
      sub('restart', 'Server neu starten'), sub('spieler', 'Wer ist gerade online')];
    const extra = {
      mxbikes: [sub('session', 'Session starten', [str('sitzung', 'Welche Session', { choices: SESSIONS.map(s => ({ name: s, value: s })) })]),
        sub('kick', 'Fahrer rauswerfen (Nummer aus /mxbikes spieler)', [str('fahrer', 'Startnummer')]),
        sub('nachricht', 'Nachricht an alle im Server-Chat', [str('text', 'Text, höchstens 120 Zeichen')])],
      assetto: [sub('runden', 'Die schnellsten Runden')],
    };
    return [
      { name: 'server', description: 'Alle Spielserver auf einen Blick', options: [sub('status', 'Zeigt, welche Server laufen')] },
      ...gameIds.map(id => ({ name: id, description: `${games[id].name} steuern`, options: [...common, ...(extra[id] || [])] })),
    ];
  };

  const member = (i, list) => {
    const c = getConfig();
    const users = ids(c[list === 'users' ? 'allowedUsers' : 'allowedRoles']);
    return list === 'users' ? users.includes(i.user?.id) : (i.roles || []).some(r => users.includes(r));
  };
  const allowed = i => member(i, 'users') || member(i, 'roles'); // both lists empty: nobody (fail closed)
  const canSee = i => getConfig().statusPublic !== false || allowed(i);

  const label = id => games[id].name;
  const line = id => {
    const s = status(id) || {};
    if (!s.running) return `${label(id)}: gestoppt`;
    const p = s.players != null ? `, ${s.players} Fahrer` : '';
    return `${label(id)}: läuft seit ${span(now() - (s.since || now()))}${p}`;
  };

  function throttle(i) { // per-user cooldown for every command
    const t = now(), u = i.user?.id;
    if (t - (last.get(u) || 0) < cooldownMs) return deny('Bitte kurz warten und dann noch einmal versuchen.');
    last.set(u, t);
    if (last.size > 500) for (const [k, v] of last) if (t - v > cooldownMs) last.delete(k);
  }
  function capped() { // global cap on starts/stops/restarts
    const t = now();
    actions = actions.filter(x => t - x < 60e3);
    if (actions.length >= capPerMin) return deny('Gerade wurden zu viele Server gesteuert. Bitte eine Minute warten.');
    actions.push(t);
  }
  const guard = (id, who, what) => { // one action per game at a time
    if (busy.has(id)) return deny(`Für ${label(id)} läuft gerade schon eine Aktion.`);
    log(`[Panel] Discord-Bot: ${who} ${what} ${id}`);
  };

  async function doStart(id, who) {
    if (status(id)?.running) return deny(`${label(id)} läuft schon.`);
    const g = guard(id, who, 'startet'); if (g) return g;
    const c = capped(); if (c) return c;
    busy.add(id);
    try { await startGame(id); } catch (e) { log(`[Panel] Discord-Bot: Start von ${id} fehlgeschlagen: ${e.message}`); return deny(`${label(id)} konnte nicht gestartet werden. Details stehen im Panel.`); }
    finally { busy.delete(id); }
    return say(`${label(id)} wird gestartet.`);
  }
  async function doStop(id, who) {
    if (!status(id)?.running) return deny(`${label(id)} läuft nicht.`);
    const g = guard(id, who, 'stoppt'); if (g) return g;
    const c = capped(); if (c) return c;
    busy.add(id);
    try { await stopGame(id); } catch (e) { log(`[Panel] Discord-Bot: Stopp von ${id} fehlgeschlagen: ${e.message}`); return deny(`${label(id)} konnte nicht gestoppt werden. Details stehen im Panel.`); }
    finally { busy.delete(id); }
    return say(`${label(id)} wird gestoppt.`);
  }
  async function doRestart(id, who) {
    if (!status(id)?.running) return deny(`${label(id)} läuft nicht. Mit /server start starten.`);
    const g = guard(id, who, 'startet neu'); if (g) return g;
    const c = capped(); if (c) return c;
    busy.add(id);
    (async () => { // runs on after the reply: Discord wants an answer within 3 seconds
      try {
        await stopGame(id);
        for (let n = 0; n < 40 && status(id)?.running; n++) await sleep(1000);
        if (status(id)?.running) throw new Error('Server stoppt nicht');
        await startGame(id);
      } catch (e) { log(`[Panel] Discord-Bot: Neustart von ${id} fehlgeschlagen: ${e.message}`); }
      finally { busy.delete(id); }
    })();
    return say(`${label(id)} wird neu gestartet.`);
  }

  // Every game has its own command (/mxbikes start, /assetto runden, ...). The older forms (/server start spiel:..., /spieler, /session ...) still work.
  const target = i => {
    if (Object.hasOwn(games, i.name)) return [i.name, i.sub];
    if (i.name === 'spieler') return [i.options?.spiel, 'spieler'];
    if (['session', 'kick', 'nachricht'].includes(i.name)) return ['mxbikes', i.name];
    if (i.name === 'server' && i.sub !== 'status') return [i.options?.spiel, i.sub];
    return [null, i.name === 'server' ? 'status' : ''];
  };

  async function command(i) {
    const slow = throttle(i); // names and choices come from Discord, but anyone can send anything: check everything
    if (slow) return slow;
    const [id, sub] = target(i);
    if (!id) return sub === 'status' && i.name === 'server' ? (canSee(i) ? say(gameIds.map(line).join('\n')) : deny('Das darfst du nicht.')) : deny('Unbekannter Befehl.');
    if (!Object.hasOwn(games, id)) return deny('Unbekanntes Spiel.');
    if (sub === 'status') return canSee(i) ? say(line(id)) : deny('Das darfst du nicht.');
    if (sub === 'spieler' || sub === 'runden') {
      if (!canSee(i)) return deny('Das darfst du nicht.');
      const s = status(id) || {};
      if (sub === 'runden') {
        const best = await laps(id);
        if (!best) return deny(`Für ${label(id)} gibt es keine Rundenzeiten.`);
        const t = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
        return say(best.length ? `Schnellste Runden ${label(id)}:\n${best.slice(0, 5).map((r, n) => `${n + 1}. ${clean(r.name)} ${t(r.ms)}`).join('\n')}` : `${label(id)}: noch keine gültige Runde`);
      }
      const names = s.riders || (s.running ? await players(id) : null);
      if (!names) return deny(`Für ${label(id)} gibt es keine Spielerliste.`);
      if (!s.running) return say(`${label(id)}: gestoppt`);
      const list = names.slice(0, 25).map(n => clean(n)).join(', ');
      return say(names.length ? `${label(id)}: ${names.length} Fahrer: ${list}` : `${label(id)}: gerade fährt niemand`);
    }
    if (['session', 'kick', 'nachricht'].includes(sub)) { // MX Bikes admin commands: only the allowed ones, one fixed command each
      if (id !== 'mxbikes') return deny('Unbekannter Befehl.');
      if (!allowed(i)) return deny('Das darfst du nicht.');
      if (!status(id)?.running) return deny(`${label(id)} läuft nicht.`);
      const o = i.options || {};
      let text;
      if (sub === 'session') text = SESSIONS.includes(o.sitzung) && ['session', o.sitzung];
      else if (sub === 'kick') text = /^\d{1,4}$/.test(String(o.fahrer)) && ['kick', String(o.fahrer)];
      else {
        const t = String(o.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
        text = t && !t.startsWith('!') && ['message', t];
      }
      if (!text) return deny('Das habe ich nicht verstanden. Bei kick die Startnummer aus „spieler“, bei nachricht kein „!“ am Anfang.');
      const c = capped(); if (c) return c;
      log(`[Panel] Discord-Bot: ${i.user.id} ${sub} ${text[1]}`);
      try { await admin(...text); } catch (e) { return deny(`Das hat nicht geklappt: ${clean(e.message, 120)}`); }
      return say(sub === 'session' ? `Session ${text[1]} wird gestartet.` : sub === 'kick' ? `Fahrer #${text[1]} wird rausgeworfen.` : 'Nachricht gesendet.');
    }
    if (!['start', 'stop', 'restart'].includes(sub)) return deny('Unbekannter Befehl.');
    if (!allowed(i)) return deny('Das darfst du nicht.');
    if (sub === 'start') return doStart(id, i.user.id);
    if (sub === 'restart') return doRestart(id, i.user.id);
    if (!status(id)?.running) return deny(`${label(id)} läuft nicht.`);
    const btn = (style, text, cid) => ({ type: 2, style, label: text, custom_id: cid });
    return say(`${label(id)} wirklich stoppen? Verbundene Spieler fliegen raus.`, {
      ephemeral: true, components: [{ type: 1, components: [btn(4, 'Ja, stoppen', `bot:stop:${id}:${i.user.id}`), btn(2, 'Abbrechen', `bot:cancel:${id}:${i.user.id}`)] }],
    });
  }

  async function button(i) {
    const [, what, id, uid] = String(i.customId || '').split(':');
    const done = text => say(text, { ephemeral: true, update: true, components: [] });
    if (!allowed(i) || i.user?.id !== uid) return deny('Das darfst du nicht.');
    if (!Object.hasOwn(games, id)) return deny('Unbekanntes Spiel.');
    if (what === 'cancel') return done('Abgebrochen.');
    if (what !== 'stop') return deny('Unbekannte Aktion.');
    const r = await doStop(id, uid);
    return { ...r, update: true, components: [] };
  }

  async function handle(i) {
    try {
      // commands and buttons only in the chosen channels (none chosen: everywhere)
      const only = ids(getConfig().commandChannels);
      if (only.length && !only.includes(i?.channel)) return deny('In diesem Kanal nehme ich keine Befehle an.'); return i?.type === 'button' ? await button(i) : await command(i || {}); }
    catch (e) { log(`[Panel] Discord-Bot: Fehler: ${e.message}`); return deny('Das hat nicht geklappt. Details stehen im Panel.'); }
  }
  return { handle, commands };
}

// connect/retry/stop. connect({ token, onInteraction, commands }) -> { destroy() } (discord-transport.js, or a fake in tests).
// Without discord.js (error.permanent) it does not retry; other failures retry at most once a minute.
function createService({ connect, getConfig = config, onInteraction, commands, log = m => console.error(m), retryMs = 60e3 }) {
  let conn = null, timer = null, state = 'aus', error = '', gen = 0;
  const scrub = (e, token) => String(e?.message || e).split(token || '\u0000').join('…').replace(/[\w-]{20,}\.[\w-]{4,12}\.[\w-]{20,}/g, '…').slice(0, 300);
  async function attempt(force) {
    const c = getConfig(), mine = ++gen;
    clearTimeout(timer);
    if (!(c.enabled || force) || !c.token) { state = 'aus'; error = ''; return state; }
    state = 'verbindet'; error = '';
    try {
      const k = await connect({ token: c.token, onInteraction, commands });
      if (mine !== gen) { await k.destroy(); return state; } // stopped or restarted meanwhile
      conn = k; state = 'bereit';
    } catch (e) {
      if (mine !== gen) return state;
      state = 'fehler'; error = scrub(e, c.token);
      log(`[Panel] Discord-Bot: ${error}`);
      if (!e.permanent) timer = setTimeout(() => attempt().catch(() => {}), retryMs).unref(); // attempt reports its own failure
    }
    return state;
  }
  async function stop() {
    gen++; clearTimeout(timer);
    const k = conn; conn = null; state = 'aus'; error = '';
    try { await k?.destroy(); } catch {} // already gone is fine
  }
  // Server messages (start, stop, crash ...) into the status channel: never throws, never waits for Discord.
  function post(text) {
    const ch = getConfig().statusChannel;
    if (!ch || state !== 'bereit' || !conn?.send) return;
    Promise.resolve(conn.send(ch, text)).catch(e => log(`[Panel] Discord-Bot: Statusmeldung nicht gesendet: ${scrub(e)}`));
  }
  return {
    post, start: () => attempt(false), stop, status: () => ({ state, error }),
    reload: async () => { await stop(); return attempt(false); },
    test: async () => { await stop(); const s = await attempt(true); if (!getConfig().enabled) await stop(); return { ok: s === 'bereit', state: s, error }; },
  };
}

const view = (svc, installed) => {
  const c = config(), s = svc.status();
  return { enabled: c.enabled, tokenSet: !!c.token, tokenHint: c.token ? '…' + c.token.slice(-4) : '', allowedUsers: c.allowedUsers, allowedRoles: c.allowedRoles, statusPublic: c.statusPublic, statusChannel: c.statusChannel, commandChannels: c.commandChannels, installed: installed(), state: s.state, error: s.error };
};

// Called by index.js unless MXB_DISCORD_BOT=0. Registers routes (after auth), starts the bot if enabled + token set.
function wire(app, { wrap, GAMES, startGame, transport = require('./discord-transport'), notifier = require('./notify').notifier }) {
  const games = Object.fromEntries(Object.values(GAMES).map(g => [g.id, { name: g.name }]));
  const status = id => {
    const g = GAMES[id], s = g.proc.status(), live = id === 'mxbikes' && s.running ? g.liveState?.() : null;
    const riders = live?.connected ? Object.values(live.riders).filter(r => !/^#\d+$/.test(r.name)).map(r => `${r.name} (#${r.num})`) : null;
    return { running: !!s.running, since: s.since, players: riders ? riders.length : null, riders: id === 'mxbikes' ? riders || [] : null };
  };
  const adminCmd = (action, v) => ({ session: `!start ${v}`, kick: `!kick #${v}`, message: v })[action];
  const bot = createBot({ games, startGame, stopGame: async id => GAMES[id].stop(), status, admin: (action, v) => GAMES.mxbikes.command(adminCmd(action, v)),
    players: async id => { const l = await GAMES[id].players?.(); return Array.isArray(l) ? l.map(p => p.name || String(p)) : null; },
    laps: async id => GAMES[id].laps?.list().best || null });
  const svc = createService({ connect: transport.connect, onInteraction: bot.handle, commands: bot.commands() });
  const installed = () => transport.installed();
  notifier.listen(text => svc.post(text)); // the same events as the webhook (Einstellungen → Benachrichtigungen decides which)
  app.get('/api/discord-bot', wrap(() => view(svc, installed)));
  app.post('/api/discord-bot', wrap(async req => {
    const before = config();
    save(req.body || {});
    const c = config();
    if (c.enabled !== before.enabled || c.token !== before.token) svc.reload().catch(() => {}); // reload reports its own failure
    return view(svc, installed);
  }));
  app.post('/api/discord-bot/test', wrap(() => svc.test()));
  svc.start().catch(() => {}); // start reports its own failure
  return svc;
}

module.exports = { SNOWFLAKE, validToken, config, save, createBot, createService, view, wire };
