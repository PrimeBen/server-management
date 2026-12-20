// Routes for the games besides MX Bikes (Minecraft, Assetto Corsa) and for playit.gg.
// Every game module follows the same shape (see server/games/*.js), so one set of routes serves all.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const playit = require('./playit');
const upnp = require('./upnp');
const game = require('./game');

const GAMES = {};
for (const id of ['minecraft', 'assetto']) {
  try { GAMES[id] = require(`./games/${id}`); } catch (e) { console.error(`Spiel ${id} nicht geladen: ${e.message}`); }
}

module.exports = function gamesRoutes(app, { wrap, broadcast, job, jobs, receive }) {
  for (const g of Object.values(GAMES)) {
    g.proc.events.on('log', line => broadcast('glog', { game: g.id, line }));
    g.proc.events.on('status', s => broadcast('gstatus', { game: g.id, ...s }));
  }
  playit.agent.events.on('status', () => broadcast('playit', playit.status()));
  playit.events.on('change', () => broadcast('playit', playit.status()));

  const get = id => {
    const g = Object.hasOwn(GAMES, id) ? GAMES[id] : null; // not "constructor", "__proto__" …
    if (!g) throw new Error('Unbekanntes Spiel');
    return g;
  };
  const otherPorts = id => Object.values(GAMES).filter(g => g.id !== id && g.proc.status().running).flatMap(g => g.routerPorts());

  app.get('/api/games', wrap(() => Object.values(GAMES).map(g => ({ id: g.id, name: g.name, status: g.proc.status() }))));

  // Where an Assetto Corsa server stands: what is done, what is next.
  function guide(g) {
    if (!g.lineup) return null;
    const c = g.checks();
    const l = c.installed ? g.lineup() : { tracks: [], cars: [], slots: 0 };
    const t = l.tracks.find(x => x.id === l.track);
    return [
      { name: 'Server-Programm installiert', ok: c.installed },
      { name: 'Autos und Strecken auf dem Server', ok: l.tracks.length > 0 && l.cars.length > 0, note: `${l.cars.length} Autos, ${l.tracks.length} Strecken`, href: `#g/${g.id}/content` },
      { name: 'Rennen festgelegt', ok: !!t && l.slots > 0, note: t ? `${t.name}, ${l.slots} Plätze` : '', href: `#g/${g.id}/content` },
      { name: 'Server läuft', ok: g.proc.status().running },
    ];
  }

  app.get('/api/g/:id', wrap(req => {
    const g = get(req.params.id);
    const p = playit.gameInfo(g.id);
    const checks = g.checks();
    return {
      id: g.id, name: g.name, checks, status: g.proc.status(), log: g.proc.log,
      settings: checks.installed ? g.settingsFields() : [],
      content: checks.installed && g.content?.list ? g.content.list() : [],
      can: { search: !!g.content?.search, upload: !!g.content?.upload },
      tunnels: g.tunnels(), playit: p, routerPorts: g.routerPorts(),
      hint: g.connectHint(p.on ? Object.values(p.ports || {})[0]?.address : null),
      guide: guide(g),
    };
  }));

  app.post('/api/g/:id/install', wrap(req => {
    const g = get(req.params.id);
    const id = `install-${g.id}`;
    // the one-button setup installs too; two installs at once would write the same files
    if (jobs.get(id)?.state === 'lädt' || jobs.get(`auto-${g.id}`)?.state === 'lädt') throw new Error('Läuft schon');
    if (g.proc.status().running) throw new Error('Erst den Server stoppen');
    job(id, { id, title: `${g.name} installieren`, state: 'lädt', progress: 0, error: '' });
    g.install((p, bytes) => job(id, { progress: p, bytes }), step => job(id, { step }))
      .then(version => job(id, { state: 'fertig', progress: 1, version, step: '' }))
      .catch(e => job(id, { state: 'fehler', error: e.message }));
    return { id };
  }));

  async function startGame(id) {
    const g = get(id);
    // two servers on one port would fail in confusing ways
    const clash = g.routerPorts().find(a => otherPorts(g.id).some(b => a.port === b.port && a.proto === b.proto));
    if (clash || (game.status().running && g.routerPorts().some(p => p.port === store.get().gamePort))) {
      throw new Error(`Port ${clash?.port ?? store.get().gamePort} wird schon von einem anderen laufenden Server benutzt`);
    }
    if (playit.gameInfo(g.id).on) await playit.startAgent();
    g.start();
  }
  app.post('/api/g/:id/start', wrap(req => startGame(req.params.id)));
  app.post('/api/g/:id/stop', wrap(req => get(req.params.id).stop()));
  app.post('/api/g/:id/command', wrap(req => get(req.params.id).command(String(req.body?.text || '').replace(/[\r\n]/g, ' ').slice(0, 200))));
  app.get('/api/g/:id/players', wrap(req => get(req.params.id).players()));
  app.post('/api/g/:id/settings', wrap(req => get(req.params.id).saveSettings(req.body?.values || {})));

  // ---------- Content (mods, cars, tracks) ----------
  app.get('/api/g/:id/search', wrap(req => {
    const g = get(req.params.id);
    if (!g.content?.search) throw new Error('Suche gibt es für dieses Spiel nicht');
    return g.content.search(String(req.query.q || '').slice(0, 100), Math.max(0, Number(req.query.offset) || 0));
  }));
  app.post('/api/g/:id/content', wrap(req => {
    const g = get(req.params.id);
    if (!g.content?.install) throw new Error('Installieren gibt es für dieses Spiel nicht'); // before the job, or it hangs on "lädt"
    const itemId = String(req.body?.id || '');
    const jid = `content-${g.id}-${itemId}`;
    job(jid, { id: jid, title: String(req.body?.title || itemId).slice(0, 80), state: 'lädt', progress: 0, error: '' });
    g.content.install(itemId, p => job(jid, { progress: p }))
      .then(names => job(jid, { state: 'fertig', progress: 1, placed: names }))
      .catch(e => job(jid, { state: 'fehler', error: e.message }));
    return { id: jid };
  }));
  app.delete('/api/g/:id/content/:item', wrap(req => get(req.params.id).content.remove(req.params.item)));
  app.put('/api/g/:id/upload', wrap(async req => {
    const g = get(req.params.id);
    if (!g.content?.upload) throw new Error('Hochladen gibt es für dieses Spiel nicht');
    const file = await receive(req, req.query.name || 'upload.tar.gz');
    try { return await g.content.upload(file, String(req.query.name || '')); }
    finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  }));

  // ---------- Backups and player management (Minecraft) ----------
  const feature = (id, key) => {
    const f = get(id)[key];
    if (!f) throw new Error('Gibt es für dieses Spiel nicht');
    return f;
  };
  app.get('/api/g/:id/backups', wrap(req => feature(req.params.id, 'backups').list()));
  app.post('/api/g/:id/backups', wrap(async req => ({ name: await feature(req.params.id, 'backups').create('manuell') })));
  app.post('/api/g/:id/backups/restore', wrap(req => feature(req.params.id, 'backups').restore(String(req.body?.name || ''))));
  app.delete('/api/g/:id/backups/:name', wrap(req => feature(req.params.id, 'backups').remove(req.params.name)));
  app.get('/api/g/:id/backups/:name', (req, res) => {
    try { res.download(feature(req.params.id, 'backups').file(req.params.name)); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.get('/api/g/:id/lineup', wrap(req => feature(req.params.id, 'lineup')()));
  app.post('/api/g/:id/lineup', wrap(req => {
    const g = get(req.params.id);
    if (!g.setLineup) throw new Error('Gibt es für dieses Spiel nicht');
    const cars = {};
    for (const [k, v] of Object.entries(req.body?.cars || {})) cars[String(k)] = Number(v) || 0;
    return g.setLineup({ track: String(req.body?.track || ''), layout: String(req.body?.layout || ''), cars });
  }));
  app.get('/api/g/:id/admin', wrap(req => feature(req.params.id, 'admin').lists()));
  app.post('/api/g/:id/admin', wrap(req => {
    const a = feature(req.params.id, 'admin');
    if (req.body?.act === 'whitelist-on' || req.body?.act === 'whitelist-off') return a.setWhitelist(req.body.act === 'whitelist-on');
    return a.action(String(req.body?.act || ''), String(req.body?.name || ''));
  }));
  for (const g of Object.values(GAMES)) g.backups?.startDailyBackups?.() ?? g.startDailyBackups?.();

  // ---------- Reachability: playit.gg or router ----------
  app.get('/api/playit', wrap(() => playit.status()));
  app.post('/api/playit/claim', wrap(req => {
    if (process.platform === 'win32') throw new Error('playit läuft nur auf dem Linux-Server, nicht in der Vorschau unter Windows');
    const id = String(req.body?.game || '');
    return playit.startClaim(id === 'mxbikes' || Object.hasOwn(GAMES, id) ? id : null);
  }));
  app.post('/api/playit/claim/cancel', wrap(() => { playit.cancelClaim(); }));
  app.post('/api/playit/agent', wrap(() => playit.startAgent()));
  app.post('/api/playit/reset', wrap(async () => {
    for (const g of Object.values(GAMES)) if (playit.gameInfo(g.id).on) g.usePlayit(false);
    await playit.reset();
  }));

  // mode: 'playit' or 'router'. For playit the game moves to the public port playit hands out.
  async function reach(id, mode) {
    if (id === 'mxbikes') {
      if (mode === 'playit') {
        const out = await playit.ensureTunnels('mxbikes', [{ key: 'game', portType: 'udp', tunnelType: null, localPort: null }]);
        store.save({ gamePort: out.game.port });
        return { address: out.game.address, restart: game.status().running };
      }
      playit.disableGame('mxbikes');
      if (process.platform === 'win32') return { router: 'nur auf dem Linux-Server' };
      const r = await upnp.openPort(store.get().gamePort);
      store.save({ upnp: true });
      return { router: r };
    }
    const g = get(id);
    if (mode === 'playit') {
      const out = await playit.ensureTunnels(g.id, g.tunnels());
      g.applyPublicPorts(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.port])));
      g.usePlayit(true);
      return { address: Object.values(out)[0].address, restart: g.proc.status().running };
    }
    playit.disableGame(g.id);
    g.usePlayit(false);
    if (process.platform === 'win32') return { router: 'nur auf dem Linux-Server' };
    const byPort = {};
    for (const p of g.routerPorts()) (byPort[p.port] ||= []).push(p.proto.toUpperCase());
    const results = [];
    for (const [port, protos] of Object.entries(byPort)) results.push(await upnp.openPort(Number(port), undefined, protos));
    return { router: results[0] };
  }
  app.post('/api/g/:id/reach', wrap(req => reach(req.params.id, req.body?.mode)));

  playit.onLinked(id => reach(id, 'playit')); // right after the claim: tunnels for the game the user linked from
  if (playit.status().linked) playit.startAgent().catch(e => console.error('playit:', e.message));
  if (process.platform !== 'win32') playit.resumeClaim();
  return { GAMES, startGame, reach };
};
