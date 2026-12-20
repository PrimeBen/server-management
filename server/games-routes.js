// Routes shared by all game servers (start/stop, reachability, connection check, autostart, schedule, resources)
// and the game page of Minecraft and Assetto Corsa. Every module in server/games/ has the same server shape:
// id, name, proc { events, log, push, status, wasStopped }, start, stop, routerPorts, tunnels, applyPublicPorts,
// usePlayit, connectHint. MX Bikes has its own pages (mxbikes-routes.js) instead of the generic game page.
const fs = require('fs');
const net = require('net');
const path = require('path');
const store = require('./store');
const playit = require('./playit');
const upnp = require('./upnp');
const supervisor = require('./supervisor');
const schedule = require('./schedule');
const resources = require('./resources');

// Order matters: settings list and CPU-core assignment (resources.js) follow it.
const GAMES = { mxbikes: require('./games/mxbikes') };
for (const id of ['minecraft', 'assetto']) {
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
      // before the install only the version choice, so the first install already gets the wanted one
      settings: checks.installed ? g.settingsFields() : g.settingsFields().filter(x => /^(version|mcVersion)$/.test(x.key)),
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

  // Every start goes through here (buttons, schedule, autostart, crash restart).
  async function startGame(id) {
    const g = server(id);
    // two servers on one port would fail in confusing ways
    const clash = g.routerPorts().find(a => otherPorts(g.id).some(b => a.port === b.port && a.proto === b.proto));
    if (clash) throw new Error(`Port ${clash.port} wird schon von einem anderen laufenden Server benutzt`);
    g.start();
    // not awaited: a slow first download of the agent must not hold up or fail the start (or outlive a Stop)
    if (playit.gameInfo(g.id).on) playit.startAgent().catch(e => g.proc.push(`[Panel] playit: ${e.message}`));
  }
  app.post('/api/g/:id/start', wrap(req => startGame(req.params.id)));
  app.post('/api/g/:id/stop', wrap(req => server(req.params.id).stop()));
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
    if (jobs.get(jid)?.state === 'lädt') throw new Error('Läuft schon'); // a double click would install it twice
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
  for (const g of PAGED) g.backups?.startDailyBackups?.() ?? g.startDailyBackups?.();

  // ---------- Reachability: playit.gg or router ----------
  app.get('/api/playit', wrap(() => playit.status()));
  app.post('/api/playit/claim', wrap(req => {
    if (process.platform === 'win32') throw new Error('playit läuft nur auf dem Linux-Server, nicht in der Vorschau unter Windows');
    const id = String(req.body?.game || '');
    return playit.startClaim(Object.hasOwn(GAMES, id) ? id : null);
  }));
  app.post('/api/playit/claim/cancel', wrap(() => { playit.cancelClaim(); }));
  app.post('/api/playit/agent', wrap(() => playit.startAgent()));
  app.post('/api/playit/reset', wrap(async () => {
    for (const g of Object.values(GAMES)) if (playit.gameInfo(g.id).on) g.usePlayit(false);
    await playit.reset();
  }));

  // mode: 'playit' or 'router'. For playit the game moves to the public port playit hands out.
  async function reach(id, mode) {
    const g = server(id);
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
    if (g.id === 'mxbikes') store.save({ upnp: true }); // MX Bikes renews the router lease on every start
    return { router: results[0] };
  }
  app.post('/api/g/:id/reach', wrap(req => reach(req.params.id, req.body?.mode)));

  // One table of all servers, for crash restarts, autostart and the schedule.
  const servers = {};
  for (const g of Object.values(GAMES)) servers[g.id] = { ...g.proc, name: g.name, start: () => startGame(g.id), stop: g.stop };
  supervisor.watch(servers);
  schedule.run(servers);
  const known = id => server(id).id;

  // ---------- Schedule ----------
  app.get('/api/schedule', wrap(() => ({ entries: store.get().schedule || [], serverTime: new Date().toTimeString().slice(0, 5) })));
  app.post('/api/schedule', wrap(req => { store.save({ schedule: schedule.validate(req.body?.entries, Object.keys(GAMES)) }); }));

  // ---------- Resources (gear, bottom right) ----------
  app.get('/api/settings', wrap(() => ({
    cpus: resources.cpus(), totalMb: resources.totalMb(),
    games: Object.values(GAMES).map(g => ({ id: g.id, name: g.name, ...resources.get(g.id), ram: g.id !== 'mxbikes' })), // MX Bikes under Wine has no RAM setting
  })));
  app.post('/api/settings/resources', wrap(req => resources.set(known(String(req.body?.id || '')), req.body || {})));

  app.get('/api/g/:id/autostart', wrap(req => supervisor.get(known(req.params.id))));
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
      let address = '';
      if (process.platform === 'win32') step('reach', 'skip', 'nur auf dem Linux-Server');
      else if (playit.status().linked) {
        try { address = (await reach(g.id, 'playit')).address; step('reach', 'ok', `über playit.gg: ${address}`); }
        catch (e) {
          // e.g. Assetto Corsa without playit Premium: fall back to the router
          const r = await reach(g.id, 'router').catch(() => null);
          step('reach', r ? 'ok' : 'fail', `${e.message}${r ? ' Stattdessen ist der Port im Router freigegeben.' : ''}`);
        }
      } else {
        const r = await reach(g.id, 'router').catch(e => ({ error: e.message }));
        step('reach', r.error ? 'fail' : 'ok', r.error ? `${r.error}. Unter „Erreichbarkeit“ playit.gg verbinden oder den Port im Router freigeben.` : 'Port im Router freigegeben');
      }

      step('start', 'run');
      let note = '';
      if (g.autoLineup) { try { note = g.autoLineup(); } catch (e) { tag('start')(e); } }
      if (g.proc.status().running) step('start', 'skip', 'läuft schon');
      else { await startGame(g.id).catch(tag('start')); step('start', 'ok', note); }
      update({ state: 'fertig', progress: 1, address });
    })().catch(e => {
      const st = steps.find(x => x.key === e.step) || steps.find(x => x.state === 'run');
      if (st) { st.state = 'fail'; st.note = e.message; }
      update({ state: 'fehler', error: e.message });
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
    let address = info.on ? Object.values(info.ports || {})[0]?.address : '';
    let password = '', join = '', needs = '';
    const hint = g.connectHint(address || null);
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
      if (g.joinLink && address) join = await g.joinLink(address).catch(() => '');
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
      try {
        const run = await playit.api('/v1/agents/rundata');
        const mine = run.tunnels.filter(t => t.name.startsWith(`panel-${id}-`));
        const off = mine.find(t => t.disabled_reason);
        add('Tunnel bei playit.gg aktiv', mine.length > 0 && !off, off ? `Abgeschaltet: ${off.disabled_reason}` : mine.length ? '' : 'Kein Tunnel gefunden. Unter „Erreichbarkeit“ neu anlegen.');
      } catch (e) { add('Tunnel bei playit.gg aktiv', false, e.message); }
    } else if (process.platform !== 'win32') {
      // Without playit: ask the router for the public address; a private one means CGNAT.
      try {
        const port = g.routerPorts()[0].port;
        const r = await upnp.openPort(port, undefined, [...new Set(g.routerPorts().filter(p => p.port === port).map(p => p.proto.toUpperCase()))]);
        add('Portfreigabe im Router', !r.cgnat, r.cgnat ? 'Keine eigene öffentliche IPv4-Adresse (CGNAT). Nimm playit.gg.' : '');
        if (r.external && !r.cgnat) address = `${r.external}:${port}`;
      } catch (e) { add('Portfreigabe im Router', false, `${e.message}. Wenn du den Port von Hand freigegeben hast, kann es trotzdem gehen.`); }
    }

    const share = [
      `${g.name}-Server`,
      address ? `Adresse: ${address}` : 'Adresse: (noch keine öffentliche Adresse)',
      password ? `Passwort: ${password}` : '',
      join ? `Beitreten mit Content Manager: ${join}` : '',
      hint,
      needs,
    ].filter(Boolean).join('\n');
    return { checks, share, address, join };
  }));

  playit.onLinked(id => reach(id, 'playit')); // right after the claim: tunnels for the game the user linked from
  if (playit.status().linked) playit.startAgent().catch(e => console.error('playit:', e.message));
  if (process.platform !== 'win32') playit.resumeClaim();
  return { GAMES, startGame };
};
