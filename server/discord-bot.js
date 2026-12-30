// Discord bot (PREPARED, off by default, see docs/discord-bot.md). Slash commands to look at, start and stop the game servers.
// Layers: createBot = pure command logic (tested with fakes), discord-transport.js = the optional discord.js adapter,
// createService = connect/retry/stop, wire = config + routes, called by index.js unless MXB_DISCORD_BOT=0.
// The token is a secret like the webhook URL: never sent back to the browser, never logged. The bot never runs console commands.
const store = require('./store');
const logs = require('./logs');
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
    freeGamesChannel: SNOWFLAKE.test(c.freeGamesChannel) ? c.freeGamesChannel : '', resultsChannel: SNOWFLAKE.test(c.resultsChannel) ? c.resultsChannel : '',
    backupChannel: SNOWFLAKE.test(c.backupChannel) ? c.backupChannel : '',
    joinChannel: SNOWFLAKE.test(c.joinChannel) ? c.joinChannel : '',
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
  if (body.freeGamesChannel !== undefined) {
    const ch = String(body.freeGamesChannel).trim();
    if (ch && !SNOWFLAKE.test(ch)) throw new Error('Gratisspiele-Kanal: „' + clean(ch, 24) + '“ ist keine Discord-ID (17 bis 20 Ziffern)');
    next.freeGamesChannel = ch;
  }
  if (body.resultsChannel !== undefined) {
    const ch = String(body.resultsChannel).trim();
    if (ch && !SNOWFLAKE.test(ch)) throw new Error('Ergebnis-Kanal: „' + clean(ch, 24) + '“ ist keine Discord-ID (17 bis 20 Ziffern)');
    next.resultsChannel = ch;
  }
  if (body.backupChannel !== undefined) {
    const ch = String(body.backupChannel).trim();
    if (ch && !SNOWFLAKE.test(ch)) throw new Error('Backup-Kanal: „' + clean(ch, 24) + '“ ist keine Discord-ID (17 bis 20 Ziffern)');
    next.backupChannel = ch;
  }
  if (body.joinChannel !== undefined) {
    const ch = String(body.joinChannel).trim();
    if (ch && !SNOWFLAKE.test(ch)) throw new Error('Beitritts-Kanal: „' + clean(ch, 24) + '“ ist keine Discord-ID (17 bis 20 Ziffern)');
    next.joinChannel = ch;
  }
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
function createBot({ games, startGame, stopGame, status, admin = async () => { throw new Error('keine Admin-Befehle'); }, players = async () => null, laps = async () => null, pings = async () => [],
  address = async () => null, panel = async () => null, gratis = async () => ({ games: [], errors: [] }), mc = {}, bm = {}, mx = {}, backup = {}, config: getConfig = config, log = m => console.error(m), now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), cooldownMs = 5000, capPerMin = 10 }) {
  const gameIds = Object.keys(games);
  const last = new Map(), busy = new Set();
  let actions = [];

  const commands = () => {
    const sub = (name, description, options = []) => ({ type: 1, name, description, options });
    const str = (name, description, extra = {}) => ({ type: 3, name, description, required: true, ...extra });
    const common = [sub('status', 'Läuft er, seit wann, wie viele Fahrer'), sub('start', 'Server starten'), sub('stop', 'Server stoppen'),
      sub('restart', 'Server neu starten'), sub('spieler', 'Wer ist gerade online'), sub('adresse', 'Adresse zum Beitreten (nie das Passwort)')];
    const strecke = sub('strecke', 'Strecke wechseln (der Server startet dabei neu)', [str('strecke', 'Aus der Liste wählen', { autocomplete: true })]);
    const extra = {
      mxbikes: [strecke, sub('session', 'Session starten', [str('sitzung', 'Welche Session', { choices: SESSIONS.map(s => ({ name: s, value: s })) })]),
        sub('kick', 'Fahrer rauswerfen (Nummer aus /mxbikes spieler)', [str('fahrer', 'Startnummer')]),
        sub('nachricht', 'Nachricht an alle im Server-Chat', [str('text', 'Text, höchstens 120 Zeichen')])],
      assetto: [sub('runden', 'Die schnellsten Runden')],
      beammp: [strecke,
        sub('kick', 'Spieler rauswerfen (Name aus /beammp spieler)', [str('spieler', 'Genauer Name')]),
        sub('nachricht', 'Nachricht an alle im Server-Chat', [str('text', 'Text, höchstens 120 Zeichen')])],
      minecraft: [sub('backup', 'Backup der Welt anlegen'),
        sub('whitelist', 'Whitelist pflegen', [str('aktion', 'Hinzufügen oder entfernen', { choices: [{ name: 'hinzufügen', value: 'add' }, { name: 'entfernen', value: 'remove' }] }), str('name', 'Minecraft-Name')])],
    };
    const spielWahl = str('spiel', 'Welches Spiel', { choices: gameIds.map(id => ({ name: games[id].name, value: id })) });
    return [
      { name: 'backup', description: 'Backups der Konfiguration (Minecraft: der Welt)', options: [sub('anlegen', 'Backup jetzt anlegen', [spielWahl]), sub('liste', 'Die letzten Backups', [spielWahl])] },
      { name: 'server', description: 'Alle Spielserver auf einen Blick', options: [sub('status', 'Zeigt, welche Server laufen')] },
      { name: 'panel', description: 'Das Panel', options: [sub('status', 'Auslastung und Laufzeit des Panels')] },
      { name: 'gratis', description: 'Gerade kostenlose Spiele bei Epic und Steam' },
      ...(games.assetto ? [{ name: 'ping', description: 'Ping der Fahrer (Assetto Corsa)' }] : []), // the only game server that tells the panel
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
  const line = async id => {
    const s = status(id) || {};
    if (!s.running) return `${label(id)}: gestoppt`;
    // only MX Bikes is counted by status(); the others are asked here. An empty list may also be a failed query: no number then.
    const n = s.players ?? (s.unknown ? null : (await Promise.resolve(players(id)).catch(() => null))?.length || null);
    const p = n != null ? `, ${n} Fahrer` : '';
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
    if (!status(id)?.running) return deny(`${label(id)} läuft nicht. Mit /${id} start starten.`);
    const g = guard(id, who, 'startet neu'); if (g) return g;
    const c = capped(); if (c) return c;
    busy.add(id);
    (async () => { // runs on after the reply: Discord wants an answer within 3 seconds
      try {
        await stopGame(id);
        for (let n = 0; n < 90 && status(id)?.running; n++) await sleep(1000);
        if (status(id)?.running) throw new Error('Server stoppt nicht');
        await startGame(id);
      } catch (e) { log(`[Panel] Discord-Bot: Neustart von ${id} fehlgeschlagen: ${e.message}`); }
      finally { busy.delete(id); }
    })();
    return say(`${label(id)} wird neu gestartet.`);
  }

  // /beammp strecke, /mxbikes strecke: pick from the maps the server has (built in and from mods). Both read the map at start, so a running server restarts.
  const pickers = { beammp: bm, mxbikes: mx };
  const mapHits = (options, wish) => { // options: [[path, title]]; an exact hit beats a part of a name
    const has = o => o.map(s => s.toLowerCase());
    const exact = options.filter(o => has(o).includes(wish));
    return exact.length ? exact : options.filter(o => has(o).some(s => s.includes(wish)));
  };
  function mapChoices(i) { // the list under the input field, narrowed while typing; Discord takes 25 entries of 100 characters
    if (!Object.hasOwn(pickers, i.name) || i.sub !== 'strecke' || !allowed(i)) return { choices: [] };
    const { value, options } = pickers[i.name].maps();
    const hits = mapHits(options.filter(o => o[0].length <= 100), String(i.options?.strecke || '').trim().toLowerCase());
    return { choices: hits.slice(0, 25).map(([path, title]) => ({ name: `${title}${path === value ? ' (gewählt)' : ''}`.slice(0, 100), value: path })) };
  }
  async function switchMap(id, i) {
    if (!allowed(i)) return deny('Das darfst du nicht.');
    const wish = String(i.options?.strecke || '').trim().toLowerCase();
    const { value, options } = pickers[id].maps();
    const hits = wish ? mapHits(options, wish) : [];
    if (hits.length !== 1) return deny(hits.length ? 'Mehrere Strecken passen. Wähle eine aus der Liste.' : 'Diese Strecke gibt es nicht. Wähle eine aus der Liste.');
    const [[map, title]] = hits;
    if (map === value) return deny(`${clean(title, 60)} ist schon gewählt.`);
    if (busy.has(id)) return deny(`Für ${label(id)} läuft gerade schon eine Aktion.`);
    const c = capped(); if (c) return c;
    log(`[Panel] Discord-Bot: ${i.user.id} ${id} strecke ${map}`);
    let out;
    try { out = pickers[id].setMap(map); } catch (e) { return deny(`Das hat nicht geklappt: ${clean(e.message, 120)}`); }
    const text = `Strecke ist jetzt ${clean(title, 60)}.${typeof out === 'string' ? ` ${clean(out, 60)} fällt dafür aus der Rotation.` : ''}`;
    if (!status(id)?.running) return say(`${text} Sie gilt beim nächsten Start.`);
    const r = await doRestart(id, i.user.id);
    return say(`${text} ${r.content}`);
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
    if (i.name === 'gratis') {
      if (!canSee(i)) return deny('Das darfst du nicht.');
      const r = await gratis();
      const when = g => (g.endsAt ? ` (bis <t:${Math.floor(g.endsAt / 1000)}:d>)` : '');
      const lines = r.games.map(g => `${g.store}: ${clean(g.title, 80)}${when(g)} <${g.url}>`);
      return say(lines.length ? `Gerade kostenlos:\n${lines.join('\n')}` : `Gerade ist bei Epic und Steam nichts kostenlos.${r.errors.length ? ` (${r.errors.join('; ')})` : ''}`);
    }
    if (i.name === 'backup') { // only the allowed ones; the result also goes into the backup channel (createReports)
      if (!allowed(i)) return deny('Das darfst du nicht.');
      const id = i.options?.spiel;
      if (!Object.hasOwn(games, id) || !backup.list) return deny('Unbekanntes Spiel.');
      try {
        if (i.sub === 'liste') {
          const l = (await backup.list(id)).slice(0, 8);
          return say(l.length ? `Letzte Backups ${label(id)}:\n${l.map(b => `<t:${sec(Date.parse(b.date))}:f> ${clean(b.name, 60)} (${bytes(b.size)})`).join('\n')}` : `${label(id)}: noch kein Backup.`);
        }
        if (i.sub !== 'anlegen') return deny('Unbekannter Befehl.');
        const c = capped(); if (c) return c;
        log(`[Panel] Discord-Bot: ${i.user.id} backup ${id}`);
        return say(`${label(id)}: Backup „${clean(await backup.create(id), 60)}“ angelegt.`);
      } catch (e) { return deny(`Das hat nicht geklappt: ${clean(e.message, 120)}`); }
    }
    if (i.name === 'panel') {
      if (!canSee(i)) return deny('Das darfst du nicht.');
      return say((await panel()) || 'Keine Angaben möglich.');
    }
    if (i.name === 'ping') {
      if (!canSee(i)) return deny('Das darfst du nicht.');
      if (!status('assetto')?.running) return say(`${label('assetto')}: gestoppt`);
      const list = (await pings()).slice(0, 25).map(p => `${clean(p.name)}: ${p.ms == null ? 'unbekannt' : `${p.ms} ms`}`);
      return say(list.length ? `Ping ${label('assetto')}:\n${list.join('\n')}` : `${label('assetto')}: gerade fährt niemand`);
    }
    const [id, sub] = target(i);
    if (!id) return sub === 'status' && i.name === 'server' ? (canSee(i) ? say((await Promise.all(gameIds.map(line))).join('\n')) : deny('Das darfst du nicht.')) : deny('Unbekannter Befehl.');
    if (!Object.hasOwn(games, id)) return deny('Unbekanntes Spiel.');
    if (sub === 'status') return canSee(i) ? say(await line(id)) : deny('Das darfst du nicht.');
    if (sub === 'adresse') return canSee(i) ? say((await address(id)) || `${label(id)}: noch keine öffentliche Adresse. Im Panel unter „Erreichbarkeit“ einrichten.`) : deny('Das darfst du nicht.');
    if (sub === 'spieler' || sub === 'runden') {
      if (!canSee(i)) return deny('Das darfst du nicht.');
      const s = status(id) || {};
      if (sub === 'runden') {
        const best = await laps(id);
        if (!best) return deny(`Für ${label(id)} gibt es keine Rundenzeiten.`);
        const t = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
        return say(best.length ? `Schnellste Runden ${label(id)}:\n${best.slice(0, 5).map((r, n) => `${n + 1}. ${clean(r.name)} ${t(r.ms)}`).join('\n')}` : `${label(id)}: noch keine gültige Runde`);
      }
      if (!s.running) return say(`${label(id)}: gestoppt`);
      if (s.unknown) return say(`${label(id)}: Das Live-Timing antwortet nicht.`);
      const names = s.riders || await players(id);
      if (!names) return deny(`Für ${label(id)} gibt es keine Spielerliste.`);
      const list = names.slice(0, 25).map(n => clean(n)).join(', ');
      return say(names.length ? `${label(id)}: ${names.length} Fahrer: ${list}` : `${label(id)}: ${s.riders ? 'gerade fährt niemand' : 'keine Spieler gemeldet'}`); // the others' [] can be a failed query
    }
    if (sub === 'strecke' && Object.hasOwn(pickers, id)) return switchMap(id, i);
    if (id === 'beammp' && ['kick', 'nachricht'].includes(sub)) { // only the allowed ones; kick checks that the name is online
      if (!allowed(i)) return deny('Das darfst du nicht.');
      if (!status(id)?.running) return deny(`${label(id)} läuft nicht.`);
      const v = String((sub === 'kick' ? i.options?.spieler : i.options?.text) || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 120);
      if (!v) return deny('Das habe ich nicht verstanden.');
      const c = capped(); if (c) return c;
      log(`[Panel] Discord-Bot: ${i.user.id} beammp ${sub} ${v}`);
      try { await (sub === 'kick' ? bm.kick(v) : bm.say(v)); } catch (e) { return deny(`Das hat nicht geklappt: ${clean(e.message, 120)}`); }
      return say(sub === 'kick' ? `${clean(v)} wird rausgeworfen.` : 'Nachricht gesendet.');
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
    if (['backup', 'whitelist'].includes(sub)) { // Minecraft: only the allowed ones, names checked
      if (id !== 'minecraft') return deny('Unbekannter Befehl.');
      if (!allowed(i)) return deny('Das darfst du nicht.');
      const c = capped(); if (c) return c;
      try {
        if (sub === 'backup') { await mc.backup(); log(`[Panel] Discord-Bot: ${i.user.id} backup minecraft`); return say('Backup wird angelegt. Es erscheint im Panel unter „Backups“.'); }
        const o = i.options || {};
        if (!['add', 'remove'].includes(o.aktion) || !/^[A-Za-z0-9_]{3,16}$/.test(String(o.name))) return deny('Das habe ich nicht verstanden. Name: 3 bis 16 Zeichen, nur Buchstaben, Zahlen und _.');
        log(`[Panel] Discord-Bot: ${i.user.id} whitelist ${o.aktion} ${o.name}`);
        await mc.whitelist(o.aktion, o.name);
        return say(`${clean(o.name)} ${o.aktion === 'add' ? 'steht jetzt auf' : 'ist nicht mehr auf'} der Whitelist.`);
      } catch (e) { return deny(`Das hat nicht geklappt: ${clean(e.message, 120)}`); }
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
      if (only.length && !only.includes(i?.channel)) return deny('In diesem Kanal nehme ich keine Befehle an.'); if (i?.type === 'autocomplete') return mapChoices(i); return i?.type === 'button' ? await button(i) : await command(i || {}); }
    catch (e) { log(`[Panel] Discord-Bot: Fehler: ${e.message}`); return deny('Das hat nicht geklappt. Details stehen im Panel.'); }
  }
  return { handle, commands };
}

// connect/retry/stop. connect({ token, onInteraction, commands }) -> { destroy() } (discord-transport.js, or a fake in tests).
// Without discord.js (error.permanent) it does not retry; other failures retry at most once a minute.
function createService({ connect, getConfig = config, onInteraction, commands, onReady = () => {}, log = m => console.error(m), retryMs = 60e3 }) {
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
      try { onReady(); } catch {} // posting the overview must never break the connection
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
  function post(text, onSent) {
    const ch = getConfig().statusChannel;
    if (!ch || state !== 'bereit' || !conn?.send) return;
    Promise.resolve(conn.send(ch, text)).then(id => onSent?.(ch, id)).catch(e => log(`[Panel] Discord-Bot: Statusmeldung nicht gesendet: ${scrub(e)}`));
  }
  // direct access to the live connection for the overview and the free-games posts (null when not connected)
  const live = () => (state === 'bereit' && conn?.send ? conn : null);
  return {
    post, live, start: () => attempt(false), stop, status: () => ({ state, error }),
    reload: async () => { await stop(); return attempt(false); },
    test: async () => { await stop(); const s = await attempt(true), why = error; if (!getConfig().enabled) await stop(); return { ok: s === 'bereit', state: s, error: why }; }, // stop() clears error
  };
}

// What the bot remembers between restarts: the overview message (to replace it) and the free games already posted.
const botState = () => store.get().discordBotState || {};
const saveBotState = patch => store.save({ discordBotState: { ...botState(), ...patch } });
const sec = ms => Math.floor(ms / 1000);
const bytes = n => (n < 1e6 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1e6).toFixed(1)} MB`);

// A server message as a card like the overview: "MX Bikes: Server gestartet" becomes title and text, the colour shows the kind.
const STATUS_COLORS = { start: 0x3ba55d, stop: 0x747f8d, crash: 0xed4245, giveup: 0xed4245, join: 0x5865f2, update: 0xfaa61a, playit: 0xfaa61a };
function statusMessage(text, kind, now = Date.now()) {
  const at = text.indexOf(': ');
  return { embeds: [{ title: at > 0 ? text.slice(0, at) : 'Server-Status', description: (at > 0 ? text.slice(at + 2) : text).slice(0, 300),
    color: STATUS_COLORS[kind] ?? 0x747f8d, timestamp: new Date(now).toISOString() }] };
}

// "Server gestartet" and "Server gestoppt" disappear after two hours. Remembered in the state, so a panel restart does not leave them behind.
const EXPIRE_MS = 2 * 3600e3;
function createExpiry({ svc, now = Date.now, getState = botState, setState = saveBotState }) {
  let busy = false;
  const list = () => getState().expiring || [];
  const add = (channel, message) => { if (message) setState({ expiring: [...list(), { channel, message, at: now() }] }); };
  async function sweep() {
    const conn = svc.live();
    if (!conn?.remove || busy) return;
    busy = true;
    try {
      for (const m of list().filter(x => now() - x.at >= EXPIRE_MS)) {
        // a failed delete is tried again on the next sweep, unless the message is already gone (10008) or a day old
        const done = await conn.remove(m.channel, m.message).then(() => true, e => e?.code === 10008 || now() - m.at > 86400e3);
        if (done) setState({ expiring: list().filter(x => x.message !== m.message) });
      }
    } finally { busy = false; }
  }
  return { add, sweep };
}

// Hourly overview of all servers in the status channel: the new one is sent first, then the old one is deleted.
// shortcut: one message per hour, nothing in between; "Panel aus" is written on a clean shutdown only (a crash cannot write anything).
function createOverview({ svc, getConfig = config, games, status, now = Date.now, log = m => console.error(m), getState = botState, setState = saveBotState }) {
  let busy = false;
  const embed = () => ({
    title: 'Server-Status', color: 0x3ba55d,
    description: `Aktualisiert <t:${sec(now())}:R>`,
    fields: Object.keys(games).map(id => {
      const s = status(id) || {};
      return { name: games[id].name, value: s.running ? `läuft seit ${span(now() - (s.since || now()))}${s.players != null ? `, ${s.players} Fahrer` : ''}` : 'gestoppt' };
    }),
    footer: { text: 'Panel läuft' },
  });
  async function post() {
    const ch = getConfig().statusChannel, conn = svc.live();
    if (!ch || !conn || busy) return;
    busy = true;
    try {
      const old = getState().overview;
      const id = await conn.send(ch, { embeds: [embed()] });
      setState({ overview: { channel: ch, message: id } });
      if (old?.message && conn.remove) await conn.remove(old.channel, old.message).catch(() => {}); // already gone is fine
    } catch (e) { log(`[Panel] Discord-Bot: Übersicht nicht gesendet: ${String(e.message).slice(0, 200)}`); }
    finally { busy = false; }
  }
  // clean shutdown: the last overview says the panel is off (the next start replaces it)
  async function goodbye(why = 'Panel aus') {
    const cur = getState().overview, conn = svc.live();
    if (!cur?.message || !conn?.edit) return;
    const e = { title: 'Server-Status', color: 0xed4245, description: `${why} seit <t:${sec(now())}:R>`, footer: { text: why } };
    await Promise.race([conn.edit(cur.channel, cur.message, { embeds: [e] }), new Promise(r => setTimeout(r, 3000))]).catch(() => {});
  }
  return { post, goodbye, embed };
}

// The card in the join channel. Code blocks give a copy button in Discord; steam:// links are not clickable there,
// so MX Bikes gets the Steam launch option instead.
const CARD = { mxbikes: ['🏍️', 0xe8590c], minecraft: ['⛏️', 0x3ba55d], assetto: ['🏎️', 0xd63031], beammp: ['🚗', 0x3b82f6] };
function joinCard(id, name, { address = '', link = '', note = '', file = false } = {}, since = 0) {
  const [icon, color] = CARD[id] || ['🎮', 0x5865f2];
  const box = v => '```\n' + String(v).replace(/`/g, '') + '\n```';
  const field = (title, value, inline = false) => ({ name: title, value, inline });
  const at = address.lastIndexOf(':');
  const fields = [], how = [];
  if (!address) how.push('Eine öffentliche Adresse kennt das Panel nicht.');
  else if (id === 'beammp') {
    fields.push(field('IP', box(address.slice(0, at)), true), field('Port', box(address.slice(at + 1)), true));
    how.push('BeamMP öffnen → **Direct Connect** → IP und Port eintragen. Mods lädt BeamMP selbst.');
  } else {
    fields.push(field('Adresse', box(address)));
    if (id === 'minecraft') how.push('**Mehrspieler → Server hinzufügen** → Adresse einfügen.');
    if (id === 'assetto') how.push(link ? `**[▶ Mit Content Manager beitreten](${link})**` : 'In Content Manager unter **Online → Server hinzufügen** eintragen.');
    if (id === 'mxbikes') {
      const direct = String(link).match(/-directconnect%20([\d.]+:\d+)/)?.[1];
      // Discord does not make steam:// clickable: to copy into the browser or Windows+R
      if (direct) fields.push(field('Beitritts-Link: kopieren, im Browser einfügen, Enter (MX Bikes vorher schließen)', box(link)));
      if (direct) fields.push(field('Steam → MX Bikes → Eigenschaften → Startoptionen', box(`-directconnect ${direct}`)));
      else how.push('Den Startbefehl für Steam kann das Panel gerade nicht erstellen. Es gibt ihn nur ohne Beitrittspasswort.');
    }
  }
  // a note means ZeroTier, a LAN: the game may list the server by itself
  if (note) how.unshift(`**${note}**`, `In der Serverliste unter **Race** → **Local**: MX Bikes mit der Datei **ZeroTier-Vorrang.bat** ${file ? 'unten' : 'aus dem Panel'} starten (Windows fragt nach Admin-Rechten).`);
  if (since) how.push(`Gestartet <t:${sec(since)}:R>`);
  return { title: `${icon}  ${name} ist online`, color, description: how.join('\n'), fields, footer: { text: '🟢 Online' } };
}
const offCard = (id, name, now = Date.now()) => ({ title: `${(CARD[id] || ['🎮'])[0]}  ${name} ist gerade aus`, color: 0x747f8d, description: `Seit <t:${sec(now)}:R>`, footer: { text: '⚫ Offline' } });

// Content Manager's "Server hinzufügen" wants Assetto's HTTP port, not the game port.
const cardAddress = (id, g, address) => id === 'assetto' ? address.replace(/:\d+$/, `:${g.routerPorts()[2].port}`) : address;

// One message per game in the join channel: how to get onto the server. A new start replaces that game's message
// only; after a stop it says "gerade aus", so nobody tries a dead address. address(id) never holds a password.
function createJoinPosts({ svc, getConfig = config, games, status, address, log = m => console.error(m), getState = botState, setState = saveBotState }) {
  let chain = Promise.resolve(); // start and stop can follow each other faster than Discord answers
  const posts = () => getState().joinPosts || {};
  const put = (id, post) => setState({ joinPosts: { ...posts(), [id]: post } });
  // gone already (10008) is fine; anything else (usually a missing right) has to show in the log
  let logged = ''; // the 5-minute sync would repeat a lasting error (rights, deleted channel) and push everything else out of the log
  const once = m => { if (m !== logged) log(logged = m); };
  const gone = e => e?.code === 10008 || e?.code === 10003; // message or channel deleted
  const failed = e => { if (!gone(e)) once(`[Panel] Discord-Bot: alte Beitritts-Nachricht nicht geändert (fehlt „Nachrichtenverlauf lesen“?): ${String(e?.message || e).slice(0, 200)}`); };
  const off = async (id, conn, title, extra) => {
    const cur = posts()[id];
    if (!cur?.up) return;
    const card = offCard(id, games[id].name);
    if (title) card.title = title;
    const done = await conn.edit(cur.channel, cur.message, { content: '', embeds: [card], attachments: [] }) // content: '' clears an old text message
      .then(() => !(logged = ''), e => { failed(e); return gone(e); }); // else the card still says "online": try again later
    if (done) put(id, { ...cur, up: false, ...extra });
  };
  async function update(id) {
    const ch = getConfig().joinChannel, conn = svc.live(), cur = posts()[id];
    if (!conn) return;
    const s = status(id) || {};
    if (!s.running) return off(id, conn); // also with the channel cleared meanwhile: the old card must not stay "online"
    if (!ch) return;
    const posted = cur?.channel === ch && cur.since === s.since; // this start is posted (a stopping game still counts as running)
    if (posted && (!cur.up || !conn.edit)) return;
    const info = await Promise.resolve(address(id)).catch(() => null);
    const shown = info?.address ? `${info.address} ${info.link || ''}` : '';
    // Over ZeroTier the card carries the file for „Race“ → „Local“. Without „Dateien anhängen“ the card goes out without it.
    const deliver = async (post, edit) => {
      const payload = file => ({ ...(edit ? { content: '', attachments: [] } : {}), embeds: [joinCard(id, games[id].name, { ...info, file }, s.since)],
        ...(file ? { files: [{ attachment: Buffer.from(require('./zerotier').bat()), name: require('./zerotier').BAT_NAME }] } : {}) });
      const file = info?.way === 'zerotier' && !!info.address;
      try { return await post(payload(file)); } catch (e) {
        if (!file || e?.code !== 50013) throw e;
        once('[Panel] Discord-Bot: ZeroTier-Datei nicht angehängt, dem Bot fehlt im Beitritts-Kanal „Dateien anhängen“');
        return post(payload(false));
      }
    };
    if (posted) { // the address can appear or change while the server runs; a failed lookup keeps the card
      if (!info || (info.failed && (!cur.way || cur.way === info.way))) return; // another way without an address: the old one is dead
      if (shown === cur.shown || (!info.link && cur.shown?.startsWith(`${info.address} `))) return;
      await deliver(p => conn.edit(ch, cur.message, p), true).then(() => { logged = ''; put(id, { ...cur, shown, way: info.way }); }, failed);
      return;
    }
    const message = await deliver(p => conn.send(ch, p), false);
    logged = '';
    put(id, { channel: ch, message, up: true, since: s.since, shown, way: info?.way });
    if (cur?.message && conn.remove) await conn.remove(cur.channel, cur.message).catch(failed);
  }
  const queue = fn => (chain = chain.then(fn).catch(e => once(`[Panel] Discord-Bot: Beitritts-Nachricht nicht gesendet: ${String(e.message).slice(0, 200)}`)));
  const sync = id => queue(() => update(id));
  const syncAll = () => Promise.all(Object.keys(games).map(sync));
  // botOff: only the bot goes, servers may keep running: since is dropped, so the next connect posts them again
  const goodbye = botOff => queue(async () => { const conn = svc.live(); if (conn) for (const id of Object.keys(games)) await off(id, conn, botOff && `${games[id].name}: Discord-Bot ist aus`, botOff && { since: null }); });
  return { sync, syncAll, goodbye };
}

// Free games (Epic, Steam) into their own channel: only what was not posted before.
function createFreeGames({ svc, getConfig = config, current, now = Date.now, log = m => console.error(m), getState = botState, setState = saveBotState }) {
  let busy = false;
  const embed = g => ({
    title: clean(g.title, 100), url: g.url, color: g.store === 'Epic' ? 0x2f2f2f : 0x1b2838,
    description: `${g.store}${g.regular ? ` · sonst ${g.regular}` : ''}\nGratis${g.endsAt ? ` bis <t:${sec(g.endsAt)}:f> (<t:${sec(g.endsAt)}:R>)` : ''}`,
    ...(g.image ? { image: { url: g.image } } : {}),
  });
  async function poll() {
    const ch = getConfig().freeGamesChannel, conn = svc.live();
    if (!ch || !conn || busy) return;
    busy = true;
    try {
      const { games } = await current();
      const seen = new Set(getState().freeSeen || []);
      const fresh = games.filter(g => !seen.has(g.key) && (!g.endsAt || g.endsAt > now()));
      for (const g of fresh.slice(0, 10)) {
        try { // one post Discord refuses must not hold back the others
          await conn.send(ch, { embeds: [embed(g)] });
          seen.add(g.key);
          setState({ freeSeen: [...seen].slice(-200) });
        } catch (e) { log(`[Panel] Discord-Bot: Gratisspiel nicht gesendet: ${String(e.message).slice(0, 200)}`); }
      }
    } catch (e) { log(`[Panel] Discord-Bot: Gratisspiele nicht gesendet: ${String(e.message).slice(0, 200)}`); }
    finally { busy = false; }
  }
  return { poll, embed };
}

// Race results into the results channel, backups into the backup channel (empty = results channel). Events that happen while the bot is not connected are not posted afterwards.
// Dedupe: the daily backup retries every 10 minutes, so the same failure goes out once per game per day; a warning goes out when it starts, not again after every restart.
const lapTime = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
function createReports({ svc, getConfig = config, now = Date.now, log = m => console.error(m), getState = botState, setState = saveBotState }) {
  const send = async (payload, isBackup) => {
    const c = getConfig(), ch = (isBackup && c.backupChannel) || c.resultsChannel, conn = svc.live();
    if (!ch || !conn) return false;
    try { await conn.send(ch, payload); return true; } catch (e) { log(`[Panel] Discord-Bot: Ergebnis nicht gesendet: ${String(e.message).slice(0, 200)}`); return false; }
  };
  const REASON = { auto: 'automatisch', manuell: 'im Panel', discord: 'per Discord' };
  async function backup(e) {
    const st = getState(), day = new Date(now()).toDateString(), who = clean(e.label || e.game, 40);
    if (e.kind === 'ok' || e.kind === 'warn') {
      const key = `${e.game}:${e.key}`, warned = new Set(st.backupWarned || []);
      if (e.kind === 'ok') { if (warned.delete(key)) setState({ backupWarned: [...warned] }); return; }
      if (warned.has(key)) return;
      // remembered only after it was really posted: at panel start the bot is not connected yet
      if (await send({ embeds: [{ title: `Backup-Warnung: ${who}`, color: 0xfaa61a, description: clean(e.text, 300) }] }, true)) setState({ backupWarned: [...new Set([...(getState().backupWarned || []), key])] }); // read again after the await
      return;
    }
    const days = { ...(st.backupFailDay || {}) };
    const autoFail = e.kind === 'failed' && e.reason === 'auto';
    if (autoFail && days[e.game] === day) return;
    const embed = { title: `Backup: ${who}`, color: 0x3ba55d, timestamp: new Date(now()).toISOString() };
    if (e.kind === 'created') Object.assign(embed, { description: `${clean(e.name, 80)} (${bytes(e.size)}), ${REASON[e.reason] || clean(e.reason, 30)}` });
    else if (e.kind === 'failed') Object.assign(embed, { color: 0xed4245, title: `Backup fehlgeschlagen: ${who}`, description: `${e.reason ? clean(e.reason, 60) + ': ' : ''}${clean(e.error, 250)}` });
    else if (e.kind === 'restored') Object.assign(embed, { color: 0xfaa61a, title: `Wiederhergestellt: ${who}`, description: `${clean(e.name, 80)}${e.safety ? `. Der Stand davor ist als ${clean(e.safety, 80)} gesichert.` : ''}` });
    else if (e.kind === 'removed') Object.assign(embed, { color: 0x747f8d, title: `Backup gelöscht: ${who}`, description: clean(e.name, 80) });
    else return;
    const files = e.attachment?.text ? [{ attachment: Buffer.from(e.attachment.text, 'utf8'), name: e.attachment.name }] : undefined;
    if (files) embed.footer = { text: 'Passwörter und Schlüssel in der Datei sind geschwärzt' };
    if (await send({ embeds: [embed], ...(files ? { files } : {}) }, true) && autoFail) setState({ backupFailDay: { ...getState().backupFailDay, [e.game]: day } });
  }
  // r: { event, session, riders: [{ num, name, laps, best, lastLapAt }] } from the live timing; ordered by laps and finish time in a race, by best lap otherwise
  async function race(label, r) {
    const raceLike = /race|rennen|moto|main/i.test(r.session?.name || '');
    const rows = [...(r.riders || [])].filter(x => x.laps > 0)
      .sort((a, b) => raceLike ? b.laps - a.laps || a.lastLapAt - b.lastLapAt : (a.best || Infinity) - (b.best || Infinity) || b.laps - a.laps).slice(0, 10);
    if (!rows.length) return;
    const d = rows.map((x, n) => `${n + 1}. ${clean(x.name, 40)} (#${clean(x.num, 5)}): ${x.laps} Runden${x.best ? `, beste ${lapTime(x.best)}` : ''}`).join('\n');
    await send({ embeds: [{ title: `Ergebnis ${clean(label, 40)}: ${clean(r.session?.name || 'Session', 40)}`, color: 0x5865f2, description: d, footer: { text: [r.event?.track, r.event?.name].filter(Boolean).map(t => clean(t, 40)).join(' · ') || 'Live-Timing' }, timestamp: new Date(now()).toISOString() }] });
  }
  // „Problem melden“: the logs as a file into the backup channel. Unlike the reports above, a failure is told to the one who clicked.
  async function problem(label, text) {
    const c = getConfig(), ch = c.backupChannel || c.resultsChannel, conn = svc.live();
    if (!conn) throw new Error('Der Discord-Bot ist nicht verbunden. Richte ihn weiter unten unter „Discord-Bot“ ein.');
    if (!ch) throw new Error('Kein Kanal eingetragen. Trag unter „Discord-Bot“ die Kanal-ID für Backup-Meldungen ein und speichere.');
    const name = `panel-logs-${new Date(now()).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`;
    try {
      await conn.send(ch, {
        embeds: [{ title: `Problem gemeldet: ${clean(label, 40)}`, color: 0xfaa61a, timestamp: new Date(now()).toISOString(), footer: { text: 'Passwörter und Schlüssel in der Datei sind geschwärzt' } }],
        files: [{ attachment: Buffer.from(text, 'utf8'), name }],
      });
    } catch (e) { throw new Error(`Discord hat die Datei nicht angenommen: ${String(e.message).slice(0, 200)}. Der Bot braucht in dem Kanal „Nachrichten senden“, „Links einbetten“ und „Dateien anhängen“.`); }
  }
  return { backup, race, problem };
}

const view = (svc, installed) => {
  const c = config(), s = svc.status();
  return { enabled: c.enabled, tokenSet: !!c.token, tokenHint: c.token ? '…' + c.token.slice(-4) : '', allowedUsers: c.allowedUsers, allowedRoles: c.allowedRoles, statusPublic: c.statusPublic, statusChannel: c.statusChannel, commandChannels: c.commandChannels, freeGamesChannel: c.freeGamesChannel, resultsChannel: c.resultsChannel, backupChannel: c.backupChannel, joinChannel: c.joinChannel, installed: installed(), state: s.state, error: s.error };
};

// Called by index.js unless MXB_DISCORD_BOT=0. Registers routes (after auth), starts the bot if enabled + token set.
function wire(app, { wrap, GAMES, startGame, transport = require('./discord-transport'), notifier = require('./notify').notifier }) {
  const games = Object.fromEntries(Object.values(GAMES).map(g => [g.id, { name: g.name }]));
  const status = id => {
    const g = GAMES[id], s = g.proc.status(), live = id === 'mxbikes' && s.running ? g.liveState?.() : null;
    const riders = live?.connected ? Object.values(live.riders).filter(r => !/^#\d+$/.test(r.name)).map(r => `${r.name} (#${r.num})`) : null;
    return { running: !!s.running, since: s.since, players: riders ? riders.length : null, riders, unknown: id === 'mxbikes' && !!s.running && !riders };
  };
  const adminCmd = (action, v) => ({ session: `!start ${v}`, kick: `!kick #${v}`, message: v })[action];
  const fg = require('./freegames');
  // the router's public address, when the port is forwarded there by UPnP (Linux only, like the connection check).
  // '': there is none. null: the router could not be asked.
  const routerAddress = async g => {
    if (process.platform === 'win32') return '';
    const p = g.routerPorts()[0];
    const r = await require('./upnp').checkPort(p.port, undefined, p.proto.toUpperCase()).catch(() => null);
    if (!r?.external) return null;
    return r.mapped && !r.cgnat ? `${r.external}:${p.port}` : '';
  };
  const zerotier = require('./zerotier');
  const partsOf = async (id, viaRouter) => { // never the password
    const g = GAMES[id], info = require('./playit').gameInfo(id), zt = id === 'mxbikes' && zerotier.picked(); // then never the router's address
    const way = info.on ? 'playit' : zt ? 'zerotier' : 'router';
    const a = info.on ? (info.ports?.game || Object.values(info.ports || {})[0])?.address : (zt ? zerotier.address() : viaRouter ? await routerAddress(g) : '');
    if (!a) return { way, address: '', failed: a === null };
    const link = id === 'assetto' ? await g.joinLink?.(a).catch(() => '') : id === 'mxbikes' ? await g.joinUrl?.(a).catch(() => '') : '';
    return { way, address: cardAddress(id, g, a), link: link || '', note: zt && !info.on ? 'Nur mit ZeroTier' : '' };
  };
  const addressOf = async id => {
    const p = await partsOf(id, true);
    return p?.address ? `${GAMES[id].name}: ${p.address}${p.note ? ` (${p.note})` : ''}${p.link ? `\n<${p.link}>` : ''}` : null;
  };
  const panelInfo = async () => {
    const os = require('os');
    let disk = '';
    try { const st = require('fs').statfsSync(require('./store').paths.data); disk = `, Platte frei: ${(st.bavail * st.bsize / 1e9).toFixed(1)} GB`; } catch {} // not supported everywhere
    const load = os.loadavg()[0];
    return `Panel läuft seit ${span(process.uptime() * 1000)}. RAM frei: ${(os.freemem() / 1e9).toFixed(1)} von ${(os.totalmem() / 1e9).toFixed(1)} GB${process.platform === 'win32' ? '' : `, Last: ${load.toFixed(2)}`}${disk}`;
  };
  const bot = createBot({ games, startGame, stopGame: async id => GAMES[id].stop(), status, admin: (action, v) => GAMES.mxbikes.command(adminCmd(action, v)),
    address: addressOf, panel: panelInfo, gratis: () => fg.current(),
    backup: { list: id => GAMES[id].backups.list(), create: id => GAMES[id].backups.create('discord') },
    mc: { backup: () => GAMES.minecraft.backups.create('discord'), whitelist: (act, name) => GAMES.minecraft.admin.action(`whitelist-${act}`, name) },
    bm: { kick: name => GAMES.beammp.admin.action('kick', name), say: text => GAMES.beammp.command(`say ${text}`),
      maps: () => GAMES.beammp.settingsFields().find(f => f.key === 'map'), setMap: map => GAMES.beammp.saveSettings({ map }) },
    mx: { maps: () => GAMES.mxbikes.trackList(), setMap: name => GAMES.mxbikes.setTrack(name) },
    players: async id => { const l = await GAMES[id].players?.(); return Array.isArray(l) ? l.map(p => p.name || String(p)) : null; },
    laps: async id => GAMES[id].laps?.list().best || null, pings: () => GAMES.assetto.pings() });
  let overview, free, expiry, joins;
  const svc = createService({ connect: transport.connect, onInteraction: bot.handle, commands: bot.commands(), onReady: () => { overview?.post(); joins?.syncAll(); expiry?.sweep().catch(() => {}); setTimeout(() => free?.poll(), 20e3).unref(); } });
  overview = createOverview({ svc, games, status });
  expiry = createExpiry({ svc });
  joins = createJoinPosts({ svc, games, status: id => GAMES[id].proc.status(), address: id => partsOf(id, true) });
  for (const id of Object.keys(games)) GAMES[id].proc.events.on('status', () => joins.sync(id));
  free = createFreeGames({ svc, current: () => fg.current() });
  const reports = createReports({ svc });
  require('./backups').events.on('backup', e => reports.backup(e).catch(() => {})); // posts report their own failures
  GAMES.mxbikes?.proc.events.on('result', r => reports.race('MX Bikes', r).catch(() => {}));
  setInterval(() => overview.post(), 3600e3).unref();
  setInterval(() => expiry.sweep().catch(() => {}), 5 * 60e3).unref();
  setInterval(() => free.poll(), 3 * 3600e3).unref();
  setInterval(() => joins.syncAll(), 5 * 60e3).unref(); // address changed (playit, router) or an edit failed
  // the posted cards say goodbye, while still connected. Together: the panel waits 4 s at most.
  const farewell = botOff => Promise.race([Promise.all([overview.goodbye(botOff ? 'Bot aus' : undefined), joins.goodbye(botOff)]), new Promise(r => setTimeout(r, 3000).unref())]);
  svc.shutdown = async () => { await farewell(); await svc.stop(); };
  const installed = () => transport.installed();
  notifier.listen((text, kind) => svc.post(statusMessage(text, kind), ['start', 'stop'].includes(kind) ? expiry.add : undefined),
    () => !!svc.live() && !!config().statusChannel); // the same events as the webhook (Einstellungen → Benachrichtigungen decides which)
  app.get('/api/discord-bot', wrap(() => view(svc, installed)));
  app.post('/api/discord-bot', wrap(async req => {
    const before = config();
    save(req.body || {});
    const c = config();
    if (c.enabled !== before.enabled || c.token !== before.token) {
      if (svc.live()) await farewell(true).catch(() => {}); // the old connection, before it goes
      svc.reload().catch(() => {}); // reload reports its own failure
    }
    else if (c.joinChannel !== before.joinChannel) joins.syncAll(); // running servers appear at once
    return view(svc, installed);
  }));
  app.post('/api/discord-bot/test', wrap(() => svc.test()));
  app.post('/api/logs/report', wrap(async req => {
    const id = String(req.body?.game || '');
    if (id && !Object.hasOwn(GAMES, id)) throw new Error('Unbekanntes Spiel');
    const text = logs.report({ version: require('../package.json').version, games: id ? { [id]: GAMES[id] } : GAMES });
    await reports.problem(id ? GAMES[id].name : 'alle Spiele', text);
    return { ok: true };
  }));
  svc.start().catch(() => {}); // start reports its own failure
  return svc;
}

module.exports = { statusMessage, SNOWFLAKE, validToken, config, save, createBot, createService, createOverview, createExpiry, createFreeGames, createJoinPosts, joinCard, cardAddress, createReports, view, wire };
