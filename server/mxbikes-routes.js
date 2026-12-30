// MX Bikes pages: one-click setup, game files, server config, admin, profiles, results, mods (mxb-mods.com).
// Start/stop/reach/check/autostart are shared with the other games (games-routes.js).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { publicMessage } = require('./security');
const ini = require('./ini');
const files = require('./files');
const mxb = require('./mxbmods');
const modsources = require('./modsources');
const playit = require('./playit');
const upnp = require('./upnp');
const { download } = require('./download');
const { installGame } = require('./gameinstall');
const game = require('./games/mxbikes');
// form fields with a "Standard" choice (public/index.html): empty removes the key instead of writing `key =`
const DEFAULT_WHEN_EMPTY = new Set(['weather.conditions', 'weather.track_conditions', 'race.race_length_format', 'race.open_practice', 'weather.temperature', 'race.practice_length', 'race.restart_delay', 'connection.maxclient',
  'weather.wind_direction', 'weather.wind_speed', 'deformation.scale', 'race.race_extralaps', 'race.quick_race', 'race.format', 'race.sighting_lap',
  'race.prequalify_length', 'race.qualifypractice_length', 'race.warmup_length', 'hardcore.limited_tyre_sets', 'hardcore.overjump_crash', 'reset.type', 'reset.time']);

module.exports = function mxbikesRoutes(app, { wrap, sendJson, receive, broadcast, job, jobs, startGame, makeReachable }) {
  game.proc.events.on('log', l => broadcast('log', l));
  game.proc.events.on('status', s => broadcast('status', s));
  // Live timing can send many packets per second; the browser gets at most one update per second.
  let liveTimer = null;
  game.proc.events.on('live', () => {
    liveTimer ??= setTimeout(() => { liveTimer = null; broadcast('live', game.liveState()); }, 1000);
  });

  // ---------- Setup ----------
  app.get('/api/setup', wrap(() => game.checks()));
  app.post('/api/setup/wine', wrap(() => game.prepareWine()));

  let gameBusy = false;
  async function withGameLock(fn) {
    if (game.proc.status().running) throw new Error('Erst den Server stoppen');
    if (gameBusy) throw new Error('Die Spieldateien werden gerade schon geladen');
    gameBusy = true;
    game.setBusy('Die Spieldateien werden gerade ersetzt');
    try { return await fn(); }
    finally { gameBusy = false; game.setBusy(''); }
  }

  // An upload that stops sending (browser closed, Wi-Fi gone) is cut after 2 minutes, so the lock is freed.
  const idleUpload = req => req.setTimeout(120e3, () => req.destroy());

  app.put('/api/upload/game', wrap(req => withGameLock(async () => {
    idleUpload(req);
    const zip = await receive(req, req.query.name || 'game.zip', 8e9);
    req.setTimeout(0); // unpacking sends nothing for minutes: the answer must still arrive
    try { return await installGameFolder(dest => files.extract(zip, dest)); }
    finally { fs.rmSync(path.dirname(zip), { recursive: true, force: true }); }
  })));

  // fill(dest) puts the game into a fresh folder; it only replaces the current one if mxbikes.exe is in it.
  // Mods, server config and race results move over from the old folder. Runs inside withGameLock.
  async function installGameFolder(fill) {
    const base = store.paths.defaultGameDir, fresh = base + '-neu';
    const keep = () => ['mods', store.get().configFile, game.RESULTS_DIR];
    const recovered = files.recoverGameSwap(base, keep());
    if (recovered) store.save({ gameDir: recovered });
    fs.rmSync(fresh, { recursive: true, force: true });
    try { await fill(fresh); } catch (e) { fs.rmSync(fresh, { recursive: true, force: true }); throw e; }
    if (!files.findExe(fresh)) { fs.rmSync(fresh, { recursive: true, force: true }); throw new Error('Keine mxbikes.exe gefunden. Pack den ganzen MX-Bikes-Ordner als ZIP.'); }
    store.save({ gameDir: files.swapGameFolder(base, fresh, store.get().gameDir, keep()) });
    fs.mkdirSync(store.paths.modsDir(), { recursive: true });
    game.linkDocumentsMods();
    game.configureGame();
    return { gameDir: store.get().gameDir };
  }

  // A game swap cut off by a crash or restart (game-alt, game-neu left over): finish it now, so the panel does not
  // wake up without its game and keep 2 x 2.4 GB on the disk.
  try {
    const base = store.paths.defaultGameDir;
    const recovered = files.recoverGameSwap(base, ['mods', store.get().configFile, game.RESULTS_DIR]);
    if (recovered) { store.save({ gameDir: recovered }); game.proc.push('[Panel] Ein unterbrochener Austausch der Spieldateien wurde abgeschlossen.'); }
    fs.rmSync(base + '-neu', { recursive: true, force: true });
    fs.rmSync(base + '-neu.zip', { force: true });
  } catch (e) { game.proc.push(`[Panel] Aufräumen nach unterbrochenem Austausch fehlgeschlagen: ${e.message}`); }

  // ---------- Server config ----------
  function readConfig() {
    const p = store.paths.configPath();
    if (!p) throw new Error('Erst die Spieldateien hochladen');
    return fs.existsSync(p) ? ini.readFile(p) : ini.defaultConfig();
  }
  const writeConfig = cfg => ini.writeFile(store.paths.configPath(), cfg);

  app.get('/api/config', wrap(() => {
    const cfg = readConfig();
    return { sections: cfg, raw: ini.serialize(cfg), gamePort: store.get().gamePort };
  }));

  // body: { values: { "section.key": value }, gamePort? } or { raw: "..." }
  app.post('/api/config', wrap(req => {
    const { values, raw, gamePort } = req.body || {};
    let cfg;
    if (typeof raw === 'string') {
      cfg = ini.parse(raw);
      // an empty or cut-off text would replace the whole config
      if (!['event', 'connection'].every(n => cfg.some(sec => sec.name.toLowerCase() === n))) throw new Error('Im Text fehlt [event] oder [connection]. Nichts gespeichert.');
    } else {
      cfg = readConfig();
      for (const [k, v] of Object.entries(values || {})) {
        const [section, key] = k.split('.');
        if (!section || !key) continue;
        // "Standard" in the form means: leave the key out so the game uses its own default
        if (String(v) === '' && DEFAULT_WHEN_EMPTY.has(k.toLowerCase())) ini.remove(cfg, section, new RegExp(`^${key}$`, 'i'));
        else ini.set(cfg, section, key, String(v).replace(/[\r\n]/g, ' '));
      }
    }
    if (gamePort !== undefined) {
      const port = Number(gamePort);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port muss zwischen 1024 und 65535 liegen');
      if (port === (Number(process.env.PORT) || store.get().panelPort)) throw new Error(`Port ${port} nutzt das Panel selbst für diese Seite. Nimm einen anderen, zum Beispiel 54210.`);
      if (port === game.LIVE_PORT || port === game.ADMIN_PORT) throw new Error(`Port ${port} nutzt das Panel selbst (Live-Timing und Remote-Admin). Nimm einen anderen, zum Beispiel 54210.`);
      if (port !== store.get().gamePort) {
        if (store.get().routerPort != null) throw new Error('Der Port kommt gerade von playit.gg. Stell unter „Erreichbarkeit“ auf den Router um, dann kannst du ihn ändern.'); // the old own port would come back when playit is switched off
        store.save({ gamePort: port });
        writeConfig(cfg);
        return { restart: game.proc.status().running }; // the running server keeps its old port until a restart
      }
    }
    writeConfig(cfg);
  }));

  // ---------- Server control ----------
  // every stop (page, Discord bot, schedule) ends in proc.stop: counted, so a waiting restart notices it
  let stops = 0;
  const procStop = game.proc.stop;
  game.proc.stop = opts => { stops++; return procStop(opts); };
  app.post('/api/server/start', wrap(() => startGame('mxbikes')));
  app.post('/api/server/stop', wrap(() => game.stop()));
  // used by "Jetzt fahren": the server reads its track only at the start
  app.post('/api/server/restart', wrap(async () => {
    if (!game.proc.status().running) return { restarted: false };
    game.stop();
    const before = stops;
    for (let i = 0; i < 100 && game.proc.status().running; i++) await new Promise(r => setTimeout(r, 200));
    if (game.proc.status().running) throw new Error('Der Server ließ sich nicht stoppen. Schau in die Konsole unter „Server“.');
    if (stops !== before) throw new Error('Start abgebrochen, weil Stopp gedrückt wurde');
    await startGame('mxbikes');
    return { restarted: true };
  }));
  app.post('/api/server/command', wrap(req => game.command(String(req.body?.text || '').replace(/[\r\n]/g, ' ').slice(0, 200))));

  // Admin buttons, mapped to the documented chat commands.
  const SESSIONS = ['practice', 'pre-qualify', 'qualifypractice', 'qualify', 'warmup', 'race1', 'race2'];
  app.post('/api/admin', wrap(async req => {
    const { action, rider, session, text } = req.body || {};
    const target = /^\d{1,4}$/.test(String(rider)) ? `#${rider}` : null;
    const cmds = {
      restart: '!restart',
      trackreset: '!track reset',
      kick: target && `!kick ${target}`,
      ban: target && `!eject ${target}`,
      session: SESSIONS.includes(session) && `!start ${session}`,
      makeadmin: target && `!admin ${target}`,
      message: typeof text === 'string' && text.trim() && text.replace(/[\r\n]/g, ' ').slice(0, 120),
    };
    const cmd = Object.hasOwn(cmds, action) ? cmds[action] : null; // "constructor" must not find a function
    if (action === 'message' && cmd && cmd.trim().startsWith('!')) throw new Error('Befehle mit „!“ gehören in die Konsole unter „Server“');
    if (!cmd) throw new Error(action === 'message' ? 'Bitte eine Nachricht eingeben' : 'Unbekannte Aktion');
    // After a session command the live timing shows whether the server really switched (it confirms commands it does not carry out).
    const seen = () => { const x = game.liveState()?.session; return x ? `${x.name}/${x.state}` : null; };
    const before = action === 'session' ? seen() : null;
    const who = action === 'makeadmin' ? game.liveState()?.riders[rider] : null; // before the wait: the number may change hands
    const via = await game.command(cmd);
    if (who?.guid) store.save({ mxAdmins: { ...store.get().mxAdmins, [who.guid]: who.name } });
    if (action !== 'session') return { via, saved: !!who?.guid };
    if (before === null) return { via, changed: null }; // no live data: nothing to compare with
    for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 400)); if (seen() !== before) return { via, changed: true }; }
    return { via, changed: false };
  }));

  app.get('/api/admins', wrap(() => Object.entries(store.get().mxAdmins || {}).map(([guid, name]) => ({ guid, name }))));
  app.delete('/api/admins', wrap(req => {
    const { [String(req.query.guid)]: gone, ...rest } = store.get().mxAdmins || {};
    store.save({ mxAdmins: rest });
  }));

  // ---------- Profiles (saved copies of the server config) ----------
  const profilesDir = path.join(store.paths.data, 'profiles');
  fs.mkdirSync(profilesDir, { recursive: true });
  const profilePath = name => {
    const n = String(name || '').trim();
    if (!/^[\w äöüÄÖÜß.-]{1,40}$/.test(n) || n.startsWith('.')) throw new Error('Name: 1–40 Zeichen, nur Buchstaben, Zahlen, Leerzeichen, Punkt und Bindestrich');
    return path.join(profilesDir, n + '.ini');
  };
  app.get('/api/profiles', wrap(() => fs.readdirSync(profilesDir).filter(f => f.endsWith('.ini')).map(f => f.slice(0, -4)).sort()));
  app.post('/api/profiles', wrap(req => ini.writeFile(profilePath(req.body?.name), readConfig())));
  app.post('/api/profiles/load', wrap(req => {
    const p = profilePath(req.body?.name);
    if (!fs.existsSync(p)) throw new Error('Profil nicht gefunden');
    writeConfig(ini.readFile(p));
  }));
  app.delete('/api/profiles', wrap(req => fs.rmSync(profilePath(req.query.name), { force: true })));


  // ---------- Results (HTML files the server exports after a race) ----------
  const resultsDir = () => store.get().gameDir && path.join(store.get().gameDir, game.RESULTS_DIR);
  app.get('/api/results', wrap(() => {
    const dir = resultsDir();
    if (!dir || !fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => /\.html?$/i.test(f))
      .map(f => ({ name: f, time: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.time - a.time).slice(0, 200);
  }));
  app.get('/api/results/file', (req, res) => {
    const name = String(req.query.name || '');
    const dir = resultsDir();
    if (!dir || name !== path.basename(name) || !/\.html?$/i.test(name) || !fs.existsSync(path.join(dir, name))) return res.status(404).end();
    // the file comes from the game server, so no scripts; shown in an iframe of the panel itself
    res.set({ 'Content-Security-Policy': "sandbox; frame-ancestors 'self'", 'X-Frame-Options': 'SAMEORIGIN' });
    res.sendFile(path.join(dir, name));
  });

  // ---------- Installed mods, rotation, allowed bikes ----------
  const modsDir = () => {
    const d = store.paths.modsDir();
    if (!d) throw new Error('Erst die Spieldateien hochladen');
    return d;
  };

  // Which mxb-mods page each installed file came from, so players can get the same mod.
  const sourcesFile = path.join(store.paths.data, 'sources.json');
  const readSources = () => { try { return JSON.parse(fs.readFileSync(sourcesFile, 'utf8')); } catch { return {}; } };

  function buildInstalled() {
    const cfg = readConfig();
    const allowed = (ini.get(cfg, 'event', 'allowed_bikes') || '').split('/').filter(Boolean);
    const src = readSources();
    const dirs = [];
    const { value: { tracks, bikes }, dirs: d1 } = files.watching(() => files.listInstalled(modsDir()));
    dirs.push(...d1);
    // The game's own tracks (no delete); a mod track with the same name wins.
    const stock = files.watching(() => files.stockScan(store.get().gameDir));
    dirs.push(...stock.dirs);
    // Nothing found in the game folder: offer PiBoSo's official names (the server finds them by full name).
    const fromFolder = stock.value.tracks.length > 0;
    const stockTracks = (fromFolder ? stock.value.tracks : files.STOCK_FALLBACK.map(name => ({ name, file: name, fallback: true })))
      .filter(s => !tracks.some(t => t.name === s.name));
    // Update check against the cached mxb-mods list (refreshed in the background by the route when stale).
    const posts = {};
    for (const kind of ['track', 'bike']) for (const p of mxb.cached(kind, store.paths.cache)) posts[p.link] = p;
    for (const m of [...tracks, ...bikes]) {
      const s = src[m.file] || {};
      const post = posts[s.link];
      Object.assign(m, {
        link: s.link || '',
        title: s.title || '',
        image: s.image || post?.image || '',
        update: !!(post?.modified && s.installedAt && new Date(post.modified + 'Z') > new Date(s.installedAt)),
        post: post || null,
      });
    }
    return { body: {
      tracks, bikes, stockTracks, stockSource: fromFolder ? 'folder' : 'fallback', stockFolder: stock.value.folder,
      trackPacks: modsources.groupPacks(tracks, src), bikePacks: modsources.groupPacks(bikes, src),
      rotation: ini.getRotation(cfg), allowedBikes: allowed, category: ini.get(cfg, 'event', 'category') || '',
    }, dirs };
  }

  // The answer is rebuilt only when something it is made of changed: sources.json, the config, a folder it listed
  // (mtime) or the cached mxb-mods lists. Repeats then cost a few
  // stat calls, are encoded once and answer 304. An mtime from the last 2 s is not trusted (coarse file system clocks).
  const mtimes = list => list.map(p => { try { return fs.statSync(p).mtimeMs; } catch { return null; } });
  let installedMemo = null;
  app.get('/api/installed', async (req, res) => {
    try {
      for (const kind of ['track', 'bike']) mxb.list(kind, store.paths.cache).catch(() => {}); // background refresh; the list falls back to the cache
      const m = installedMemo;
      if (m && m.gameDir === store.get().gameDir && m.config === store.paths.configPath() &&
        mtimes(m.watch).every((t, i) => t === m.stamp[i])) return await sendJson(req, res, m.body, true);
      const started = Date.now();
      const { body, dirs } = buildInstalled();
      const watch = [...new Set([sourcesFile, store.paths.configPath(), ...['track', 'bike'].map(k => path.join(store.paths.cache, `${k}s.json`)), ...dirs])];
      const stamp = mtimes(watch);
      installedMemo = stamp.every(t => t === null || t < started - 2000)
        ? { body, watch, stamp, gameDir: store.get().gameDir, config: store.paths.configPath() } : null;
      await sendJson(req, res, body, !!installedMemo);
    } catch (e) { res.status(400).json({ error: e.message }); }
  });


  // a list from the page: anything else would end in "map is not a function"
  const stringList = v => { if (v !== undefined && !Array.isArray(v)) throw new Error('Erwartet wird eine Liste'); return (v || []).map(String); };
  app.post('/api/rotation', wrap(req => {
    const tracks = stringList(req.body?.tracks);
    const cfg = readConfig();
    ini.setRotation(cfg, tracks);
    writeConfig(cfg);
  }));

  app.post('/api/bikes/allowed', wrap(req => {
    const cfg = readConfig();
    ini.set(cfg, 'event', 'allowed_bikes', stringList(req.body?.bikes).join('/'));
    if (req.body?.category !== undefined) ini.set(cfg, 'event', 'category', String(req.body.category));
    writeConfig(cfg);
  }));

  app.delete('/api/mods/:kind', wrap(req => {
    files.removeMod(modsDir(), req.params.kind, req.query.category, req.query.file, { paints: true });
    if (req.params.kind === 'track') dropFromRotation(String(req.query.file || '').replace(/\.pkz$/i, ''));
    forgetSources([String(req.query.file), String(req.query.file).replace(/\.pkz$/i, '')]);
  }));

  // A whole pack (all files from one download), key from /api/installed.
  app.delete('/api/packs/:kind', wrap(req => {
    const kind = req.params.kind === 'bike' ? 'bike' : 'track';
    const key = String(req.query.key || '');
    const src = readSources();
    const installed = files.listInstalled(modsDir());
    const pool = kind === 'track' ? installed.tracks : installed.bikes;
    const gone = modsources.single(pool).filter(m => key && modsources.packKey(src[m.file]) === key);
    if (!gone.length) throw new Error('Paket nicht gefunden. Lade die Seite neu.');
    for (const m of gone) {
      files.removeMod(modsDir(), kind, m.category, m.file, { paints: true });
      if (kind === 'track') dropFromRotation(m.name);
    }
    forgetSources(gone.flatMap(m => [m.file, m.name]));
  }));

  function forgetSources(list) {
    const src = readSources();
    if (!list.some(f => Object.hasOwn(src, f))) return;
    for (const f of list) delete src[f];
    store.writeJson(sourcesFile, src);
  }

  // A deleted or replaced track must not stay in the rotation (the server would fail to load it).
  function dropFromRotation(name, replacement) {
    const cfg = readConfig();
    const rot = ini.getRotation(cfg);
    if (!rot.includes(name) || replacement === name) return; // same name (folder <-> .pkz): nothing to change
    // the same track in another category is still there: it stays in the rotation
    if (!replacement && files.listInstalled(modsDir()).tracks.some(t => t.name === name)) return;
    // a successor that is in the rotation already (two old tracks, one new) is not listed twice
    if (replacement && !rot.includes(replacement)) ini.setRotation(cfg, rot.map(t => (t === name ? replacement : t)), { [replacement]: name });
    else ini.setRotation(cfg, rot.filter(t => t !== name));
    writeConfig(cfg);
  }

  app.put('/api/upload/mod', wrap(async req => {
    const kind = req.query.kind === 'bike' ? 'bike' : 'track';
    idleUpload(req);
    const file = await receive(req, req.query.name, 2e9);
    req.setTimeout(0);
    try { return { placed: (await files.installFile(file, kind, req.query.category, modsDir(), store.paths.tmp)).map(p => path.basename(p)) }; }
    finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  }));

  // ---------- mxb-mods browser ----------
  // The list is the same object until the cache file changes, so it is stringified and gzipped once (~550 KB -> ~70 KB).
  app.get('/api/mxb/:kind', async (req, res) => {
    try { await sendJson(req, res, await mxb.list(req.params.kind === 'bike' ? 'bike' : 'track', store.paths.cache), true); }
    catch (e) { res.status(400).json({ error: publicMessage(e) }); }
  });
  app.get('/api/mxb-details', wrap(req => mxb.details(String(req.query.url || ''))));

  // After an update with a new file name: delete the old file of the same download and keep its rotation slot.
  function replaceOldVersions(src, postUrl, url, offered, placed, kind) {
    const installed = files.listInstalled(modsDir());
    const pool = kind === 'track' ? installed.tracks : installed.bikes;
    for (const file of modsources.superseded(src, { postUrl, url, offered, placed })) {
      const old = pool.find(m => m.file === file);
      delete src[file];
      if (!old) continue;
      files.removeMod(modsDir(), kind, old.category, file);
      if (kind !== 'track') continue;
      // its successor: the new track with the same name apart from the version, or the only new one (a tyre folder is none)
      const fresh = files.listInstalled(modsDir()).tracks.filter(t => placed.includes(t.file));
      const only = list => (list.length === 1 ? list[0] : null);
      const next = fresh.find(t => modsources.stem(t.file) === modsources.stem(file)) || only(fresh) || only(fresh.filter(t => /\.pkz$/i.test(t.file)));
      dropFromRotation(old.name, next?.name);
    }
  }


  app.post('/api/mxb-install', wrap(async req => {
    const { postUrl, url, kind: k, title, image } = req.body || {};
    const types = Array.isArray(req.body?.types) ? req.body.types.map(String) : [];
    const kind = k === 'bike' ? 'bike' : 'track';
    const { links } = await mxb.details(String(postUrl || ''));
    const link = links.find(l => l.url === url);
    if (!link) throw new Error('Link gehört nicht zu dieser Mod-Seite');
    // one job per download link: a double click must not load the same mod twice into the same files
    const id = 'mxb-' + crypto.createHash('sha1').update(link.url).digest('hex').slice(0, 16);
    if (['lädt', 'entpackt'].includes(jobs.get(id)?.state)) throw new Error('Läuft schon');
    job(id, { id, title: String(title || ''), state: 'lädt', progress: 0, bytes: 0, error: '', placed: null });
    installMod({ postUrl, link, offered: links.map(l => l.url), kind, title, image, types }, patch => job(id, patch))
      .then(placed => job(id, { state: 'fertig', placed }))
      .catch(e => job(id, { state: 'fehler', error: publicMessage(e) }));
    return { id };
  }));

  // Downloads one mod link, sorts it into mods/ and remembers where it came from. Returns the placed file names.
  async function installMod({ postUrl, link, offered, kind, title, image, types }, report = () => {}) {
    let file;
    try {
      let last = 0;
      let lastBytes = 0;
      file = await download(link, store.paths.tmp, (p, bytes = 0) => {
        // Without a known size (no Content-Length) only the byte count moves.
        if (p - last >= 0.02 || p === 1 || bytes - lastBytes >= 2 ** 21) { last = p; lastBytes = bytes; report({ progress: p, bytes }); }
      });
      report({ state: 'entpackt', progress: 1 });
      const before = new Set(kind === 'bike' ? files.listInstalled(modsDir()).bikes.map(m => m.file) : []);
      const placed = (await files.installFile(file, kind, mxb.trackCategory(types), modsDir(), store.paths.tmp)).map(p => path.basename(p));
      const src = readSources();
      replaceOldVersions(src, postUrl, link.url, offered, placed, kind);
      // a paint pack merged into a bike folder does not own it: a later update of the pack must not delete the bike
      for (const f of placed) if (/\.pkz$/i.test(f) || !before.has(f) || src[f]?.link === postUrl) src[f] = { title: String(title || ''), link: postUrl, url: link.url, image: String(image || ''), installedAt: new Date().toISOString() };
      store.writeJson(sourcesFile, src);
      return placed;
    } finally {
      if (file) fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  }

  // For the one-click setup: the newest motocross track whose server version the panel can download itself.
  async function installStarterTrack(onNote) {
    const list = (await mxb.list('track', store.paths.cache)).filter(t => t.types.includes('motocross'));
    const errors = [];
    for (const t of list.slice(0, 25)) {
      let links;
      try { ({ links } = await mxb.details(t.link)); } catch (e) { errors.push(`„${t.title}“: ${e.message}`); continue; }
      const auto = links.filter(l => l.host !== 'other');
      const link = auto.find(l => l.server) || auto[0];
      if (!link) continue;
      onNote(`lädt „${t.title}“ …`);
      try {
        const placed = await installMod({ postUrl: t.link, link, offered: links.map(l => l.url), kind: 'track', title: t.title, image: t.image, types: t.types });
        // a .pkz or a track folder; the tyres that came with it are no track
        const pkz = placed.find(p => /\.pkz$/i.test(p)) || files.listInstalled(modsDir()).tracks.find(x => placed.includes(x.file))?.file;
        if (pkz) return { title: t.title, name: pkz.replace(/\.pkz$/i, '') };
      } catch (e) { errors.push(`„${t.title}“: ${e.message}`); onNote(`„${t.title}“ ging nicht, nächste Strecke …`); } // dead link: try the next track
    }
    throw new Error('Keine Strecke gefunden, die das Panel selbst laden kann. Such dir unter „Mods finden“ eine aus.' +
      (errors.length ? ` Zuletzt: ${errors.slice(-3).join(' · ')}` : ''));
  }

  const NEEDED_BYTES = 6e9; // unpacked game ~2.4 GB, next to an old copy, plus headroom
  app.post('/api/setup/auto', wrap(req => {
    if (jobs.get('setup')?.state === 'lädt') throw new Error('Die Einrichtung läuft schon');
    const name = String(req.body?.name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 40);
    // not sent: the password stays; empty: it is removed
    const password = req.body?.password == null ? null : String(req.body.password).replace(/[\r\n]/g, ' ').slice(0, 40);
    if (!name) throw new Error('Bitte einen Servernamen eingeben');
    const steps = [
      { key: 'system', name: 'Programme prüfen' },
      { key: 'game', name: 'MX Bikes laden und entpacken' },
      { key: 'wine', name: 'Wine einrichten' },
      { key: 'config', name: 'Einstellungen und Mod-Ordner' },
      { key: 'track', name: 'Erste Strecke installieren' },
      { key: 'port', name: 'Erreichbar machen' },
      { key: 'start', name: 'Server starten' },
    ];
    const update = patch => job('setup', { id: 'setup', title: 'Einrichtung', steps, ...patch });
    const step = (key, state, note = '') => {
      const s = steps.find(x => x.key === key);
      Object.assign(s, { state, note });
      if (state === 'fail') game.proc.push(`[Panel] Einrichtung, ${s.name}: ${note}`); // the page points to the console
      update({});
    };
    update({ state: 'lädt', progress: 0, error: '', result: null });

    (async () => {
      const linux = process.platform !== 'win32';
      step('system', 'run');
      const c = game.checks();
      const missing = [['Wine', c.wine], ['Xvfb', c.xvfb], ['bsdtar', c.bsdtar]].filter(([, ok]) => !ok).map(([n]) => n);
      if (missing.length) throw Object.assign(new Error(`Es fehlt: ${missing.join(', ')}. Auf dem Server im Panel-Ordner ausführen: sudo bash install.sh`), { step: 'system' });
      step('system', 'ok');

      step('game', 'run');
      if (c.game) step('game', 'skip', 'schon vorhanden');
      else {
        let last = 0, lastBytes = 0;
        const version = await withGameLock(async () => {
          // leftovers of an install that was cut off (panel restart) would eat the free space checked below;
          // inside the lock, so a running upload into the same folder is not hit
          fs.rmSync(store.paths.defaultGameDir + '-neu', { recursive: true, force: true });
          fs.rmSync(store.paths.defaultGameDir + '-neu.zip', { force: true });
          let free = Infinity;
          try { const st = fs.statfsSync(store.paths.data); free = st.bavail * st.bsize; } catch {} // free space is optional
          if (free < NEEDED_BYTES) throw new Error(`Zu wenig Speicher: ${(free / 1e9).toFixed(1)} GB frei, nötig sind etwa 6 GB`);
          let v;
          await installGameFolder(async dest => {
            v = await installGame(dest, (p, bytes) => {
              // without a size from the server p stays 0: then report every 50 MB
              if (p - last >= 0.01 || p === 1 || bytes - lastBytes >= 50e6) { last = p; lastBytes = bytes; job('setup', { progress: p, bytes }); }
            }, undefined, () => step('game', 'run', 'wird entpackt …'));
          });
          return v;
        }).catch(e => { throw Object.assign(e, { step: 'game' }); });
        store.save({ gameVersion: version });
        step('game', 'ok', version.replace(/^mxbikes-|\.exe$/g, ''));
      }

      step('wine', 'run');
      if (!linux) step('wine', 'skip', 'unter Windows nicht nötig');
      else if (game.checks().winePrefix) step('wine', 'skip', 'schon eingerichtet');
      else { await game.prepareWine().catch(e => { throw Object.assign(e, { step: 'wine' }); }); step('wine', 'ok'); }

      step('config', 'run');
      const cfg = readConfig();
      const fresh = !fs.existsSync(store.paths.configPath());
      if (fresh || name) ini.set(cfg, 'connection', 'name', name);
      if (password !== null) ini.set(cfg, 'connection', 'password', password);
      writeConfig(cfg);
      game.configureGame();
      step('config', 'ok');

      step('track', 'run');
      if (ini.getRotation(readConfig()).length) step('track', 'skip', 'schon eine Strecke ausgewählt');
      else {
        try {
          const t = await installStarterTrack(note => step('track', 'run', note));
          const c = readConfig();
          ini.setRotation(c, [t.name]);
          writeConfig(c);
          step('track', 'ok', `„${t.title}“, weitere unter „Mods finden“`);
        } catch (e) { step('track', 'fail', publicMessage(e)); } // not fatal: the rest still works
      }

      step('port', 'run');
      // playit.gg when linked (no router forwarding then), otherwise the router (games-routes.js)
      const r = await makeReachable('mxbikes');
      const result = {
        port: store.get().gamePort, ips: game.checks().ips,
        upnp: !!(r.playit || r.router), external: r.playit ? r.address : r.router?.external, zerotier: r.zerotier, cgnat: !!r.router?.cgnat,
        pick: store.get().reachVia?.mxbikes,
      };
      step('port', r.state, r.note);

      step('start', 'run');
      if (!linux) step('start', 'skip', 'nur auf dem Linux-Server');
      else if (game.proc.status().running) step('start', 'skip', 'läuft schon');
      else if (!ini.getRotation(readConfig()).length) step('start', 'skip', 'erst eine Strecke auswählen');
      else {
        try {
          await startGame('mxbikes');
          step('start', 'run', 'wartet auf den Server …');
          step('start', 'ok', (await game.waitReady()) ? '' : 'gestartet, das Live-Timing antwortet noch nicht');
        } catch (e) { step('start', 'fail', publicMessage(e)); }
      }
      update({ state: 'fertig', progress: 1, result });
    })().catch(e => {
      const s = steps.find(x => x.key === e.step) || steps.find(x => x.state === 'run');
      if (s) { s.state = 'fail'; s.note = publicMessage(e); }
      game.proc.push(`[Panel] Einrichtung abgebrochen${s ? `, ${s.name}` : ''}: ${e.message}`);
      update({ state: 'fehler', error: publicMessage(e) });
    });
    return { id: 'setup' };
  }));
};
