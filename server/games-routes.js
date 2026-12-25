// Routes shared by all game servers (start/stop, reachability, connection check, autostart, schedule, resources)
// and the game page of Minecraft, Assetto Corsa and BeamMP. Every module in server/games/ has the same server shape:
// id, name, proc { events, log, push, status, wasStopped }, start, stop, routerPorts, tunnels, applyPublicPorts,
// usePlayit, connectHint. MX Bikes has its own pages (mxbikes-routes.js) instead of the generic game page.
const fs = require('fs');
const net = require('net');
const path = require('path');
const store = require('./store');
const { publicMessage } = require('./security');
const playit = require('./playit');
const upnp = require('./upnp');
const supervisor = require('./supervisor');
const schedule = require('./schedule');
const resources = require('./resources');
const notify = require('./notify');

// Order matters: settings list and CPU-core assignment (resources.js) follow it.
const GAMES = { mxbikes: require('./games/mxbikes') };
for (const id of ['minecraft', 'assetto', 'beammp']) {
  try { GAMES[id] = require(`./games/${id}`); } catch (e) { console.error(`Spiel ${id} nicht geladen: ${e.message}`); }
}
// The games with the generic game page; MX Bikes' log and status go out as 'log'/'status' (mxbikes-routes.js).
const PAGED = Object.values(GAMES).filter(g => g.id !== 'mxbikes');

module.exports = function gamesRoutes(app, { wrap, broadcast, job, jobs, receive }) {
  for (const g of PAGED) {
    g.proc.events.on('log', line => broadcast('glog', { game: g.id, line }));
    g.proc.events.on('status', s => broadcast('gstatus', { game: g.id, ...s }));
  }
  playit.agent.events.on('status', () => broadcast('playit', playit.status()));
  playit.events.on('change', () => broadcast('playit', playit.status()));

  // any game server, or only one with the generic game page
  const server = id => {
    if (!Object.hasOwn(GAMES, id)) throw new Error('Unbekanntes Spiel'); // not "constructor", "__proto__" …
    return GAMES[id];
  };
  const get = id => {
    const g = server(id);
    if (!PAGED.includes(g)) throw new Error('Unbekanntes Spiel');
    return g;
  };
  const otherPorts = id => Object.values(GAMES).filter(g => g.id !== id && g.proc.status().running).flatMap(g => g.routerPorts());

  app.get('/api/games', wrap(() => PAGED.map(g => ({ id: g.id, name: g.name, status: g.proc.status() }))));

  // Where an Assetto Corsa or BeamMP server stands: what is done, what is next.
  function guide(g) {
    if (g.guide) return g.guide();
    if (!g.summary) return null;
    const c = g.checks();
    const l = c.installed ? g.summary() : { tracks: 0, cars: 0, slots: 0, track: '' };
    return [
      { name: 'Server-Programm installiert', ok: c.installed },
      { name: 'Autos und Strecken auf dem Server', ok: l.tracks > 0 && l.cars > 0, note: `${l.cars} Autos, ${l.tracks} Strecken`, href: `#g/${g.id}/content` },
      { name: 'Rennen festgelegt', ok: !!l.track && l.slots > 0, note: l.track ? `${l.track}, ${l.slots} Plätze` : '', href: `#g/${g.id}/content` },
      { name: 'Server läuft', ok: g.proc.status().running },
    ];
  }

  app.get('/api/g/:id', wrap(req => {
    const g = get(req.params.id);
    const p = playit.gameInfo(g.id);
    const checks = g.checks();
    return {
      id: g.id, name: g.name, checks, updateHint: checks.installed && g.updateHint ? g.updateHint() : null, status: g.proc.status(), log: g.proc.log,
      // before the install only the version choice, so the first install already gets the wanted one, and BeamMP's AuthKey, without which it can't start
      settings: checks.installed ? g.settingsFields() : g.settingsFields().filter(x => /^(version|mcVersion|authKey)$/.test(x.key)),
      content: checks.installed && g.content?.list ? g.content.list() : [],
      can: { search: !!g.content?.search, upload: !!g.content?.upload, laps: !!g.laps },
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
      .catch(e => job(id, { state: 'fehler', error: publicMessage(e) }));
    return { id };
  }));

  // Every start goes through here (buttons, schedule, autostart, crash restart).
  async function startGame(id) {
    const g = server(id);
    // two servers on one port would fail in confusing ways
    const clash = g.routerPorts().find(a => otherPorts(g.id).some(b => a.port === b.port && a.proto === b.proto));
    if (clash) throw new Error(`Port ${clash.port} wird schon von einem anderen laufenden Server benutzt`);
    await g.start(); // Assetto: checks its ports first
    renewRouter(g, true); // in the background
    // not awaited: a slow first download of the agent must not hold up or fail the start (or outlive a Stop)
    if (playit.gameInfo(g.id).on) playit.startAgent().catch(e => g.proc.push(`[Panel] playit: ${e.message}`));
  }
  app.post('/api/g/:id/start', wrap(req => startGame(req.params.id)));
  app.post('/api/g/:id/stop', wrap(req => server(req.params.id).stop()));
  app.post('/api/g/:id/command', wrap(req => get(req.params.id).command(String(req.body?.text || '').replace(/[\r\n]/g, ' ').slice(0, 200))));
  app.get('/api/g/:id/players', wrap(req => get(req.params.id).players()));
  app.get('/api/g/:id/laps', wrap(req => feature(req.params.id, 'laps').list()));
  app.delete('/api/g/:id/laps', wrap(req => { feature(req.params.id, 'laps').clear(); }));
  app.post('/api/g/:id/settings', wrap(req => get(req.params.id).saveSettings(req.body?.values || {})));

  // ---------- Content (mods, cars, tracks) ----------
  app.get('/api/g/:id/search', wrap(req => {
    const g = get(req.params.id);
    if (!g.content?.search) throw new Error('Suche gibt es für dieses Spiel nicht');
    return g.content.search(String(req.query.q || '').slice(0, 300), Math.max(0, Number(req.query.offset) || 0), { category: String(req.query.category || ''), sort: String(req.query.sort || '') });
  }));
  app.post('/api/g/:id/content', wrap(req => {
    const g = get(req.params.id);
    if (!g.content?.install) throw new Error('Installieren gibt es für dieses Spiel nicht'); // before the job, or it hangs on "lädt"
    const itemId = String(req.body?.id || '');
    const jid = `content-${g.id}-${itemId}`;
    if (jobs.get(jid)?.state === 'lädt') throw new Error('Läuft schon'); // a double click would install it twice
    job(jid, { id: jid, title: String(req.body?.title || itemId).slice(0, 80), state: 'lädt', progress: 0, error: '' });
    g.content.install(itemId, p => job(jid, { progress: p }))
      .then(names => job(jid, { state: 'fertig', progress: 1, placed: names }))
      .catch(e => job(jid, { state: 'fehler', error: publicMessage(e) }));
    return { id: jid };
  }));
  // Mod panel and version picker (Minecraft): update detection, switch on/off, roll back, version change preview
  app.get('/api/g/:id/mods', wrap(req => feature(req.params.id, 'mods').view()));
  app.post('/api/g/:id/mods/check', wrap(req => feature(req.params.id, 'mods').check(!!req.body?.force)));
  app.post('/api/g/:id/mods/enable', wrap(req => feature(req.params.id, 'mods').setEnabled(String(req.body?.id || ''), !!req.body?.on)));
  app.post('/api/g/:id/mods/rollback', wrap(req => feature(req.params.id, 'mods').rollback(String(req.body?.id || ''))));
  app.post('/api/g/:id/mods/update-all', wrap(req => {
    const m = feature(req.params.id, 'mods');
    const jid = `content-${req.params.id}-update-all`;
    if (jobs.get(jid)?.state === 'lädt') throw new Error('Läuft schon');
    job(jid, { id: jid, title: 'Alle Mods aktualisieren', state: 'lädt', progress: 0, error: '' });
    m.updateAll(p => job(jid, { progress: p }))
      .then(names => job(jid, { state: 'fertig', progress: 1, placed: names }))
      .catch(e => job(jid, { state: 'fehler', error: publicMessage(e) }));
    return { id: jid };
  }));
  app.get('/api/g/:id/version', wrap(req => feature(req.params.id, 'version').list()));
  app.get('/api/g/:id/version/preview', wrap(req => feature(req.params.id, 'version').preview(String(req.query.target || '').slice(0, 40))));
  app.delete('/api/g/:id/content/:item', wrap(req => get(req.params.id).content.remove(req.params.item)));
  app.put('/api/g/:id/upload', wrap(async req => {
    const g = get(req.params.id);
    if (!g.content?.upload) throw new Error('Hochladen gibt es für dieses Spiel nicht');
    // an upload that stops sending is cut after 2 minutes; unpacking sends nothing for a while, so the timer ends after the body
    req.setTimeout(120e3, () => req.destroy());
    const file = await receive(req, req.query.name || 'upload.tar.gz', g.id === 'minecraft' ? 512e6 : 12e9);
    req.setTimeout(0);
    try { return await g.content.upload(file, String(req.query.name || ''), !!req.query.more); }
    finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  }));

  // ---------- Backups and player management (Minecraft) ----------
  const feature = (id, key) => {
    const f = (key === 'backups' ? server(id) : get(id))[key]; // config backups exist for MX Bikes too, everything else only on the generic game pages
    if (!f) throw new Error('Gibt es für dieses Spiel nicht');
    return f;
  };
  app.get('/api/g/:id/backups', wrap(req => feature(req.params.id, 'backups').list()));
  app.post('/api/g/:id/backups', wrap(async req => ({ name: await feature(req.params.id, 'backups').create('manuell') })));
  app.post('/api/g/:id/backups/restore', wrap(req => feature(req.params.id, 'backups').restore(String(req.body?.name || ''))));
  app.delete('/api/g/:id/backups/:name', wrap(req => feature(req.params.id, 'backups').remove(req.params.name)));
  app.get('/api/g/:id/backups/:name', (req, res) => {
    try { res.download(feature(req.params.id, 'backups').file(req.params.name)); }
    catch (e) { res.status(400).json({ error: publicMessage(e) }); }
  });
  app.put('/api/g/:id/import', wrap(async req => {
    const f = feature(req.params.id, 'importer');
    req.setTimeout(120e3, () => req.destroy()); // as for uploads: only the body is timed, unpacking sends nothing
    const file = await receive(req, req.query.name || 'import.zip', 4e9);
    req.setTimeout(0);
    try { return await f.analyze(file, String(req.query.name || '')); }
    finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  }));
  app.post('/api/g/:id/import/apply', wrap(req => feature(req.params.id, 'importer').apply({ world: req.body?.world === true, configs: req.body?.configs === true, server: req.body?.server === true })));
  app.delete('/api/g/:id/import', wrap(req => feature(req.params.id, 'importer').discard()));
  app.get('/api/g/:id/files', wrap(req => feature(req.params.id, 'files').list(String(req.query.path || ''))));
  app.get('/api/g/:id/files/download', (req, res) => {
    try { res.download(feature(req.params.id, 'files').file(String(req.query.path || '')), { dotfiles: 'allow' }); }
    catch (e) { res.status(400).json({ error: publicMessage(e) }); }
  });
  app.put('/api/g/:id/files', wrap(async req => {
    const f = feature(req.params.id, 'files');
    req.setTimeout(120e3, () => req.destroy());
    const file = await receive(req, req.query.name || 'upload', 4e9);
    req.setTimeout(0);
    try { return f.put(String(req.query.path || ''), String(req.query.name || ''), file); }
    finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  }));
  app.post('/api/g/:id/files/mkdir', wrap(req => feature(req.params.id, 'files').mkdir(String(req.body?.path || ''), String(req.body?.name || ''))));
  app.delete('/api/g/:id/files', wrap(req => feature(req.params.id, 'files').remove(String(req.query.path || ''))));
  app.get('/api/g/:id/world', wrap(req => feature(req.params.id, 'worldPage').view()));
  app.post('/api/g/:id/world', wrap(req => feature(req.params.id, 'worldPage').save(req.body || {})));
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
    return playit.startClaim(Object.hasOwn(GAMES, id) ? id : null);
  }));
  app.post('/api/playit/claim/cancel', wrap(() => { playit.cancelClaim(); }));
  app.post('/api/playit/agent', wrap(() => playit.startAgent(true)));
  app.post('/api/playit/reset', wrap(async () => {
    for (const g of Object.values(GAMES)) if (playit.gameInfo(g.id).on) g.usePlayit(false);
    return playit.reset(); // { warning } when tunnels may be left in the playit account
  }));

  // Router forwardings the panel made, per game ({ port: ['UDP', 'TCP'] }), so a switch to playit can remove them.
  // MX Bikes from before this record: settings.upnp means its game port is forwarded.
  const portsByNumber = list => {
    const out = {};
    for (const p of list) (out[p.port] ||= []).push(p.proto.toUpperCase());
    return out;
  };
  let closing = Promise.resolve(); // forwardings still being removed; opening one waits for it, else a quick switch back would lose its port
  function forgetRouter(id, before) {
    const s = store.get();
    const mapped = s.upnpMapped?.[id] || (id === 'mxbikes' && s.upnp ? portsByNumber(before) : null);
    const rest = { ...s.upnpMapped };
    delete rest[id];
    if (mapped || s.upnpMapped?.[id]) store.save({ upnpMapped: rest });
    if (id === 'mxbikes' && s.upnp) store.save({ upnp: false }); // MX Bikes renews it on every start otherwise
    if (!mapped || process.platform === 'win32') return;
    // background, best effort: without a router the lookup alone takes 3 s
    closing = closing.then(async () => {
      for (const [port, protos] of Object.entries(mapped)) {
        await upnp.closePort(Number(port), undefined, protos).catch(e => console.error(`Portfreigabe ${port} entfernen: ${e.message}`));
      }
    });
  }

  // Router leases run out (IGD v2: after 7 days at most). Renews what the panel recorded for a game, daily and at every
  // start. A changed game port is taken over once the server uses it: the new one is forwarded, the old one closed.
  function renewRouter(g, started) {
    closing = closing.then(async () => {
      const s = store.get(), mx = g.id === 'mxbikes';
      const old = s.upnpMapped?.[g.id];
      if (process.platform === 'win32' || switching.has(g.id) || playit.gameInfo(g.id).on) return;
      if (!old && !(started && mx && s.upnp)) return; // MX Bikes from before the record
      const ports = portsByNumber(g.routerPorts());
      let stale = Object.keys(old || {}).filter(p => !ports[p]);
      let wanted = !old || stale.length ? ports : old;
      // a running server still listens on the old port until it is restarted
      if (stale.length && !started && g.proc.status().running && Object.keys(ports).some(p => !old[p])) { wanted = old; stale = []; }
      const recorded = () => store.get().upnpMapped?.[g.id];
      const record = entry => store.save({ upnpMapped: { ...store.get().upnpMapped, [g.id]: entry } });
      const closed = [];
      for (const port of stale) {
        if (Object.entries(s.upnpMapped).some(([id, m]) => id !== g.id && m[port])) closed.push(port); // another game's now
        else await upnp.closePort(Number(port), undefined, old[port]).then(() => closed.push(port), e => console.error(`Portfreigabe ${port} entfernen: ${e.message}`));
      }
      for (const [port, protos] of Object.entries(wanted)) {
        let r;
        try { r = await upnp.openPort(Number(port), undefined, protos); }
        catch (e) {
          g.proc.push(`[Panel] Portfreigabe per UPnP fehlgeschlagen: ${e.message}`);
          if (old && recorded()) record({ ...recorded(), [port]: protos }); // recorded anyway: the next renewal tries this port, not the old one
          continue;
        }
        if (started) g.proc.push(`[Panel] Port ${port} im Router freigegeben (UPnP, ${r.client}).`);
        // switched away while the router was asked: nothing stays open
        if (old ? !recorded() : !store.get().upnp) return upnp.closePort(Number(port), undefined, protos);
        const mine = protos.filter(p => !r.manual?.includes(p));
        if (mine.length) record({ ...recorded(), [port]: mine });
      }
      if (closed.length && recorded()) record(Object.fromEntries(Object.entries(recorded()).filter(([p]) => !closed.includes(p))));
    }).catch(e => console.error(`Portfreigabe erneuern: ${e.message}`));
    return closing;
  }
  setInterval(() => { for (const g of Object.values(GAMES)) renewRouter(g, false); }, 24 * 3600e3).unref();

  // tunnels and ZeroTier, so a lost way in is reported before a friend finds out
  setInterval(() => {
    const games = Object.values(GAMES).filter(g => playit.gameInfo(g.id).on && !switching.has(g.id)).map(g => [g.id, g.tunnels(), g.name]);
    playit.checkTunnels(games, zerotier.picked() && !!GAMES.mxbikes?.proc.status().running && !zerotier.ip()).catch(e => console.error('playit:', e.message));
  }, 10 * 60e3).unref();

  // mode: 'playit' or 'router'. For playit the game moves to the public port playit hands out.
  // One switch at a time per game: a tunnel can take two minutes, and must not overrule a later click on the router.
  const switching = new Set();
  async function reach(id, mode) {
    const g = server(id);
    if (switching.has(g.id)) throw new Error('Hier wird gerade umgestellt. Warte, bis das fertig ist, und versuch es dann noch mal');
    switching.add(g.id);
    try { return await switchTo(g, mode); } finally { switching.delete(g.id); }
  }
  const zerotier = require('./zerotier');
  const zeroTierAddress = g => g.id === 'mxbikes' ? zerotier.address() : '';
  async function switchTo(g, mode) {
    if (mode === 'zerotier') {
      if (!zerotier.ip()) throw new Error('ZeroTier ist auf dem Server noch nicht verbunden: noch nicht beigetreten oder noch nicht freigeschaltet');
      const before = g.routerPorts();
      playit.disableGame(g.id);
      g.usePlayit(false);
      forgetRouter(g.id, before);
      const moved = JSON.stringify(before) !== JSON.stringify(g.routerPorts());
      return { zerotier: `${zerotier.ip()}:${store.get().gamePort}`, restart: moved && g.proc.status().running };
    }
    if (mode === 'playit') {
      const before = g.routerPorts();
      const out = await playit.ensureTunnels(g.id, g.tunnels());
      g.applyPublicPorts(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.port])));
      g.usePlayit(true);
      forgetRouter(g.id, before); // playit needs no forwarding in the router
      // a running server keeps its old port until restarted; only say so when the port really changed
      const moved = JSON.stringify(before) !== JSON.stringify(g.routerPorts());
      return { address: Object.values(out)[0].address, restart: moved && g.proc.status().running };
    }
    const wasPlayit = !!playit.gameInfo(g.id).on, before = JSON.stringify(g.routerPorts());
    playit.disableGame(g.id);
    g.usePlayit(false);
    if (process.platform === 'win32') return { router: 'nur auf dem Linux-Server' };
    const byPort = portsByNumber(g.routerPorts());
    const results = [], opened = {};
    await closing;
    // the game port changed since it was forwarded: the old forwarding goes (kept in the record if that fails)
    for (const [port, protos] of Object.entries(store.get().upnpMapped?.[g.id] || {})) {
      const taken = Object.entries(store.get().upnpMapped).some(([id, m]) => id !== g.id && m[port]); // another game's now
      if (!byPort[port] && !taken) await upnp.closePort(Number(port), undefined, protos).catch(e => { opened[port] = protos; console.error(`Portfreigabe ${port} entfernen: ${e.message}`); });
    }
    try {
      for (const [port, protos] of Object.entries(byPort)) {
        const r = await upnp.openPort(Number(port), undefined, protos);
        results.push(r);
        const mine = protos.filter(p => !r.manual?.includes(p)); // one made by hand is never recorded, so never removed
        if (!mine.length) continue;
        opened[port] = mine;
        store.save({ upnpMapped: { ...store.get().upnpMapped, [g.id]: opened } }); // at once: even when a later port fails, it can only be closed later if it is known
      }
    }
    catch (e) { // the router refused (no UPnP, CGNAT): the game would have neither way in, so playit.gg goes back on if it was on
      if (wasPlayit) { const back = await switchTo(g, 'playit').then(() => true, () => false); throw new Error(`${e.message}${back ? ' playit.gg bleibt eingeschaltet.' : ''}`); }
      throw e;
    }
    if (g.id === 'mxbikes') store.save({ upnp: true }); // MX Bikes renews the router lease on every start
    return { router: results[0], restart: before !== JSON.stringify(g.routerPorts()) && g.proc.status().running };
  }

  // The user's pick on the page: remembered, so the one-button setup keeps to it. A failed switch leaves the old pick,
  // except for the router when playit is off: then the port may be forwarded by hand and the pick still counts.
  async function choose(id, mode) {
    const gid = server(id).id;
    if (mode !== 'playit' && mode !== 'router' && !(mode === 'zerotier' && gid === 'mxbikes')) throw new Error('Wähle playit.gg oder den Router');
    const busy = switching.has(gid); // then this click is refused and must not count
    const r = await reach(gid, mode).catch(e => {
      if (mode === 'router' && !busy && !playit.gameInfo(gid).on) {
        store.save({ reachVia: { ...store.get().reachVia, [gid]: mode } });
        playit.events.emit('change');
      }
      throw e;
    });
    store.save({ reachVia: { ...store.get().reachVia, [gid]: mode } });
    playit.events.emit('change'); // open pages were told before the pick was saved
    return r;
  }

  // Both setups (MX Bikes, the other games): the way the user picked. Without a pick playit.gg when linked, so no router forwarding is needed;
  // the router only without playit or when playit fails (e.g. Assetto Corsa needs Premium for TCP).
  // Returns { state, note, playit, address, router } for the step list.
  async function makeReachable(id) {
    const g = server(id);
    if (process.platform === 'win32') return { state: 'skip', note: 'nur auf dem Linux-Server' };
    const pick = store.get().reachVia?.[g.id];
    if (pick === 'zerotier') { // picked: neither playit.gg nor the router
      const address = zeroTierAddress(g);
      return address ? { state: 'ok', zerotier: address, note: `über ZeroTier: ${address}` }
        : { state: 'fail', note: 'ZeroTier ist ausgewählt, aber auf dem Server noch nicht verbunden. Die Anleitung steht unter „Erreichbarkeit“.' };
    }
    let viaPlayit = '';
    if (pick === 'playit' && !playit.status().linked) return { state: 'fail', note: 'playit.gg ist ausgewählt, aber noch nicht verbunden. Verbinde es unter „Erreichbarkeit“ oder klick dort auf „Über den Router“.' };
    if (pick !== 'router' && playit.status().linked) {
      try {
        const r = await reach(g.id, 'playit');
        return { state: 'ok', playit: true, address: r.address, note: `über playit.gg: ${r.address}${r.restart ? '. Der Port hat sich geändert, starte den Server neu.' : ''}` };
      } catch (e) {
        viaPlayit = `playit.gg: ${e.message}`;
        if (pick) return { state: 'fail', note: viaPlayit }; // picked: never open the router instead
      }
    }
    const list = Object.entries(portsByNumber(g.routerPorts())).map(([p, protos]) => `${p} (${protos.join('+')})`).join(', ');
    try {
      const { router } = await reach(g.id, 'router');
      if (router.cgnat) {
        return { state: 'fail', router, note: `${viaPlayit ? viaPlayit + ' ' : ''}Im Router freigegeben, aber der Anschluss hat keine eigene öffentliche IPv4-Adresse (${router.external}). Von außen kommt so niemand drauf. Nimm playit.gg.` };
      }
      return { state: 'ok', router, note: viaPlayit
        ? `${viaPlayit} Darum läuft ${g.name} nicht über playit.gg, sondern ganz über den Router: Port ${list} ist dort freigegeben.`
        : `Port ${list} im Router freigegeben` };
    } catch (e) {
      return { state: 'fail', note: viaPlayit
        ? `${viaPlayit} Auch die Freigabe im Router hat nicht geklappt: ${e.message}`
        : `${e.message}. Gib den Port im Router von Hand frei oder stell unter „Erreichbarkeit“ auf playit.gg um.` };
    }
  }
  app.post('/api/g/:id/reach', wrap(req => choose(req.params.id, req.body?.mode)));
  app.post('/api/zerotier', wrap(req => {
    const network = String(req.body?.network || '').trim().toLowerCase();
    if (network && !zerotier.validNetwork(network)) throw new Error('Die Network ID hat 16 Zeichen aus 0-9 und a-f');
    store.save({ zerotierNetwork: network });
    playit.events.emit('change');
  }));

  // One table of all servers, for crash restarts, autostart and the schedule.
  const servers = {};
  for (const g of Object.values(GAMES)) servers[g.id] = { ...g.proc, name: g.name, start: () => startGame(g.id), stop: g.stop };
  const { orphansGone } = require('./proc');
  const hooks = notify.notifier.wire(GAMES, { restartOn: id => supervisor.get(id).restart, playit });
  supervisor.watch(servers, { scheduled: schedule.scheduled, ready: orphansGone, onCrash: hooks.crash });
  schedule.run(servers, { ready: orphansGone });
  const known = id => server(id).id;

  // ---------- Schedule ----------
  app.get('/api/schedule', wrap(() => {
    const entries = Array.isArray(store.get().schedule) ? store.get().schedule : [];
    return { entries, problems: schedule.problems(entries), serverTime: new Date().toTimeString().slice(0, 5) };
  }));
  app.post('/api/schedule', wrap(req => { store.save({ schedule: schedule.validate(req.body?.entries) }); }));

  // ---------- Resources (gear, bottom right) ----------
  app.get('/api/settings', wrap(() => ({
    cpus: resources.cpus(), totalMb: resources.totalMb(),
    features: { discordBot: process.env.MXB_DISCORD_BOT !== '0' }, // the page only asks for the bot section when this is on
    games: Object.values(GAMES).map(g => ({ id: g.id, name: g.name, ...resources.get(g.id), ram: !['mxbikes', 'beammp'].includes(g.id) })), // MX Bikes under Wine and BeamMP have no RAM setting
  })));
  // Discord webhook: the URL is write-only, the page only learns whether one is set and its last 4 characters.
  app.get('/api/notify', wrap(() => notify.view()));
  app.post('/api/notify', wrap(req => notify.save(req.body || {})));
  app.post('/api/notify/test', wrap(async req => {
    const url = req.body?.webhook ? String(req.body.webhook).trim() : undefined;
    if (url !== undefined && !notify.valid(url)) throw new Error('Das ist keine Discord-Webhook-URL');
    const status = await notify.notifier.test(url);
    return { ok: status < 300, status };
  }));
  app.post('/api/settings/resources', wrap(req => resources.set(known(String(req.body?.id || '')), req.body || {})));

  // scheduled: the page says "Zeitplan hat Vorrang" next to "start with the machine"
  app.get('/api/g/:id/autostart', wrap(req => ({ ...supervisor.get(known(req.params.id)), scheduled: schedule.scheduled(known(req.params.id)) })));
  app.post('/api/g/:id/autostart', wrap(req => supervisor.set(known(req.params.id), req.body || {})));

  // ---------- One button per game: install, make reachable, start ----------
  app.post('/api/g/:id/auto', wrap(req => {
    const g = get(req.params.id);
    const id = `auto-${g.id}`;
    if (jobs.get(id)?.state === 'lädt' || jobs.get(`install-${g.id}`)?.state === 'lädt') throw new Error('Läuft schon');
    const steps = [
      { key: 'install', name: `${g.name} installieren` },
      { key: 'reach', name: 'Erreichbar machen' },
      { key: 'start', name: 'Server starten' },
    ];
    const update = patch => job(id, { id, title: `${g.name} einrichten`, steps, ...patch });
    const step = (key, state, note = '') => { Object.assign(steps.find(x => x.key === key), { state, note }); update({}); };
    update({ state: 'lädt', progress: 0, error: '' });
    (async () => {
      const tag = key => e => { throw Object.assign(e, { step: key }); };
      step('install', 'run');
      if (g.checks().missing?.length) throw Object.assign(new Error(`Es fehlt: ${g.checks().missing.join(', ')}`), { step: 'install' });
      if (g.checks().installed) step('install', 'skip', 'schon installiert');
      else {
        // progress only, so jobs.js can throttle the per-chunk ticks (the job already holds id, title, steps)
        const v = await g.install(p => job(id, { progress: p }), t => step('install', 'run', t)).catch(tag('install'));
        step('install', 'ok', v);
      }

      step('reach', 'run');
      const r = await makeReachable(g.id);
      const address = r.playit ? r.address : '';
      step('reach', r.state, r.note);

      step('start', 'run');
      let note = '';
      if (g.autoLineup) { try { note = g.autoLineup(); } catch (e) { tag('start')(e); } }
      if (g.proc.status().running) step('start', 'skip', 'läuft schon');
      else { await startGame(g.id).catch(tag('start')); step('start', 'ok', note); }
      update({ state: 'fertig', progress: 1, address });
    })().catch(e => {
      const st = steps.find(x => x.key === e.step) || steps.find(x => x.state === 'run');
      if (st) { st.state = 'fail'; st.note = publicMessage(e); }
      update({ state: 'fehler', error: publicMessage(e) });
    });
    return { id };
  }));

  // ---------- Connection check and text to share with friends ----------
  const tcpOpen = port => new Promise(resolve => {
    const sock = net.connect({ host: '127.0.0.1', port, timeout: 1500 });
    const done = ok => { sock.destroy(); resolve(ok); };
    sock.on('connect', () => done(true));
    sock.on('error', () => done(false));
    sock.on('timeout', () => done(false));
  });

  app.get('/api/g/:id/check', wrap(async req => {
    const id = known(req.params.id);
    const checks = [];
    const add = (name, ok, note = '') => checks.push({ name, ok, note });
    const running = servers[id].status().running;
    add('Server läuft', running, running ? '' : 'Erst starten.');

    const g = GAMES[id];
    const info = playit.gameInfo(id);
    let address = info.on ? Object.values(info.ports || {})[0]?.address : zeroTierAddress(g);
    const viaZeroTier = id === 'mxbikes' && zerotier.picked();
    let password = '', join = '', needs = '';
    if (id === 'mxbikes') {
      // MX Bikes speaks UDP only; live timing answering shows the server is up
      const live = g.liveState();
      if (running) add('Server antwortet', !!live?.connected, live?.connected ? '' : 'Das Live-Timing antwortet nicht. Vielleicht startet der Server noch.');
      password = g.password();
    } else {
      for (const p of g.routerPorts().filter(p => p.proto === 'tcp')) {
        if (running) add(`Port ${p.port} (TCP) offen`, await tcpOpen(p.port), 'Der Server nimmt auf diesem Port noch keine Verbindungen an.');
      }
      password = String(g.settingsFields().find(x => x.key === 'password')?.value || '');
      if (g.lineup) {
        const l = g.lineup();
        const t = l.tracks.find(x => x.id === l.track);
        const cars = l.cars.filter(c => c.slots).map(c => c.name);
        if (t) needs = `Du brauchst die Strecke „${t.name}“ und diese Autos: ${cars.join(', ')}`;
      }
    }

    if (info.on) {
      const agentOk = playit.status().agent.running;
      add('playit-Agent läuft', agentOk, agentOk ? '' : 'Den Server einmal stoppen und starten.');
      if (agentOk) {
        const pg = await playit.pingPlayit(true).catch(() => null);
        if (pg) add(`Verbindung zu playit.gg${pg.api === null ? '' : ` (${pg.api} ms, Schwankung ${pg.jitter} ms, Verluste ${pg.loss} %)`}`, pg.level !== 'hoch' && pg.api !== null, pg.api === null ? 'playit.gg ist vom Server aus nicht erreichbar. Prüf die Internetverbindung des Servers.' : pg.hint);
      }
      try {
        const run = await playit.api('/v1/agents/rundata');
        const mine = run.tunnels.filter(t => t.name.startsWith(`panel-${id}-`));
        const off = mine.find(t => t.disabled_reason);
        add('Tunnel bei playit.gg aktiv', mine.length > 0 && !off, off ? `Abgeschaltet: ${off.disabled_reason}` : mine.length ? '' : 'Kein Tunnel gefunden. Unter „Erreichbarkeit“ neu anlegen.');
      } catch (e) { add('Tunnel bei playit.gg aktiv', false, e.message); }
      // A tunnel without its own local port forwards to the same port as the public one: the game must use it.
      const have = new Set(g.routerPorts().map(p => p.port));
      const wrong = g.tunnels().filter(t => t.localPort == null).flatMap(t => [t.key, ...Object.keys(t.extra || {})]).map(k => info.ports?.[k]?.port).filter(p => p && !have.has(p));
      // BeamMP's tunnel has a local port of its own: nothing to compare, so no row that would always be green
      if (g.tunnels().some(t => t.localPort == null)) add('Server nutzt den Port des Tunnels', !wrong.length, wrong.length
        ? `Der Tunnel leitet auf Port ${wrong.join(', ')}, der Server ist auf einen anderen eingestellt. Klick unter „Erreichbarkeit“ auf „Tunnel prüfen“ und starte den Server danach neu.` : '');
      // Content Manager reads the server info over HTTP at the same IP as the game: do what it does, through the public address
      const http = info.ports?.http?.address, game = info.ports?.game?.address;
      if (running && http && game) {
        const ip = h => require('dns').promises.lookup(String(h).replace(/:\d+$/, ''), { family: 4 }).then(r => r.address, () => '');
        const [a, b] = await Promise.all([ip(game), ip(http)]);
        if (a && b) add('HTTP- und Spiel-Tunnel haben dieselbe IP', a === b, a === b ? '' : `Spiel: ${a}, HTTP: ${b}. Der Link für Content Manager braucht eine IP für beides. Hol die Tunnel unter „Erreichbarkeit“ neu.`);
        const r = await fetch(`http://${http}/INFO`, { signal: AbortSignal.timeout(6000) }).then(x => x.ok ? 'ok' : `Antwort ${x.status}`).catch(e => e.name === 'TimeoutError' ? 'Keine Antwort (Zeitlimit)' : e.message);
        add('Content Manager kann die Server-Infos abrufen', r === 'ok', r === 'ok' ? '' : `${r}. Prüf, ob der HTTP-Tunnel bei playit.gg besteht (TCP braucht Premium) und der Server auf dem Tunnel-Port läuft.`);
      }
    } else if (viaZeroTier) {
      add('ZeroTier verbunden', !!address, address ? '' : 'Noch nicht beigetreten oder noch nicht freigeschaltet. Die Anleitung steht unter „Erreichbarkeit“.');
    } else if (process.platform !== 'win32') {
      // Without playit: ask the router (read only) whether the port is forwarded here; a private address means CGNAT.
      try {
        const p = g.routerPorts()[0];
        const r = await upnp.checkPort(p.port, undefined, p.proto.toUpperCase());
        add('Portfreigabe im Router', r.mapped && !r.cgnat, r.cgnat ? 'Keine eigene öffentliche IPv4-Adresse (CGNAT). Nimm playit.gg.'
          : r.other ? `Der Port ist im Router an ein anderes Gerät (${r.other}) vergeben.`
            : r.mapped ? '' : 'Der Router meldet keine Freigabe. Klick unter „Erreichbarkeit“ auf „Über den Router“. Wenn du den Port von Hand freigegeben hast, kann es trotzdem gehen, manche Router melden das nicht.');
        if (r.external && !r.cgnat) address = `${r.external}:${p.port}`;
      } catch (e) { add('Portfreigabe im Router', false, `${e.message}. Wenn du den Port von Hand freigegeben hast, kann es trotzdem gehen.`); }
    }

    // only now: in router mode the address is known after asking the router
    if (g.joinLink && address) join = await g.joinLink(address).catch(() => '');
    const hint = viaZeroTier ? 'Nur mit ZeroTier: demselben ZeroTier-Netz beitreten und freischalten lassen. Dann die Datei ZeroTier-Vorrang.bat starten: Der Server steht im Spiel unter „Race“ → „Local“. Ohne die Datei geht in Steam die Startoption -directconnect mit dieser Adresse (nur ohne Beitrittspasswort).' : g.connectHint(address || null);
    const share = [
      `${g.name}-Server`,
      address ? `Adresse: ${address}` : 'Adresse: (noch keine öffentliche Adresse)',
      password ? `Passwort: ${password}` : '',
      join ? `Beitreten mit Content Manager: ${join}` : '',
      hint,
      needs,
    ].filter(Boolean).join('\n');
    const bad = checks.find(c => !c.ok);
    const verdict = bad ? `${bad.name}${bad.note ? `: ${bad.note}` : ''}` : 'Alles in Ordnung';
    return { checks, share, address, join, verdict, zeroTierFile: viaZeroTier && !info.on && !!address, joinFile: !!g.joinFile && !!address && (!!playit.gameInfo(g.id).on || !!zeroTierAddress(g)),
      joinUrl: g.joinUrl && address && (playit.gameInfo(g.id).on || zeroTierAddress(g)) ? await g.joinUrl(address).catch(() => '') : '' }; // in router mode the game list works and the file would be refused
  }));

  // MX Bikes: Beitreten.bat with the playit address as IP (the in-game server list cannot reach a server behind a tunnel)
  app.get('/api/g/:id/join-file', async (req, res) => {
    try {
      const g = server(req.params.id); // not get(): MX Bikes is the one game with a join file
      if (!g.joinFile) throw new Error('Gibt es für dieses Spiel nicht');
      const info = playit.gameInfo(g.id);
      const text = await g.joinFile(info.on ? Object.values(info.ports || {})[0]?.address : zeroTierAddress(g));
      res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="Beitreten.bat"' }).send(text);
    } catch (e) { res.status(400).json({ error: publicMessage(e) }); }
  });

  // MX Bikes over ZeroTier: the file that makes the server show up under „Race“ → „Local“
  app.get('/api/zerotier/local-file', (req, res) => {
    if (!zerotier.address()) return res.status(400).json({ error: 'Diese Datei gibt es nur, wenn „ZeroTier verwenden“ ausgewählt und der Server im Netz ist' });
    res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${zerotier.BAT_NAME}"` }).send(zerotier.bat());
  });

  playit.onLinked(id => choose(id, 'playit')); // right after the claim: tunnels for the game the user linked from
  if (playit.status().linked) playit.startAgent().catch(e => console.error('playit:', e.message));
  if (process.platform !== 'win32') playit.resumeClaim();
  return { GAMES, startGame, makeReachable, renewRouter };
};
