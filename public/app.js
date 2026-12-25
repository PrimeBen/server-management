const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Links from the network (mod pages, playit, join links): only http(s) may become an href, never javascript:
const safeUrl = u => (/^https?:\/\//i.test(String(u)) ? String(u) : '#');

// Concurrent identical GETs (SSE bursts, quick navigation) share one request.
const inflight = new Map(), early = new Map(); // early: asked before the login check answered
function api(path, opts) {
  if (opts) { inflight.clear(); early.clear(); return request(path, opts); } // reads after a write must not reuse an older request
  const first = early.get(path);
  if (first) { early.delete(path); return first; }
  if (!inflight.has(path)) inflight.set(path, request(path, {}).finally(() => inflight.delete(path)));
  return inflight.get(path);
}
async function request(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      headers: opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch { throw new Error('Panel nicht erreichbar. Prüf die Verbindung, vielleicht startet das Panel gerade neu. Versuch es gleich noch einmal.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error(data.error || 'Bitte anmelden'); }
  if (!res.ok) throw new Error(data.error || `Das Panel antwortet mit Fehler ${res.status}. Versuche es gleich noch einmal.`);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

function setState(el, text, kind = '') {
  if (!el) return;
  if (!el.hasAttribute('role')) el.setAttribute('role', 'status');
  const cls = 'state' + (kind ? ' ' + kind : '');
  if (el.textContent === text && el.className === cls) return; // repeated SSE refreshes must not re-announce
  el.textContent = text;
  el.className = cls;
}
// Replaces markup only when it changed, so focus and open controls survive status refreshes.
const lastHTML = new WeakMap();
function setHTML(el, html) {
  if (lastHTML.get(el) === html) return;
  lastHTML.set(el, html);
  el.innerHTML = html;
}
const LOADING = '<li class="empty">Wird geladen …</li>';
function showLoading(el) { el.innerHTML = LOADING; lastHTML.delete(el); }

// Uploads with progress (fetch has no upload progress).
function upload(url, file, progressEl) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    progressEl.hidden = false;
    progressEl.value = 0;
    xhr.upload.onprogress = e => { if (e.lengthComputable) progressEl.value = e.loaded / e.total; };
    xhr.onload = () => {
      inflight.clear();
      progressEl.hidden = true;
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      xhr.status < 300 ? resolve(data) : reject(new Error(data.error || `Das Panel antwortet mit Fehler ${xhr.status}. Versuche es gleich noch einmal.`));
    };
    xhr.onerror = () => { progressEl.hidden = true; reject(new Error('Upload abgebrochen: Panel nicht erreichbar. Prüf die Verbindung und versuch es noch einmal.')); };
    xhr.send(file);
  });
}

// Upload buttons stay locked until the upload is through: a double tap would send the file twice.
function onUpload(sel, run) {
  $(sel).addEventListener('click', async e => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await run(); } finally { b.disabled = false; }
  });
}

// The bar remembers whose upload it shows, so it comes back after a visit to another game.
function uploadNote(bar, state, game, msg) {
  Object.assign($(bar).dataset, { game, msg });
  if (game === gShown) setState($(state), msg);
}
const uploadDone = bar => { delete $(bar).dataset.game; $(bar).hidden = true; };

// ---------- Login ----------
function showLogin() { early.clear(); $('#app').hidden = true; $('#login').hidden = false; $('#loginPw').focus(); }

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  const btn = $('#btnLogin');
  btn.disabled = true;
  btn.textContent = 'Wird angemeldet …';
  try {
    await post('/api/login', { password: $('#loginPw').value });
    $('#loginPw').value = '';
    sessionStorage.setItem('mxbp-tab', '1');
    boot();
  } catch (err) { $('#loginErr').textContent = err.message; }
  finally { btn.disabled = false; btn.textContent = 'Anmelden'; }
});
$('#btnLogout').addEventListener('click', async () => { await post('/api/logout'); location.reload(); });

// ---------- Live events ----------
let es;
const consoleEl = $('#console');
const appendLog = line => appendTo(consoleEl, line);
// Log lines are queued and written every 100 ms: reading scrollHeight after every line forced a layout per line, and a
// relayout of the 1200-line console on every frame cost ~30 % of the main thread under a busy log.
const LOG_MAX = 1200;
const logQueue = new Map();
function appendTo(el, line) {
  let q = logQueue.get(el);
  if (!q) { logQueue.set(el, q = []); setTimeout(() => flushLog(el), 100); } // at most 10 relayouts a second; also runs in background tabs
  q.push(line + '\n');
  if (q.length > LOG_MAX) q.shift();
}
function flushLog(el) {
  const q = logQueue.get(el);
  logQueue.delete(el);
  if (!q) return;
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  el.append(...q);
  for (let n = el.childNodes.length - LOG_MAX; n > 0; n--) el.firstChild.remove();
  if (atBottom) el.scrollTop = el.scrollHeight;
}
// Replaces the whole log at once (init, game switch); drops lines still queued for the old content.
function setLog(el, lines) {
  logQueue.delete(el);
  el.textContent = '';
  el.append(...lines.slice(-LOG_MAX).map(l => l + '\n'));
  el.scrollTop = el.scrollHeight;
}
const gameStatus = { mxbikes: { running: false } };
let currentGame = 'mxbikes';
function setStatus(s, id = 'mxbikes') {
  gameStatus[id] = s;
  if (id === 'mxbikes' && !s.running) liveSince = 0;
  renderPower();
  renderSwitch();
}
function renderPower() {
  const s = gameStatus[currentGame] || { running: false };
  $('#statusDot').classList.toggle('on', !!s.running);
  $('#statusText').textContent = sseDown ? 'Verbindung zum Panel unterbrochen …'
    : s.stopping ? 'Wird gestoppt …'
    : s.running ? `Läuft seit ${new Date(s.since).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : 'Aus';
  running = !!s.running;
  $('#btnPower').textContent = s.stopping ? 'Wird gestoppt …' : s.running ? 'Stoppen' : 'Starten';
  $('#btnPower').disabled = !!s.stopping;
  $('#btnPower').classList.toggle('primary', !s.running);
  $('#plateNum').textContent = currentGame === 'mxbikes' ? mxPort : GAME_PLATE[currentGame] || '';
}
let running = false, mxPort = 54210, sseDown = false;
const GAME_PLATE = { minecraft: 'MC', assetto: 'AC', beammp: 'BM' };
const jobs = new Map();
const JOB_SAY = { fertig: 'fertig', fehler: 'fehlgeschlagen', entpackt: 'wird entpackt', 'lädt': 'läuft' };
// Screen readers hear only state changes; the visible list is rebuilt on every progress tick.
function announceJob(j, prev) {
  if (prev?.state === j.state) return;
  $('#jobsAnnounce').textContent = `${j.title}: ${JOB_SAY[j.state] || j.state}${j.state === 'fehler' && j.error ? `. ${j.error}` : ''}`;
}
// Running jobs always, plus the newest 5 finished ones (the map is in start order, newest last).
const jobRunning = j => j.state === 'lädt' || j.state === 'entpackt';
function renderJobs() {
  const all = [...jobs.values()];
  const done = all.filter(j => !jobRunning(j)).slice(-5);
  const list = all.filter(j => jobRunning(j) || done.includes(j));
  setHTML($('#jobs'), (list.length ? '<h2 class="jobs-head">Aufgaben</h2>' : '') + list.map(j => `
    <div class="job">${jobRunning(j) ? '' : `<button class="job-x" type="button" data-job="${esc(j.id)}" aria-label="Aufgabe ausblenden" title="Ausblenden">×</button>`}<b>${esc(j.title)}</b>${j.state === 'lädt' ? esc(j.steps ? j.steps.find(x => x.state === 'run')?.name || '' : j.step || '') : ''}
      ${j.state === 'lädt' ? (j.progress || !j.bytes ? `<progress max="1" value="${j.progress || 0}"></progress>` : `${(j.bytes / 2 ** 20).toFixed(0)} MB geladen`) : ''}
      ${j.state === 'entpackt' ? 'Wird entpackt …' : ''}
      ${j.state === 'fertig' ? 'Installiert' : ''}
      ${j.state === 'fehler' ? `<p class="err">${esc(j.error)}</p>` : ''}
    </div>`).join('') + (list.filter(j => !jobRunning(j)).length > 1 ? '<button class="job-clear" type="button">Alle erledigten entfernen</button>' : ''));
}
// Running jobs have no x: the server refuses (409), the job would only come back with its next update.
$('#jobs').addEventListener('click', async e => {
  const one = e.target.closest('.job-x'), all = e.target.closest('.job-clear');
  if (!one && !all) return;
  try { await api(one ? `/api/jobs/${encodeURIComponent(one.dataset.job)}` : '/api/jobs', { method: 'DELETE' }); } catch { return; }
  if (one) jobs.delete(one.dataset.job); else for (const [id, j] of jobs) if (!jobRunning(j)) jobs.delete(id);
  renderJobsSoon();
});
let hideTimer;
document.addEventListener('visibilitychange', () => {
  clearTimeout(hideTimer);
  if (document.hidden) hideTimer = setTimeout(dropEvents, 3000); // not at once: a quick look at another tab keeps it
  else if (!es && !$('#app').hidden) { connectEvents(); renderReach(true); } // playit news are not in "init"
});
function dropEvents() { es?.close(); es = null; }
addEventListener('pagehide', dropEvents);
addEventListener('pageshow', e => { if (e.persisted && !$('#app').hidden) connectEvents(); });
function connectEvents() {
  dropEvents();
  if (document.hidden) return; // connects when the tab is looked at
  es = new EventSource('/api/events');
  // EventSource reconnects by itself and then sends init again. It gives up for good on an error answer
  // (logged out, 502 from a proxy during a panel restart): then ask whether the login is still valid.
  es.onerror = () => {
    sseDown = true;
    renderPower();
    if (es.readyState === EventSource.CLOSED) setTimeout(checkLogin, 3000);
  };
  es.addEventListener('init', e => {
    const d = JSON.parse(e.data);
    sseDown = false;
    setLog(consoleEl, d.log);
    setStatus(d.status);
    // every game: after a gap Minecraft or Assetto Corsa may have stopped meanwhile
    for (const [id, st] of Object.entries(d.games || {})) if (id !== 'mxbikes') setStatus(st, id);
    if (currentGame !== 'mxbikes') loadGame(false, undefined, true); // not fresh: a reconnect keeps unsaved input
    const setupWasRunning = jobs.has('setup') && jobRunning(jobs.get('setup'));
    const running = [...jobs.values()].filter(j => j.id !== 'setup' && jobRunning(j));
    jobs.clear(); // jobs that ended or vanished (panel restart) during the gap
    d.jobs.forEach(j => jobs.set(j.id, j));
    renderJobsSoon();
    const setup = jobs.get('setup');
    if (setup) renderSetupJob(setup);
    else if ($('#btnAuto').disabled) { // the panel restarted in the middle of the setup: the job is gone
      $('#btnAuto').disabled = false;
      $('#autoSteps').hidden = true;
      $('#autoDone').hidden = false;
      $('#autoDone').innerHTML = '<p class="err">Das Panel wurde neu gestartet, die Einrichtung ist abgebrochen. Drück noch mal auf „Alles einrichten“.</p>';
    }
    if (setupWasRunning && !(setup && jobRunning(setup))) setupEnded(setup);
    for (const was of running) { const j = jobs.get(was.id); if (j && !jobRunning(j)) { announceJob(j, was); jobEnded(j); } }
    renderLive(d.live);
  });
  es.addEventListener('live', e => renderLive(JSON.parse(e.data)));
  es.addEventListener('log', e => appendLog(JSON.parse(e.data)));
  es.addEventListener('status', e => setStatus(JSON.parse(e.data)));
  es.addEventListener('gstatus', e => { const d = JSON.parse(e.data); setStatus(d, d.game); if (d.game === currentGame) loadGameSoon(); });
  es.addEventListener('glog', e => { const d = JSON.parse(e.data); if (d.game === currentGame) appendTo($('#gConsole'), d.line); });
  es.addEventListener('playit', e => renderReach(JSON.parse(e.data)));
  es.addEventListener('job-removed', e => { jobs.delete(JSON.parse(e.data).id); renderJobsSoon(); });
  es.addEventListener('job', e => {
    const j = JSON.parse(e.data);
    const prev = jobs.get(j.id);
    announceJob(j, prev);
    if (prev && !jobRunning(prev) && jobRunning(j)) jobs.delete(j.id); // started again: newest, to the end
    jobs.set(j.id, j);
    renderJobsSoon();
    if (j.id === 'setup') {
      renderSetupJob(j);
      if (prev && jobRunning(prev) && !jobRunning(j)) setupEnded(j);
    }
    jobEnded(j);
  });
}
function jobEnded(j) {
  if (j.id === `auto-${currentGame}`) { renderSteps($('#gSteps'), j); if (j.state !== 'lädt') loadGameSoon('content'); }
  if (j.state === 'fertig' && location.hash === '#installed') loadInstalled(true);
  const pre = `content-${currentGame}-`;
  if (j.id.startsWith(pre) && j.state !== 'lädt') { // the button in the search results
    const b = [...document.querySelectorAll('#gGrid [data-ginst]')].find(x => x.dataset.ginst === j.id.slice(pre.length));
    if (b) { b.disabled = j.state === 'fertig'; b.textContent = j.state === 'fertig' ? 'Installiert' : 'Installieren'; setState($('#gSearchState'), j.state === 'fertig' ? `${j.title} ist installiert` : j.error, j.state === 'fertig' ? 'ok' : 'bad'); }
  }
  if (/^(install|content)-/.test(j.id) && j.state !== 'lädt' && currentGame !== 'mxbikes') loadGameSoon('content');
}
// The setup wrote the configuration (or was cut off): show what the server has now.
function setupEnded(j) {
  if (j?.state === 'fertig') { forgetTyped('#autoForm'); delete $('#rawCfg').dataset.typed; }
  loadSetup();
  renderReach(true);
  if (!$('#view-server').hidden) loadServer(); // its "Speichern" compares with the configuration just read
}
let loginCheck = 0;
async function checkLogin() {
  if (es?.readyState !== EventSource.CLOSED || loginCheck) return;
  loginCheck = 1;
  try {
    const r = await api('/api/me');
    if (r.authed) connectEvents(); else { es.close(); showLogin(); }
  } catch { setTimeout(checkLogin, 5000); } // panel not back yet
  finally { loginCheck = 0; }
}
// Progress ticks arrive many times a second: the job list is drawn at most once per frame.
let jobsFrame = 0;
function renderJobsSoon() { jobsFrame ||= requestAnimationFrame(() => { jobsFrame = 0; renderJobs(); }); }
// A burst of status/job events triggers one game refresh, not one per event.
let gameTimer, gameChanged;
function loadGameSoon(changed) {
  gameChanged ||= changed;
  clearTimeout(gameTimer);
  gameTimer = setTimeout(() => { const c = gameChanged; gameChanged = undefined; loadGame(false, c); }, 150);
}

$('#btnPower').addEventListener('click', async () => {
  const btn = $('#btnPower');
  const name = GAME_NAMES[currentGame] || games.find(g => g.id === currentGame)?.name || 'Den Server';
  if (running && !confirm(`${name} wirklich stoppen? Alle Spieler fliegen raus.`)) return;
  btn.disabled = true;
  setState($('#powerState'), '');
  const game = currentGame;
  try {
    if (currentGame !== 'mxbikes') return void await post(`/api/g/${currentGame}/${running ? 'stop' : 'start'}`);
    if (running) await post('/api/server/stop');
    else { await post('/api/server/start'); location.hash = '#server'; }
  } catch (e) { if (game === currentGame) setState($('#powerState'), e.message, 'bad'); }
  finally { btn.disabled = !!gameStatus[currentGame]?.stopping; }
});
$('#cmdForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('#cmdInput').value.trim();
  if (!text) return;
  try { await post('/api/server/command', { text }); $('#cmdInput').value = ''; }
  catch (err) { appendLog(`[Panel] ${err.message}`); }
});

// Skip link: focus the content without touching the hash (the router uses it).
$('#skipLink').addEventListener('click', e => { e.preventDefault(); $('#main').focus(); });

// ---------- Router ----------
const views = {
  setup: () => loadSetup(),
  live: () => { loadResults(); loadSavedAdmins(); },
  server: () => { loadServer(); loadProfiles(); loadSchedule(); renderAutostart(); loadMxBackups(true); },
  mods: () => browse.rendered === browse.kind || loadBrowse(browse.kind), // coming back keeps filter, search and scroll depth
  installed: () => loadInstalled(),
  settings: () => loadSettings(),
};
const OLD_HASHES = { tracks: 'mods', bikes: 'mods', results: 'live' }; // links from earlier versions
// aria-current needs a value: an empty attribute counts as "false" for screen readers
const setGearCurrent = on => on ? $('#gear').setAttribute('aria-current', 'page') : $('#gear').removeAttribute('aria-current');
function route() {
  let key = location.hash.slice(1);
  const g = key.match(/^g\/(\w+)(?:\/(overview|settings|world|content|backups|files))?\/?$/);
  if (g && games.some(x => x.id === g[1])) {
    let sec = g[2] || 'overview';
    if ((sec === 'world' || sec === 'files') && g[1] !== 'minecraft' || sec === 'backups' && !['minecraft', 'assetto', 'beammp'].includes(g[1])) sec = 'overview';
    const want = `#g/${g[1]}/${sec}`;
    if (location.hash !== want) history.replaceState(null, '', want);
    return routeGame(g[1], sec);
  }
  key = OLD_HASHES[key] || (key in views ? key : 'setup');
  if (key !== 'settings') selectGame('mxbikes');
  setGearCurrent(key === 'settings');
  document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== `view-${key}`; });
  document.querySelectorAll('.nav a').forEach(a => a.hash === `#${key}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  views[key]();
}
window.addEventListener('hashchange', route);

// ---------- Setup ----------
async function loadSetup() {
  let c;
  try { c = await api('/api/setup'); }
  catch (e) { return setState($('#gameState'), e.message, 'bad'); }
  const linux = c.platform !== 'win32';
  const items = [['Wine', c.wine], ['Xvfb (xvfb-run)', c.xvfb], ['Entpacker (bsdtar)', c.bsdtar]];
  $('#sysChecks').innerHTML = items.map(([n, v]) => `<li class="${v ? 'ok' : ''}">${n}${v ? '' : ' fehlt'}</li>`).join('');
  const sysOk = items.every(([, v]) => v);
  $('#sysHint').hidden = sysOk;
  const done = { system: sysOk, game: !!c.game, wine: c.winePrefix, basics: c.config };
  const steps = [...document.querySelectorAll('#steps > .step')];
  steps.forEach(el => el.classList.toggle('done', !!done[el.dataset.step]));
  setState($('#gameState'), c.game ? `Gefunden: ${c.game}` : 'Noch keine Spieldateien', c.game ? 'ok' : '');
  setState($('#wineState'), !linux ? 'Unter Windows nicht nötig' : c.winePrefix ? 'Wine ist eingerichtet' : '', c.winePrefix ? 'ok' : '');
  mxPort = c.gamePort;
  renderPower();
  $('#portLabel').textContent = c.gamePort;
  $('#ufwCmd').textContent = `sudo ufw allow ${c.gamePort}`;
  $('#ips').textContent = c.ips.join(', ') || 'unbekannt';
  routerInfo = { port: c.gamePort, ip: c.ips[0] || 'die IP des Servers' };
  renderRouter();
  if (c.game) loadBasics(c.gamePort);
  else setState($('#basicsState'), 'Die Grundeinstellungen kannst du ändern, sobald die Spieldateien installiert sind.');
}

// ---------- One-click setup ----------
$('#autoForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const btn = $('#btnAuto');
  btn.disabled = true;
  $('#autoDone').hidden = false;
  $('#autoDone').innerHTML = '<p class="muted">Wird gestartet …</p>';
  const pw = f.elements.namedItem('password');
  // no password key = the server keeps the one it has; '' (the user emptied the field) removes it
  try { await post('/api/setup/auto', { name: f.elements.namedItem('name').value, password: pw.value || pw.dataset.typed ? pw.value : undefined }); }
  catch (err) { btn.disabled = false; $('#autoDone').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
});

// Step list of a running/finished multi-step job (setup, one-button start).
function renderSteps(el, j) {
  el.hidden = false;
  setHTML(el, j.steps.map(st => {
    const loading = st.state === 'run' && !st.note && j.progress > 0 && j.progress < 1;
    const bar = loading ? `<progress max="1" value="${j.progress}"></progress>` : '';
    return `<li class="${st.state || ''}">${esc(st.name)} ${bar}${st.note ? `<small>${esc(st.note)}</small>` : ''}</li>`;
  }).join(''));
}

function renderSetupJob(j) {
  const running = j.state === 'lädt';
  $('#btnAuto').disabled = running;
  $('#autoSteps').hidden = false;
  setHTML($('#autoSteps'), j.steps.map(st => {
    const loading = st.key === 'game' && st.state === 'run' && !st.note;
    const bar = loading ? `<progress max="1" value="${j.progress || 0}"></progress> ${j.bytes ? `${(j.bytes / 1e9).toFixed(2)} GB` : ''}` : '';
    return `<li class="${st.state || ''}">${esc(st.name)} ${bar}${st.note ? `<small>${esc(st.note)}</small>` : ''}</li>`;
  }).join(''));
  const done = $('#autoDone');
  done.hidden = running;
  if (running) return;
  if (j.state === 'fehler') {
    done.innerHTML = `<p>Das hat nicht geklappt. Den Grund siehst du oben, mehr steht in der Konsole unter „Server“. Wenn das behoben ist, drück noch mal auf „Alles einrichten“. Erledigte Schritte werden übersprungen.</p>`;
    return;
  }
  const r = j.result || {};
  const host = r.upnp && r.external ? r.external : 'deine öffentliche IP';
  if (r.pick === 'zerotier') {
    done.innerHTML = `<p>Fertig. ${r.zerotier ? `Im ZeroTier-Netz ist der Server unter <code>${esc(r.zerotier)}</code> erreichbar.` : 'ZeroTier ist auf dem Server noch nicht verbunden. Die Anleitung steht unten unter „Erreichbarkeit“.'}</p>`;
    return;
  }
  done.innerHTML = r.cgnat ? `
    <p>Der Server ist eingerichtet, aber von außen kommt niemand drauf. Dein Anschluss hat keine eigene öffentliche IPv4-Adresse (CGNAT oder DS-Lite, häufig bei Kabel und Glasfaser). Verbinde unten unter „Erreichbarkeit“ playit.gg. Oder frag deinen Anbieter nach einer öffentlichen IPv4-Adresse („Dual Stack“, oft kostenlos) und drück danach noch mal auf „Alles einrichten“.</p>` : `
    <p>Fertig. Im Spiel findest du den Server im Serverbrowser unter seinem Namen. Wenn das nicht klappt, startest du MX Bikes in Steam mit der Startoption <code>-directconnect</code> und dieser Adresse (nur die IP, kein Name):</p>
    <p class="addr">${esc(host.includes(":") ? host : `${host}:${r.port}`)}</p>
    ${r.upnp ? '' : r.pick === 'playit' ? '<p>Über playit.gg hat es nicht geklappt, den Grund siehst du oben. Unter „Erreichbarkeit“ kannst du es noch mal versuchen oder auf den Router umstellen.</p>' : '<p>Das Panel konnte den Port nicht selbst freigeben. Die Anleitung für deinen Router steht unten unter „Port freigeben“. Bei einer FRITZ!Box reicht oft: unter „Internet“ → „Freigaben“ beim Server „Selbstständige Portfreigaben erlauben“ anhaken und noch mal auf „Alles einrichten“ drücken. Ohne Router geht es mit playit.gg unter „Erreichbarkeit“.</p>'}
    ${j.steps.find(x => x.key === 'start')?.state === 'ok'
      ? '<p>Der Server läuft. Weitere Strecken gibt es unter <a href="#mods">Mods finden</a>.</p>'
      : '<p>Als Nächstes: Unter <a href="#mods">Mods finden</a> eine Strecke installieren, unter <a href="#installed">Auf dem Server</a> anhaken und auf „Starten“ drücken.</p>'}`;
  if (!r.upnp && r.pick !== 'playit') {
    $('#manual').open = true;
    document.querySelector('.step[data-step="ports"]').open = true;
  }
}

onUpload('#btnGameUpload', async () => {
  const f = $('#gameFile').files[0];
  if (!f) return setState($('#gameState'), 'Erst eine ZIP-Datei auswählen', 'bad');
  setState($('#gameState'), 'Wird hochgeladen. Danach wird entpackt, das kann ein paar Minuten dauern.');
  try {
    const r = await upload(`/api/upload/game?name=${encodeURIComponent(f.name)}`, f, $('#gameProgress'));
    setState($('#gameState'), `Fertig: ${r.gameDir}`, 'ok');
    loadSetup();
  } catch (e) { setState($('#gameState'), e.message, 'bad'); }
});

$('#btnWine').addEventListener('click', async () => {
  $('#btnWine').disabled = true;
  setState($('#wineState'), 'Läuft. Die Ausgabe steht in der Konsole unter „Server“.');
  try { await post('/api/setup/wine'); setState($('#wineState'), 'Wine ist eingerichtet', 'ok'); loadSetup(); }
  catch (e) { setState($('#wineState'), e.message, 'bad'); }
  $('#btnWine').disabled = false;
});

// ---------- Router guides (menu names as the makers' help pages show them; firmware versions may differ) ----------
const ROUTERS = {
  fritz: {
    name: 'FRITZ!Box',
    open: 'Öffne <a href="http://fritz.box" target="_blank" rel="noopener">fritz.box</a> und melde dich an.',
    steps: [
      'Damit der Server immer dieselbe IP behält: Unter „Heimnetz“ → „Netzwerk“ beim Server auf Bearbeiten klicken und „Diesem Netzwerkgerät immer die gleiche IPv4-Adresse zuweisen“ anhaken.',
      'Geh zu „Internet“ → „Freigaben“ → Reiter „Portfreigaben“.',
      'Klick auf „Gerät für Freigaben hinzufügen“ und wähl den Server ({ip}) aus.',
      'Klick auf „Neue Freigabe“, wähl „Portfreigabe“ und als Anwendung „Andere Anwendung“. Bezeichnung: MX Bikes.',
      'Protokoll UDP, Port an Gerät {port} bis {port}, Port extern ebenfalls {port}. Mit OK bestätigen.',
      'Dasselbe noch einmal mit Protokoll TCP anlegen.',
      'Mit „Übernehmen“ speichern. Manche FRITZ!Boxen wollen das am Telefon oder per Taste bestätigt haben.',
    ],
  },
  speedport: {
    name: 'Telekom Speedport',
    open: 'Öffne <a href="http://speedport.ip" target="_blank" rel="noopener">speedport.ip</a> (oder 192.168.2.1). Das Gerätepasswort steht auf der Rück- oder Unterseite.',
    steps: [
      'Schalte unter „Einstellungen“ → „Ansicht“ den Expertenmodus ein, sonst fehlt der Menüpunkt.',
      'Geh zu „Internet“ → „Portfreischaltung“ → „Port-Umleitungen und Port-Weiterleitungen“.',
      'Neue Regel anlegen, ohne Vorlage. Name: MX Bikes. Gerät: der Server ({ip}).',
      'Port-Weiterleitung für UDP {port} bis {port} eintragen, dann eine zweite für TCP {port} bis {port}.',
      'Speichern. Die Regel gilt sofort.',
    ],
  },
  tplink: {
    name: 'TP-Link',
    open: 'Öffne <a href="http://tplinkwifi.net" target="_blank" rel="noopener">tplinkwifi.net</a>, bei Modem-Routern <a href="http://tplinkmodem.net" target="_blank" rel="noopener">tplinkmodem.net</a>.',
    steps: [
      'Reservier dem Server eine feste IP: „Erweitert“ → „Netzwerk“ → „DHCP-Server“ → Adressreservierung.',
      'Geh zu „Erweitert“ → „NAT-Weiterleitung“ → „Virtuelle Server“ (bei manchen Modellen „Portweiterleitung“, bei älteren „Weiterleitung“ → „Virtuelle Server“).',
      'Klick auf „Hinzufügen“. Dienstname: MX Bikes, externer Port {port}, interne IP {ip}, interner Port {port}, Protokoll „Alle“.',
      'Eintrag aktivieren und speichern.',
    ],
  },
  vodafone: {
    name: 'Vodafone Station',
    open: 'Öffne <a href="http://192.168.0.1" target="_blank" rel="noopener">192.168.0.1</a>. Benutzer: admin, das Passwort steht auf der Rückseite.',
    steps: [
      'Such im Menü nach „Port-Weiterleitung“ oder „Port Forwarding“, meist unter „Internet“ oder „Netzwerk“. Die Menüs unterscheiden sich je nach Modell.',
      'Neue Regel: lokale IP {ip}, Port {port} für UDP und TCP, extern und intern gleich.',
      'Speichern.',
    ],
    note: 'Viele Vodafone-Kabelanschlüsse haben keine eigene IPv4-Adresse (DS-Lite). Dann bietet die Station gar keine Weiterleitung an oder sie wirkt nicht. Frag bei Vodafone nach „Dual Stack“ mit öffentlicher IPv4-Adresse. Alternativ den Bridge-Modus nutzen und einen eigenen Router dahinter betreiben.',
  },
  o2: {
    name: 'o2 HomeBox',
    open: 'Öffne <a href="http://192.168.1.1" target="_blank" rel="noopener">192.168.1.1</a> und melde dich mit dem Gerätepasswort von der Unterseite an.',
    steps: [
      'Geh zu „Heimnetz“ (Home Network) → „Portweiterleitung“ (Port Forwarding). Beim o2 Homespot heißt es „Sicherheit“ → „Portfreigabe“.',
      'Mit „Neu“ eine Regel anlegen, eigenen Dienst wählen. Ziel-IP {ip}, Port {port}, Protokoll UDP und TCP.',
      'Speichern und die Regel aktivieren.',
    ],
    note: 'Bei o2-Anschlüssen per LTE/5G (Homespot) geht eine Weiterleitung meistens nicht, weil es keine eigene öffentliche IPv4-Adresse gibt.',
  },
  asus: {
    name: 'ASUS',
    open: 'Öffne <a href="http://router.asus.com" target="_blank" rel="noopener">router.asus.com</a>.',
    steps: [
      'Geh zu „WAN“ → „Virtueller Server / Portweiterleitung“ (englisch: Virtual Server / Port Forwarding).',
      'Schalte die Portweiterleitung ein (ab Werk aus).',
      'Profil hinzufügen: Name MX Bikes, Port {port}, interne IP {ip}, Protokoll „Beide“ (TCP und UDP).',
      'Speichern.',
    ],
  },
  netgear: {
    name: 'Netgear',
    open: 'Öffne <a href="http://routerlogin.net" target="_blank" rel="noopener">routerlogin.net</a>.',
    steps: [
      'Geh zu „Erweitert“ → „Erweiterte Einrichtung“ → „Port-Weiterleitung/Port-Triggering“ (englisch: ADVANCED → Advanced Setup → Port Forwarding/Port Triggering).',
      '„Port-Weiterleitung“ ausgewählt lassen und auf „Benutzerdefinierten Dienst hinzufügen“ (Add Custom Service) klicken.',
      'Name MX Bikes, Protokoll TCP/UDP, Port {port}, IP-Adresse des Servers {ip}.',
      'Übernehmen.',
    ],
  },
  other: {
    name: 'Anderer Router',
    open: 'Öffne die Router-Oberfläche. Die Adresse steht meist auf einem Aufkleber am Router, oft 192.168.0.1 oder 192.168.1.1.',
    steps: [
      'Gib dem Server eine feste IP. Der Punkt heißt meist „DHCP-Reservierung“ oder „Immer die gleiche IP zuweisen“.',
      'Such nach „Portweiterleitung“, „Portfreigabe“, „Port Forwarding“, „NAT“ oder „Virtueller Server“.',
      'Neue Regel: Ziel-IP {ip}, Port {port} extern und intern, Protokoll UDP und TCP (oder „Beide“).',
      'Speichern und, falls nötig, die Regel aktivieren.',
    ],
  },
};
let routerInfo = { port: 54210, ip: 'die IP des Servers' };
let routerKey = 'fritz';

function renderRouter() {
  $('#routerChips').innerHTML = Object.entries(ROUTERS)
    .map(([k, r]) => `<button type="button" class="chip" data-router="${k}" aria-pressed="${k === routerKey}">${r.name}</button>`).join('');
  const r = ROUTERS[routerKey];
  const fill = s => s.replaceAll('{port}', `<b>${esc(routerInfo.port)}</b>`).replaceAll('{ip}', `<b>${esc(routerInfo.ip)}</b>`);
  $('#routerGuide').innerHTML = `<p>${r.open}</p><ol>${r.steps.map(s => `<li>${fill(s)}</li>`).join('')}</ol>${r.note ? `<p class="note">${r.note}</p>` : ''}`;
}
$('#routerChips').addEventListener('click', e => {
  const k = e.target.dataset.router;
  if (k) { routerKey = k; renderRouter(); }
});

let cfgCache;
const iniGet = (sections, key) => {
  const [s, k] = key.split('.');
  const sec = sections.find(x => x.name.toLowerCase() === s.toLowerCase());
  const e = sec?.entries.find(([n]) => n.toLowerCase() === k.toLowerCase());
  return e ? e[1] : '';
};

// Only the fields the user changed go to the server: untouched keys stay as they are in the file (no blanks written
// for keys that were missing, no sections added).
function changedCfg(form) {
  const values = {};
  for (const el of form.elements) {
    if (!el.name || !el.name.includes('.') || el.closest('[hidden]')) continue;
    const was = iniGet(cfgCache.sections, el.name);
    const now = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
    if (now !== (el.type === 'checkbox' ? (was === '1' ? '1' : '0') : was)) values[el.name] = now;
  }
  return values;
}

// What the user typed and has not saved yet survives a reload of the forms; saving, a profile or a backup forgets it.
for (const f of ['#autoForm', '#basicsForm', '#cfgForm']) $(f).addEventListener('input', e => { e.target.dataset.typed = '1'; });
const forgetTyped = (...forms) => { for (const f of forms.length ? forms : ['#autoForm', '#basicsForm', '#cfgForm']) for (const el of $(f).elements) delete el.dataset.typed; };
async function loadBasics(port) {
  const submit = $('#basicsForm [type="submit"]');
  submit.disabled = true;
  try {
    cfgCache = await api('/api/config');
    const f = $('#basicsForm');
    for (const el of f.elements) if (el.name && !el.dataset.typed) el.value = el.name === 'gamePort' ? port : iniGet(cfgCache.sections, el.name);
    const a = $('#autoForm');
    if (iniGet(cfgCache.sections, 'connection.name') && !a.elements.namedItem('name').dataset.typed) a.elements.namedItem('name').value = iniGet(cfgCache.sections, 'connection.name');
    const pw = a.elements.namedItem('password');
    if (!pw.dataset.typed) pw.value = iniGet(cfgCache.sections, 'connection.password');
    submit.disabled = false;
    if ($('#basicsState').classList.contains('bad') || $('#basicsState').textContent.startsWith('Die Grundeinstellungen kannst du')) setState($('#basicsState'), '');
  } catch (e) {
    // Saving now would write blanks over the real config.
    setState($('#basicsState'), `Konfiguration nicht geladen: ${e.message}. Speichern ist gesperrt, bis sie geladen werden kann.`, 'bad');
  }
}

$('#basicsForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.querySelector('[type="submit"]').disabled) return;
  const values = changedCfg(e.target);
  const gamePort = e.target.elements.gamePort.value;
  try {
    const r = await post('/api/config', { values, gamePort });
    setState($('#basicsState'), r?.restart ? 'Gespeichert. Der neue Port gilt nach einem Neustart des Servers.' : 'Gespeichert', 'ok');
    forgetTyped('#autoForm', '#basicsForm'); // what was saved now replaces what was typed up there
    delete $('#rawCfg').dataset.typed; // the old text would undo this save
    loadSetup();
    renderReach(true); // the port named under „Erreichbarkeit“
  }
  catch (err) { setState($('#basicsState'), err.message, 'bad'); }
});

// ---------- Server settings ----------
function cfgSaveEnabled(on) {
  $('#cfgForm [type="submit"]').disabled = !on;
  $('#btnRawSave').disabled = !on;
}
async function loadServer() {
  cfgSaveEnabled(false);
  try {
    cfgCache = await api('/api/config');
    for (const el of $('#cfgForm').elements) {
      if (!el.name || el.dataset.typed) continue;
      const v = iniGet(cfgCache.sections, el.name);
      if (el.type === 'checkbox') el.checked = v === '1';
      else {
        // a stored value the list does not offer (e.g. conditions = 5) is shown and kept, not blanked
        if (el.tagName === 'SELECT' && v !== '' && ![...el.options].some(o => o.value === v)) el.add(new Option(v, v));
        el.value = v;
      }
    }
    // typed text stays only while the file behind it is unchanged, else saving it would undo the newer change
    const raw = $('#rawCfg');
    if (!raw.dataset.typed || raw.dataset.base !== cfgCache.raw) { raw.value = raw.dataset.base = cfgCache.raw; delete raw.dataset.typed; }
    if ($('#cfgState').textContent.startsWith('Konfiguration nicht geladen')) setState($('#cfgState'), '');
    showRaceLength();
    showResetTime();
    cfgSaveEnabled(true);
  } catch (e) { setState($('#cfgState'), `Konfiguration nicht geladen: ${e.message}. Speichern ist gesperrt, bis sie geladen werden kann.`, 'bad'); }
  consoleEl.scrollTop = consoleEl.scrollHeight;
}
function showRaceLength() {
  const fmt = $('[name="race.race_length_format"]').value;
  document.querySelectorAll('#raceLen [data-fmt]').forEach(l => { l.hidden = l.dataset.fmt !== fmt; });
}
$('[name="race.race_length_format"]').addEventListener('change', showRaceLength);
function showResetTime() { $('#resetTime').hidden = $('[name="reset.type"]').value !== '1'; }
$('[name="reset.type"]').addEventListener('change', showResetTime);

$('#cfgForm').addEventListener('submit', async e => {
  e.preventDefault();
  if ($('#cfgForm [type="submit"]').disabled) return;
  const values = changedCfg(e.target); // hidden race-length fields stay untouched
  try { await post('/api/config', { values }); forgetTyped('#cfgForm'); setState($('#cfgState'), 'Gespeichert. Gilt ab dem nächsten Start.', 'ok'); loadServer(); }
  catch (err) { setState($('#cfgState'), err.message, 'bad'); }
});
$('#btnRawSave').addEventListener('click', async () => {
  if (!confirm('Die ganze Konfigurationsdatei überschreiben? Die Felder oben werden dabei durch den Text ersetzt.')) return;
  try { await post('/api/config', { raw: $('#rawCfg').value }); forgetTyped(); setState($('#cfgState'), 'Datei gespeichert', 'ok'); loadServer(); }
  catch (err) { setState($('#cfgState'), err.message, 'bad'); }
});

// ---------- mxb-mods browser ----------
const TYPES = { motocross: 'Motocross', supercross: 'Supercross', enduro: 'Enduro', supermoto: 'Supermoto', arenacross: 'Arenacross', freeride: 'Freeride', replicas: 'Nachbauten', compound: 'Compound' };
const lists = {};
const browse = { kind: 'track', type: '', q: '', shown: 24, rendered: '' };
let currentItem;

async function loadBrowse(kind) {
  browse.kind = kind;
  browse.type = '';
  browse.shown = 24;
  browse.rendered = '';
  $('#search').value = browse.q = '';
  document.querySelectorAll('#kindChips .chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.kind === kind));
  $('#typeChips').setAttribute('aria-label', kind === 'track' ? 'Streckentyp' : 'Klasse');
  $('#typeChips').innerHTML = kind === 'track'
    ? [['', 'Alle'], ...Object.entries(TYPES)].map(([k, n]) => `<button class="chip" data-type="${k}" aria-pressed="${k === ''}">${n}</button>`).join('')
    : '';
  $('#grid').innerHTML = '';
  $('#btnMore').hidden = true; // else the observer sees it at the top of the empty grid and pages the old list
  if (!lists[kind]) return fetchList(kind);
  if (browse.kind !== kind) return; // the user switched to the other list meanwhile
  if (kind === 'bike') bikeChips();
  renderGrid();
}

// Search and chips keep what was chosen: the list is drawn with it once it is there.
async function fetchList(kind) {
  setState($('#browseState'), kind === 'track' ? 'Streckenliste wird von mxb-mods.com geladen. Beim ersten Mal dauert das etwa eine halbe Minute.' : 'Bikes werden von mxb-mods.com geladen …');
  try { lists[kind] = await api(`/api/mxb/${kind}`); }
  catch (e) { return setState($('#browseState'), e.message, 'bad'); }
  if (browse.kind !== kind) return;
  if (kind === 'bike') bikeChips();
  renderGrid();
}

// Bike classes (same ids and order as server/bikeclass.js; the server guesses the class from the title).
const BIKE_CLASSES = { mx1: 'MX1', mx2: 'MX2', mx3: 'MX3', c125: '125', c250: '250', c350: '350', c450: '450', c500: '500', mini: 'Minibike / Pitbike', supermoto: 'Supermoto', enduro: 'Enduro', freeride: 'Freeride', vintage: 'Vintage / Classic', electric: 'Elektro', snocross: 'Snocross', pack: 'Bike Pack', other: 'Sonstige' };
const clsRank = c => { const i = Object.keys(BIKE_CLASSES).indexOf(c); return i < 0 ? 99 : i; };
const clsName = c => BIKE_CLASSES[c] || BIKE_CLASSES.other;
function bikeChips() {
  const n = {};
  for (const i of lists.bike || []) n[i.cls] = (n[i.cls] || 0) + 1;
  $('#typeChips').innerHTML = [['', `Alle (${(lists.bike || []).length})`], ...Object.entries(BIKE_CLASSES).filter(([k]) => n[k]).map(([k, v]) => [k, `${v} (${n[k]})`])]
    .map(([k, t]) => `<button class="chip" data-type="${k}" aria-pressed="${k === ''}">${esc(t)}</button>`).join('');
}
function filtered() {
  const q = browse.q.toLowerCase();
  const bike = browse.kind === 'bike';
  const out = (lists[browse.kind] || []).filter(i => (!browse.type || (bike ? i.cls === browse.type : i.types.includes(browse.type))) && (!q || i.title.toLowerCase().includes(q)));
  // bikes: grouped by class (list order inside a class stays newest first)
  return bike ? out.map((i, n) => [i, n]).sort((a, b) => clsRank(a[0].cls) - clsRank(b[0].cls) || a[1] - b[1]).map(x => x[0]) : out;
}

const PAGE = 24;
const card = i => `
    <button class="card" data-id="${esc(i.id)}">
      ${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy" decoding="async">` : '<div class="noimg"></div>'}
      <b>${esc(i.title)}</b>
      <span>${i.cls ? `<em class="cls">${esc(clsName(i.cls))}</em> ` : ''}${esc(i.types.map(t => TYPES[t] || t).join(', ') || new Date(i.date).toLocaleDateString('de-DE'))}</span>
    </button>`;
let gridItems = [];
// Cards from..to; bikes get a class heading wherever the class changes.
function cards(from, to) {
  return gridItems.slice(from, to).map((i, n) => (browse.kind === 'bike' && (from + n === 0 || gridItems[from + n - 1].cls !== i.cls)
    ? `<h3 class="grid-group">${esc(clsName(i.cls))}</h3>` : '') + card(i)).join('');
}
function renderGrid() {
  if (!lists[browse.kind]) return void fetchList(browse.kind); // still loading, or it failed: ask (again), never show "0"
  gridItems = filtered();
  browse.rendered = browse.kind;
  setState($('#browseState'), `${gridItems.length} ${browse.kind === 'track' ? 'Strecken' : 'Bikes'}`);
  $('#grid').innerHTML = cards(0, browse.shown);
  $('#btnMore').hidden = gridItems.length <= browse.shown;
}
// Next page is appended; the cards already shown stay as they are.
function showMore() {
  const html = cards(browse.shown, browse.shown + PAGE);
  browse.shown += PAGE;
  $('#grid').insertAdjacentHTML('beforeend', html);
  $('#btnMore').hidden = gridItems.length <= browse.shown;
}

$('#typeChips').addEventListener('click', e => {
  const t = e.target.dataset.type;
  if (t === undefined) return;
  browse.type = t;
  browse.shown = 24;
  document.querySelectorAll('#typeChips .chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.type === t));
  renderGrid();
});
$('#kindChips').addEventListener('click', e => {
  const k = e.target.dataset.kind;
  if (k && k !== browse.kind) loadBrowse(k);
});
let searchTimer;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { browse.q = e.target.value.trim(); browse.shown = 24; renderGrid(); }, 150);
});
$('#btnMore').addEventListener('click', showMore);
// Scrolling near the end loads the next page by itself; the button stays for keyboard users.
new IntersectionObserver(es => { if (es[0].isIntersecting && !$('#btnMore').hidden) showMore(); }, { rootMargin: '300px' }).observe($('#btnMore'));

const HOSTS = { mega: 'MEGA', mediafire: 'MediaFire', direct: 'Direkter Link', other: 'Anderer Hoster' };

let currentKind = 'track';
$('#grid').addEventListener('click', e => {
  const card = e.target.closest('.card');
  if (card) openDetail(lists[browse.kind].find(i => i.id === Number(card.dataset.id)), browse.kind);
});

async function openDetail(item, kind) {
  currentItem = item;
  currentKind = kind;
  $('#dImg').src = currentItem.image || '';
  $('#dImg').hidden = !currentItem.image;
  $('#dTitle').textContent = currentItem.title;
  $('#dTypes').textContent = currentItem.types.map(t => TYPES[t] || t).join(', ');
  $('#dLink').href = safeUrl(currentItem.link);
  $('#dLinks').innerHTML = '<p class="muted">Download-Links werden gesucht …</p>';
  setState($('#dState'), '');
  $('#detail').showModal();
  try {
    const d = await api(`/api/mxb-details?url=${encodeURIComponent(item.link)}`);
    if (item !== currentItem) return; // another mod was opened meanwhile
    if (d.shop) return void ($('#dLinks').innerHTML = '<p>Diese Mod gibt es nur im MXB-Shop. Kauf sie dort, lade sie herunter und dann unter „Auf dem Server“ → „Eigene Datei hochladen“ hoch.</p>');
    if (!d.links.length) return void ($('#dLinks').innerHTML = '<p>Keine Download-Links gefunden. Schau auf der Seite bei mxb-mods.com nach.</p>');
    // Server versions first: that's what belongs on the server.
    const links = [...d.links].sort((a, b) => b.server - a.server);
    $('#dLinks').innerHTML = links.map((l, i) => `
      <div class="dl">
        <div>${esc(l.label || HOSTS[l.host])}${l.server ? '<span class="tag">Server-Version</span>' : ''}
          <small>${HOSTS[l.host]}</small></div>
        ${l.host === 'other'
          ? `<a class="btn" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">Selbst laden</a>`
          : `<button class="btn ${i === 0 ? 'primary' : ''}" data-url="${esc(l.url)}">Auf Server installieren</button>`}
      </div>`).join('');
  } catch (err) { if (item === currentItem) $('#dLinks').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

$('#dLinks').addEventListener('click', async e => {
  const url = e.target.dataset.url;
  if (!url) return;
  e.target.disabled = true;
  setState($('#dState'), '');
  try {
    await post('/api/mxb-install', { postUrl: currentItem.link, url, kind: currentKind, title: currentItem.title, types: currentItem.types, image: currentItem.image });
    e.target.textContent = 'Läuft, Fortschritt unter „Aufgaben“';
  } catch (err) { e.target.disabled = false; setState($('#dState'), err.message, 'bad'); }
});

// ---------- Installed mods ----------
let installed = { tracks: [], bikes: [], stockTracks: [], trackPacks: [], bikePacks: [] };
let rotation = [];
const openPacks = new Set(); // pack keys the user opened: stay open when the list is drawn again

// keep: a refresh in the background (a finished install) must not throw away a choice that is still being saved.
let saving = 0, edits = 0, switching = false, saveQueue = Promise.resolve();
let listsLoaded = false; // saving an empty page would wipe rotation and allowed bikes on the server
async function loadInstalled(keep = false) {
  for (const el of [$('#trackList'), $('#bikeList')]) if (!el.childElementCount) el.innerHTML = LOADING;
  let data;
  const before = edits;
  try { data = await api('/api/installed'); }
  catch (e) {
    for (const el of [$('#trackList'), $('#bikeList')]) if (el.querySelector('.empty')) el.innerHTML = ''; // nothing is loading any more
    return setState($('#rotState'), e.message, 'bad');
  }
  const mine = keep && (saving || switching || edits !== before);
  if (mine) data = { ...data, category: installed.category, allowedBikes: installed.allowedBikes };
  installed = data;
  listsLoaded = true;
  if (!mine) rotation = [...installed.rotation]; // tracks that aren't installed stay and show as "nicht installiert"
  renderClass();
  renderTracks();
  renderBikes();
}

// Saves run one after the other, so the last click wins.
function save(path, body, state) {
  saving++; edits++;
  return (saveQueue = saveQueue.then(async () => {
    try { await post(path, body); setState(state, 'Gespeichert. Gilt ab dem nächsten Start.', 'ok'); saving--; }
    catch (e) { saving--; await loadInstalled(); setState(state, e.message, 'bad'); }
  }));
}

const GAME_CLASSES = ['MX1 OEM', 'MX1-2T OEM', 'MX2 OEM', 'MX2-2T OEM', 'MX3 OEM', 'MX-E OEM', 'Classic MX1 OEM', 'Classic MX2 OEM']; // spelled as the game shows them
// The classes as the game names them; several go into the config with "/". None ticked = all.
// A value from an older setting stays visible as a box until it is unticked.
function renderClass() {
  const picked = (installed.category || '').split('/').filter(Boolean);
  const names = [...GAME_CLASSES, ...picked.filter(n => !GAME_CLASSES.includes(n))];
  $('#category').innerHTML = (installed.allowedBikes.length ? '<p class="muted">Zurzeit sind nur einzelne Bikes freigegeben (alte Einstellung). Ein Haken ersetzt das.</p>' : '')
    + names.map(n => `<label class="check"><input type="checkbox" value="${esc(n)}"${picked.includes(n) ? ' checked' : ''}>${esc(n)}</label>`).join('');
}
$('#category').addEventListener('change', e => {
  if (switching) return renderClass();
  if (!listsLoaded) return notLoaded($('#bikeState'));
  installed.category = [...$('#category').querySelectorAll('input:checked')].map(c => c.value).join('/');
  const hadSingle = installed.allowedBikes.length > 0;
  installed.allowedBikes = []; // the class decides alone; single bikes on top of it would lock riders out
  if (hadSingle) renderClass(); // only then: redrawing would drop the keyboard focus
  save('/api/bikes/allowed', { bikes: [], category: installed.category }, $('#bikeState'));
});

const thumb = m => m.image ? `<img class="thumb" src="${esc(m.image)}" alt="" loading="lazy">` : '<span class="thumb"></span>';
const modExtras = (m, kind) => `
  ${m.update && m.post ? `<button class="upd" data-update="${kind}" data-file="${esc(m.file)}">Update</button>` : ''}
  ${m.link ? `<a class="cat" href="${esc(safeUrl(m.link))}" target="_blank" rel="noopener">Für Spieler</a>` : ''}`;
const CAT_NAMES = { motocross: 'Motocross', supercross: 'Supercross', enduro: 'Enduro', supermoto: 'Supermoto' };

// Items of one pack (same download) are drawn once, folded under the pack's title, with one link and one delete.
function withPacks(items, packs, row, kind) {
  const done = new Set();
  return items.map(m => {
    if (!m.pack) return row(m);
    if (done.has(m.pack)) return '';
    done.add(m.pack);
    const p = packs.find(x => x.key === m.pack);
    const members = items.filter(x => x.pack === m.pack);
    const upd = members.find(x => x.update && x.post);
    return `<li class="pack"><details data-pack="${esc(p.key)}" ${openPacks.has(p.key) ? 'open' : ''}>
      <summary>
        ${thumb(p)}
        <span class="name" title="${esc(p.title)}">${esc(p.title || 'Paket')}</span>
        <span class="cat">${p.files.length} ${kind === 'bike' ? 'Bike' : 'Strecke'}${p.files.length === 1 ? '' : kind === 'bike' ? 's' : 'n'}</span>
        ${upd ? `<button class="upd" data-update="${kind}" data-file="${esc(upd.file)}">Update</button>` : ''}
        ${p.link ? `<a class="cat" href="${esc(safeUrl(p.link))}" target="_blank" rel="noopener">Für Spieler</a>` : ''}
        <button class="btn small danger solid" data-delpack="${kind}" data-key="${esc(p.key)}" data-title="${esc(p.title)}" data-count="${p.files.length}">Löschen</button>
      </summary>
      <ul class="mods sub">${members.map(x => row(x, true)).join('')}</ul>
    </details></li>`;
  }).join('');
}

function trackInfo(n) {
  const mod = installed.tracks.find(t => t.name === n);
  if (mod) return mod;
  const stock = (installed.stockTracks || []).find(t => t.name === n);
  return stock ? { ...stock, stock: true } : { name: n, file: n, missing: true };
}

function renderTracks() {
  const off = switching ? ' disabled' : '';
  const q = $('#trackQ').value.trim().toLowerCase();
  const hit = t => !q || `${t.name} ${t.title || ''}`.toLowerCase().includes(q);
  const inRot = rotation.map(trackInfo);
  const rest = installed.tracks.filter(t => !rotation.includes(t.name) && hit(t))
    .sort((a, b) => a.category.localeCompare(b.category) || (a.pack || '').localeCompare(b.pack || '') || a.name.localeCompare(b.name));
  const stockRest = (installed.stockTracks || []).filter(t => !rotation.includes(t.name) && hit(t)).map(t => ({ ...t, stock: true }));
  const row = (t, inPack) => {
    const pos = rotation.indexOf(t.name);
    const label = t.missing ? 'nicht installiert' : t.stock ? 'Aus dem Spiel' : '';
    return `<li${t.missing ? ' class="missing"' : ''}>
      <input type="checkbox" data-track="${esc(t.name)}"${off} ${pos >= 0 ? 'checked' : ''} aria-label="${esc(t.name)} in die Rotation">
      ${pos >= 0 ? `<span class="plate plate-sm">${pos + 1}</span>` : ''}
      ${inPack ? '' : thumb(t)}
      <span class="name" title="${esc(t.file)}">${esc(inPack || t.pack ? t.name : t.title || t.name)}</span>
      ${label ? `<span class="cat">${label}</span>` : ''}
      ${inPack || label ? '' : modExtras(t, 'track')}
      ${pos > 0 ? `<button class="btn small" data-up="${esc(t.name)}"${off} aria-label="Nach oben">Hoch</button>` : ''}
      ${inPack || label || pos >= 0 ? '' : `<button class="btn small danger solid" data-del="track" data-cat="${esc(t.category)}" data-file="${esc(t.file)}">Löschen</button>`}
      ${t.missing ? '' : `<button class="btn small" data-now="${esc(t.name)}"${off}>Jetzt fahren</button>`}
    </li>`;
  };
  let restHtml = '';
  for (const cat of [...new Set(rest.map(t => t.category))]) {
    restHtml += `<li class="group">${CAT_NAMES[cat] || cat}</li>` + withPacks(rest.filter(t => t.category === cat), installed.trackPacks || [], row, 'track');
  }
  const fb = installed.stockSource === 'fallback';
  if (stockRest.length) restHtml += `<li class="group">${fb ? 'Aus dem Spiel (Standardstrecken)' : 'Aus dem Spiel'}</li>`
    + `<li class="muted stock-note">${fb ? 'Namen laut PiBoSo, nicht im Spielordner gefunden' : `Gefunden in: ${esc(installed.stockFolder || '')}`}</li>`
    + stockRest.map(t => row(t)).join('');
  const chosen = inRot.some(hit) ? `<li class="group">Der Server fährt (${inRot.length}/10)</li>` + inRot.filter(hit).map(t => row(t)).join('') : '';
  $('#trackList').innerHTML = chosen + restHtml
    || `<li class="empty">${q ? 'Keine Strecke mit diesem Namen.' : 'Noch keine Strecken. Installier welche unter „Mods finden“ oder lade sie unten hoch.'}</li>`;
  if (q) document.querySelectorAll('#trackList details').forEach(d => { d.open = true; });
}
$('#trackQ').addEventListener('input', renderTracks);

// "MX1OEM_2023_KTM_450_SX-F" reads and sorts like in the game: "KTM 450 SX-F 2023". The file name stays the value.
function bikeLabel(name) {
  const m = name.match(/^MX[123E]OEM_(\d{4}|Service)_(.+)$/i);
  return m ? `${m[2].replace(/_/g, ' ')} ${m[1]}` : name;
}
// Which bikes are allowed is the class above; this list only updates and deletes them.
function renderBikes() {
  const row = (b, inPack) => `<li>
      ${inPack ? '' : thumb(b)}
      <span class="name" title="${esc(b.file)}">${esc(inPack ? bikeLabel(b.name) : b.title || bikeLabel(b.name))}</span>
      ${inPack ? '' : modExtras(b, 'bike')}
      ${inPack ? '' : `<button class="btn small danger solid" data-del="bike" data-file="${esc(b.file)}">Löschen</button>`}
    </li>`;
  const bikes = [...installed.bikes].sort((a, b) => (a.pack || '').localeCompare(b.pack || '') || bikeLabel(a.name).localeCompare(bikeLabel(b.name)));
  $('#bikeList').innerHTML = withPacks(bikes, installed.bikePacks || [], row, 'bike') || '<li class="empty">Keine Mod-Bikes installiert.</li>';
}

for (const el of [$('#trackList'), $('#bikeList')]) {
  el.addEventListener('toggle', e => {
    const key = e.target.dataset?.pack;
    if (key && !$('#trackQ').value.trim()) e.target.open ? openPacks.add(key) : openPacks.delete(key);
  }, true); // 'toggle' does not bubble
}

$('#trackList').addEventListener('change', e => {
  const n = e.target.dataset.track;
  if (!n) return;
  if (e.target.checked) {
    if (rotation.length >= 10) { e.target.checked = false; return setState($('#rotState'), 'Höchstens 10 Strecken', 'bad'); }
    rotation.push(n);
  } else rotation = rotation.filter(x => x !== n);
  save('/api/rotation', { tracks: rotation }, $('#rotState'));
  renderTracks();
});

async function onListClick(e) {
  const upd = e.target.dataset.update;
  if (upd) {
    e.preventDefault();
    const m = installed[upd === 'track' ? 'tracks' : 'bikes'].find(x => x.file === e.target.dataset.file);
    return openDetail(m.post, upd);
  }
  const now = e.target.dataset.now;
  if (now) {
    if (!listsLoaded) return notLoaded($('#rotState'));
    const out = !rotation.includes(now) && rotation.length >= 10 ? ` „${rotation[9]}“ fällt dafür aus der Rotation.` : '';
    if (!confirm(`„${now}“ jetzt fahren? Läuft der Server, startet er neu und alle Fahrer fliegen kurz raus.${out}`)) return;
    // start of the rotation; the others keep their order behind it
    const at = rotation.indexOf(now);
    const tracks = at < 0 ? [now, ...rotation].slice(0, 10) : [...rotation.slice(at), ...rotation.slice(0, at)];
    switching = true; edits++; // no second change until the server is back
    renderTracks();
    setState($('#rotState'), 'Strecke wird gewechselt …');
    try {
      await saveQueue; // a class or track just picked is on the server before it restarts
      await post('/api/rotation', { tracks });
      rotation = tracks;
      renderTracks();
      const r = await post('/api/server/restart');
      setState($('#rotState'), r.restarted ? `Server startet mit „${now}“` : `Gespeichert. „${now}“ kommt beim nächsten Start.`, 'ok');
    } catch (err) { setState($('#rotState'), err.message, 'bad'); }
    switching = false;
    renderTracks();
    return;
  }
  const up = e.target.dataset.up;
  if (up) {
    const i = rotation.indexOf(up);
    [rotation[i - 1], rotation[i]] = [rotation[i], rotation[i - 1]];
    save('/api/rotation', { tracks: rotation }, $('#rotState'));
    return renderTracks();
  }
  const pack = e.target.dataset.delpack;
  if (pack) {
    e.preventDefault(); // the button sits in the pack's <summary>: don't fold it open
    if (!confirm(`„${e.target.dataset.title}“ mit allen ${e.target.dataset.count} Dateien vom Server löschen?`)) return;
    try {
      await api(`/api/packs/${pack}?key=${encodeURIComponent(e.target.dataset.key)}`, { method: 'DELETE' });
      loadInstalled();
    } catch (err) { setState($(pack === 'track' ? '#rotState' : '#bikeState'), err.message, 'bad'); }
    return;
  }
  const kind = e.target.dataset.del;
  if (!kind) return;
  if (!confirm(`${e.target.dataset.file} wirklich vom Server löschen?`)) return;
  try {
    await api(`/api/mods/${kind}?file=${encodeURIComponent(e.target.dataset.file)}&category=${encodeURIComponent(e.target.dataset.cat || '')}`, { method: 'DELETE' });
    loadInstalled();
  } catch (err) { setState($(kind === 'track' ? '#rotState' : '#bikeState'), err.message, 'bad'); }
}
$('#trackList').addEventListener('click', onListClick);
$('#bikeList').addEventListener('click', onListClick);

const notLoaded = el => setState(el, 'Die Liste ist nicht geladen, gespeichert wurde nichts. Lade die Seite neu.', 'bad');
$('#upKind').addEventListener('change', e => { $('#upCat').hidden = e.target.value === 'bike'; });
onUpload('#btnModUpload', async () => {
  const f = $('#modFile').files[0];
  if (!f) return setState($('#modState'), 'Erst eine Datei auswählen', 'bad');
  const q = new URLSearchParams({ kind: $('#upKind').value, category: $('#upCat').value, name: f.name });
  setState($('#modState'), 'Wird hochgeladen …');
  try {
    const r = await upload(`/api/upload/mod?${q}`, f, $('#modProgress'));
    setState($('#modState'), `Installiert: ${r.placed.join(', ')}`, 'ok');
    $('#modFile').value = '';
    loadInstalled();
  } catch (e) { setState($('#modState'), e.message, 'bad'); }
});

// ---------- Live ----------
const SESSION_NAMES = { WAITING: 'Warten auf Fahrer', OPENPRACTICE: 'Freies Training', PRACTICE: 'Training', 'PRE-QUALIFY': 'Vorqualifikation', QUALIFYPRACTICE: 'Qualifikationstraining', QUALIFY: 'Qualifikation', WARMUP: 'Warm-up', RACE1: 'Rennen 1', RACE2: 'Rennen 2' };
const WEATHER_NAMES = { CLEAR: 'sonnig', CLOUDY: 'bewölkt', RAINY: 'Regen' };
const lapTime = ms => {
  if (!ms || ms <= 0) return '–';
  const m = Math.floor(ms / 60000), s = (ms % 60000) / 1000;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
};

let liveSince = 0, lastLive = null;
function renderLive(st) {
  lastLive = st;
  const tbody = $('#liveTable tbody');
  if (!st) {
    $('#liveHead').textContent = 'Der Server läuft nicht.';
    setHTML(tbody, '');
    $('#liveEmpty').hidden = false;
    return;
  }
  const parts = [];
  if (!st.connected) {
    liveSince ||= Date.now();
    parts.push(Date.now() - liveSince > 30000
      ? 'Das Live-Timing antwortet nicht. Entweder startet der Server noch oder er ist abgestürzt. Schau in die Konsole unter „Server“.'
      : 'Verbinde mit dem Live-Timing des Servers …');
  } else liveSince = 0;
  if (st.event) parts.push(`${st.event.name || 'Event'} auf ${st.event.track}`);
  if (st.session) parts.push(SESSION_NAMES[st.session.name] || st.session.name);
  if (st.weather) parts.push(`${WEATHER_NAMES[st.weather.conditions] || st.weather.conditions}, ${st.weather.temp} °C`);
  $('#liveHead').textContent = parts.join(', ') || 'Verbunden, warte auf Daten …';
  // Race: most laps first, then who finished that lap earlier. Otherwise: best lap.
  const race = /^RACE/.test(st.session?.name || '');
  const riders = Object.values(st.riders).sort(race
    ? (a, b) => b.laps - a.laps || (a.lastLapAt || Infinity) - (b.lastLapAt || Infinity) || a.num - b.num
    : (a, b) => (a.best || Infinity) - (b.best || Infinity) || a.num - b.num);
  $('#liveEmpty').hidden = riders.length > 0;
  setHTML(tbody, riders.map((r, i) => `<tr>
    <td>${(race ? r.laps : r.best) ? i + 1 : '–'}</td>
    <td>${esc(r.num)}</td>
    <td>${esc(r.name)}${r.status ? ` <span class="muted">(${esc(r.status)})</span>` : ''}</td>
    <td>${esc(r.bike)}</td>
    <td class="num">${r.laps || 0}</td>
    <td class="num">${lapTime(r.last)}</td>
    <td class="num best">${lapTime(r.best)}</td>
    <td class="acts">
      <button class="btn small" data-admin="makeadmin" data-rider="${esc(r.num)}" aria-label="${esc(r.name)} zum Admin machen">Admin</button>
      <button class="btn small" data-admin="kick" data-rider="${esc(r.num)}" aria-label="${esc(r.name)} kicken">Kicken</button>
      <button class="btn small danger" data-admin="ban" data-rider="${esc(r.num)}" aria-label="${esc(r.name)} sperren">Sperren</button>
    </td>
  </tr>`).join(''));
}

async function adminAction(body, label) {
  try {
    const r = await post('/api/admin', body);
    if (r.via === 'console') setState($('#adminState'), `${label}: über die Konsole gesendet. Ohne Verbindung zum Remote-Admin kann das Panel nicht prüfen, ob es angekommen ist.`);
    else if (r.changed === null) setState($('#adminState'), `${label}: Der Server hat den Befehl bestätigt. Das Panel sieht keine Live-Daten und kann nicht prüfen, ob die Session wechselt.`);
    else if (r.changed === false) setState($('#adminState'), `${label}: Der Server hat den Befehl bestätigt, aber die Session hat sich nicht geändert. Steht unter „Server“ → „Rennen“ der Ablauf auf „Nur freies Training“, stell ihn auf „Sessions“ und starte den Server neu. Schreib im Spiel als Admin im Chat zum Vergleich: !start race1`, 'bad');
    else setState($('#adminState'), `${label}: vom Server bestätigt${r.saved ? ', und für die nächsten Beitritte gemerkt' : ''}`, 'ok');
    if (body.action === 'makeadmin') loadSavedAdmins();
    return true;
  } catch (e) { setState($('#adminState'), e.message, 'bad'); return false; }
}
async function loadSavedAdmins() {
  const list = await api('/api/admins').catch(() => null);
  if (!list) return;
  $('#savedAdmins').hidden = !list.length;
  setHTML($('#adminList'), list.map(a => `<li><span class="name">${esc(a.name)}</span><span class="cat">${esc(a.guid)}</span><button class="btn small danger" data-unadmin="${esc(a.guid)}">Entfernen</button></li>`).join(''));
}
$('#adminList').addEventListener('click', async e => {
  const guid = e.target.dataset.unadmin;
  if (!guid) return;
  try { await api(`/api/admins?guid=${encodeURIComponent(guid)}`, { method: 'DELETE' }); }
  catch (err) { setState($('#adminState'), err.message, 'bad'); }
  loadSavedAdmins();
});
const ADMIN_LABELS = { makeadmin: 'Zum Admin machen', session: 'Session starten', trackreset: 'Strecke zurücksetzen', restart: 'Event neu starten', kick: 'Kicken', ban: 'Sperren' };
$('#view-live').addEventListener('click', e => {
  const action = e.target.dataset.admin;
  if (!action) return;
  const ask = { makeadmin: 'Diesem Fahrer Admin-Rechte geben? Er kann dann im Spiel kicken, sperren und Sessions starten, und bekommt sie bei jedem Beitritt wieder.', ban: 'Diesen Fahrer wirklich sperren?', restart: 'Das Event wirklich neu starten?', session: 'Die laufende Session beenden und die gewählte starten?' }[action];
  if (ask && !confirm(ask)) return;
  if (action === 'session') setState($('#adminState'), 'Wird gesendet …');
  adminAction({ action, rider: e.target.dataset.rider, session: $('#adminSession').value }, ADMIN_LABELS[action]);
});
$('#msgForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('#msgInput').value.trim();
  if (!text) return;
  if (await adminAction({ action: 'message', text }, 'Nachricht')) $('#msgInput').value = '';
});

// ---------- Results ----------
async function loadResults() {
  let list = [];
  if (!$('#resultList').childElementCount) $('#resultList').innerHTML = LOADING;
  try { list = await api('/api/results'); }
  catch (e) { $('#resultList').innerHTML = `<li class="err">${esc(e.message)}</li>`; return; }
  $('#resultList').innerHTML = list.length ? list.map((r, i) => `<li><button data-result="${esc(r.name)}" aria-current="${i === 0}">
      ${new Date(r.time).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}<small>${esc(r.name)}</small></button></li>`).join('')
    : '<li class="muted">Noch keine Ergebnisse. Sie erscheinen nach dem ersten fertigen Event.</li>';
  $('#resultFrame').hidden = !list.length;
  const src = list.length && `/api/results/file?name=${encodeURIComponent(list[0].name)}`;
  if (src && $('#resultFrame').getAttribute('src') !== src) $('#resultFrame').src = src; // same newest result: no reload
}
$('#resultList').addEventListener('click', e => {
  const b = e.target.closest('[data-result]');
  if (!b) return;
  document.querySelectorAll('[data-result]').forEach(x => x.setAttribute('aria-current', x === b));
  $('#resultFrame').src = `/api/results/file?name=${encodeURIComponent(b.dataset.result)}`;
});

// ---------- Profiles ----------
async function loadProfiles() {
  if (!$('#profileList').childElementCount) $('#profileList').innerHTML = LOADING;
  let list;
  try { list = await api('/api/profiles'); }
  catch (e) { $('#profileList').innerHTML = ''; return setState($('#profileState'), e.message, 'bad'); }
  $('#profileList').innerHTML = list.length ? list.map(n => `<li>
      <span class="name">${esc(n)}</span>
      <button class="btn small" data-load="${esc(n)}">Laden</button>
      <button class="btn small danger" data-delprofile="${esc(n)}">Löschen</button>
    </li>`).join('') : '<li class="empty">Noch keine Profile gespeichert.</li>';
}
$('#profileForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#profileName').value.trim();
  try {
    if ((await api('/api/profiles')).includes(name) && !confirm(`Profil „${name}“ gibt es schon. Überschreiben?`)) return;
    await post('/api/profiles', { name }); setState($('#profileState'), 'Profil gespeichert', 'ok'); $('#profileName').value = ''; loadProfiles();
  }
  catch (err) { setState($('#profileState'), err.message, 'bad'); }
});
$('#profileList').addEventListener('click', async e => {
  const load = e.target.dataset.load, del = e.target.dataset.delprofile;
  try {
    if (load) {
      if (!confirm(`Profil „${load}“ laden? Die aktuellen Einstellungen werden ersetzt.`)) return;
      await post('/api/profiles/load', { name: load });
      forgetTyped();
      setState($('#profileState'), `„${load}“ geladen. Gilt ab dem nächsten Start.`, 'ok');
      loadServer();
    } else if (del) {
      if (!confirm(`Profil „${del}“ löschen?`)) return;
      await api(`/api/profiles?name=${encodeURIComponent(del)}`, { method: 'DELETE' });
      loadProfiles();
    }
  } catch (err) { setState($('#profileState'), err.message, 'bad'); }
});

// ---------- Schedule ----------
const DAYS = [[1, 'Mo'], [2, 'Di'], [3, 'Mi'], [4, 'Do'], [5, 'Fr'], [6, 'Sa'], [0, 'So']];
let schedRowId = 0;
function schedRow(e = { game: 'mxbikes', days: [5, 6], start: '19:00', stop: '23:00' }, problem = '') {
  const id = schedRowId++;
  const div = document.createElement('div');
  div.className = 'sched-row';
  // the stored game is always an option, even if the game list is not loaded: saving must not move the row
  const game = e.game || 'mxbikes';
  const opts = [{ id: 'mxbikes', name: 'MX Bikes' }, ...games];
  if (!opts.some(g => g.id === game)) opts.push({ id: game, name: game });
  div.innerHTML = `
    <select data-f="game" aria-label="Spiel Zeile ${id + 1}">${opts.map(g =>
      `<option value="${esc(g.id)}" ${g.id === game ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
    <div class="days" role="group" aria-label="Tage">${DAYS.map(([d, n]) =>
      `<label><input type="checkbox" value="${d}" ${e.days.includes(d) ? 'checked' : ''}><span>${n}</span></label>`).join('')}</div>
    <label class="check">Start <input type="time" data-f="start" value="${esc(e.start)}" aria-label="Startzeit Zeile ${id + 1}"></label>
    <label class="check">Stopp <input type="time" data-f="stop" value="${esc(e.stop)}" aria-label="Stoppzeit Zeile ${id + 1}"></label>
    <button class="btn small danger" type="button" data-delrow>Entfernen</button>
    <small class="muted" data-overnight></small>
    ${problem ? `<p class="err">Diese Zeile ist ungültig: ${esc(problem)}</p>` : ''}`;
  $('#schedRows').append(div);
  markOvernight(div);
}
// A stop earlier than the start runs over midnight (19:00 to 18:00 is 23 hours): say so on the row.
function markOvernight(row) {
  const a = row.querySelector('[data-f="start"]').value, b = row.querySelector('[data-f="stop"]').value;
  row.querySelector('[data-overnight]').textContent = a && b && b < a ? `über Mitternacht: endet am nächsten Tag um ${b}` : '';
}
async function loadSchedule() {
  $('#btnSchedSave').disabled = true; // an empty list after a failed load would overwrite the schedule
  try {
    const s = await api('/api/schedule');
    $('#serverTime').textContent = s.serverTime;
    $('#schedRows').innerHTML = '';
    s.entries.forEach((e, i) => schedRow(e, s.problems?.[i]));
    if (!s.entries.length) $('#schedRows').innerHTML = '<p class="muted">Kein Zeitplan. Der Server läuft nur, wenn du ihn von Hand startest.</p>';
    $('#btnSchedSave').disabled = false;
    setState($('#schedState'), '');
  } catch (e) { setState($('#schedState'), `Zeitplan konnte nicht geladen werden: ${e.message} Lad die Seite neu, bevor du speicherst.`, 'bad'); }
}
$('#schedRows').addEventListener('input', e => { const r = e.target.closest('.sched-row'); if (r && e.target.type === 'time') markOvernight(r); });
$('#btnSchedAdd').addEventListener('click', () => { $('#schedRows').querySelector('p')?.remove(); schedRow(); });
$('#schedRows').addEventListener('click', e => { if (e.target.dataset.delrow !== undefined) e.target.closest('.sched-row').remove(); });
$('#btnSchedSave').addEventListener('click', async () => {
  const entries = [...document.querySelectorAll('.sched-row')].map(r => ({
    game: r.querySelector('[data-f="game"]').value,
    days: [...r.querySelectorAll('.days input:checked')].map(c => Number(c.value)),
    start: r.querySelector('[data-f="start"]').value,
    stop: r.querySelector('[data-f="stop"]').value,
  }));
  try { await post('/api/schedule', { entries }); await loadSchedule(); if (!$('#btnSchedSave').disabled) setState($('#schedState'), 'Zeitplan gespeichert', 'ok'); renderAutostart(); }
  catch (e) { setState($('#schedState'), e.message, 'bad'); }
});

// ---------- Theme ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $('#btnTheme').textContent = t === 'dark' ? 'Helles Design' : 'Dunkles Design';
}
applyTheme(localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#btnTheme').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', t);
  applyTheme(t);
});

// ---------- Server load ----------
const gb = b => (b / 1024 ** 3).toLocaleString('de-DE', { maximumFractionDigits: 1 });
async function loadSystem() {
  if (document.hidden) return; // no polling for a tab nobody looks at
  if (lastLive && !lastLive.connected) renderLive(lastLive); // lets the "no answer" hint appear without new events
  // Who is online, only while the list is on screen. A Minecraft that still loads would answer every queued "list" in its console.
  const g = gameStatus[currentGame];
  if (g?.running && $('#gPlayers').offsetParent && (currentGame !== 'minecraft' || Date.now() - g.since > 90e3)) loadPlayers();
  try {
    const s = await api('/api/system');
    // every value its own row: load and temperature are never mixed in one line
    const row = (name, value, title = '') => `<dt>${name}</dt><dd${title ? ` title="${esc(title)}"` : ''}>${value}</dd>`;
    const temps = (kind, name) => { const l = (s.temps || []).filter(t => t.kind === kind); return l.map((t, i) => row(l.length > 1 ? `${name} ${i + 1}` : name, `${t.c.toLocaleString('de-DE')} °C`, t.name)).join(''); };
    const gpus = (s.temps || []).filter(t => t.kind === 'gpu');
    setHTML($('#sys'), `
      ${row('CPU', `${Math.round(s.cpu * 100)} %`)}
      ${temps('cpu', 'CPU-Temp.')}
      ${gpus.map((g, i) => Number.isFinite(g.util) ? row(gpus.length > 1 ? `GPU ${i + 1}` : 'GPU', `${g.util} %`, g.name) + (Number.isFinite(g.memTotalMb) && Number.isFinite(g.memUsedMb) ? row('VRAM', `${gb(g.memUsedMb * 1048576)} / ${gb(g.memTotalMb * 1048576)} GB`) : '') : '').join('')}
      ${temps('gpu', 'GPU-Temp.')}
      ${row('RAM', `${gb(s.memTotal - s.memFree)} / ${gb(s.memTotal)} GB`)}
      ${temps('ram', 'RAM-Temp.')}
      ${s.games?.[currentGame] ? row('Server', `${s.games[currentGame].cpu == null ? '' : `${s.games[currentGame].cpu} % CPU, `}${gb(s.games[currentGame].rssMb * 1048576)} GB RAM`) : ''}
      ${s.disk ? row('Speicher frei', `${gb(s.disk.free)} GB`) : ''}
      ${temps('disk', 'Platten-Temp.')}
      ${temps('board', 'Mainboard')}
      ${(s.problems || []).map(p => `<dt class="warn">Achtung</dt><dd class="err">${esc(p)}</dd>`).join('')}`);
  } catch {}
}

// ---------- Start ----------
// ---------- Games (switcher top right) ----------
let games = [];
const GAME_NAMES = { mxbikes: 'MX Bikes' };
function renderSwitch() {
  setHTML($('#gameSwitch'), [{ id: 'mxbikes', name: 'MX Bikes' }, ...games].map(g =>
    `<button data-game="${g.id}" aria-pressed="${g.id === currentGame}">${esc(g.name)}${gameStatus[g.id]?.running ? '<i class="dot on"></i>' : ''}</button>`).join(''));
}
$('#gameSwitch').addEventListener('click', e => {
  const id = e.target.closest('[data-game]')?.dataset.game;
  if (!id || id === currentGame) return;
  localStorage.setItem('game', id);
  location.hash = id === 'mxbikes' ? '#setup' : `#g/${id}/overview`;
});
function selectGame(id) {
  if (id !== currentGame) setState($('#powerState'), '');
  currentGame = id;
  try { localStorage.setItem('game', id); } catch {}
  $('#navMx').hidden = id !== 'mxbikes';
  $('#navG').hidden = id === 'mxbikes';
  renderSwitch();
  renderPower();
}
let gShown = ''; // the game the page is built for; it stays while an MX Bikes page is open
// Picked files, messages and the autostart boxes belong to one game.
function resetGamePage(id) {
  for (const s of ['#gState', '#gUploadState', '#gContentState', '#gAdminState', '#gBackupState', '#gSearchState', '#luState', '#mmState', '#fState']) setState($(s), '');
  for (const s of ['#gFile', '#fFile']) $(s).value = '';
  for (const [bar, state] of [['#gProgress', '#gUploadState'], ['#fProgress', '#fState']]) {
    const mine = $(bar).dataset.game === id; // an upload of this game is still running
    $(bar).hidden = !mine;
    if (mine) setState($(state), $(bar).dataset.msg);
  }
  const a = $('[data-autostart="game"]');
  a.innerHTML = '';
  a.onchange = null;
}
function routeGame(id, sec) {
  if (id !== gShown) { resetGamePage(id); gShown = id; }
  selectGame(id);
  setGearCurrent(false);
  const g = games.find(x => x.id === id);
  $('#navG').innerHTML = [['overview', 'Übersicht'], ['settings', 'Einstellungen'], ...(id === 'minecraft' ? [['world', 'Welt & Regeln']] : []), ['content', id === 'assetto' ? 'Autos & Strecken' : 'Mods'], ...(id === 'minecraft' ? [['backups', 'Backups'], ['files', 'Dateien']] : [['backups', 'Backups']])]
    .map(([k, n]) => `<a href="#g/${id}/${k}" ${k === sec ? 'aria-current="page"' : ''}>${n}</a>`).join('');
  document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== 'view-g'; });
  document.querySelectorAll('#view-g [data-sec]').forEach(el => { el.hidden = el.dataset.sec !== sec; });
  $('#gTitle').textContent = g.name;
  // the form of another game must not stay there to be saved while (or if) this one does not load
  if (gSettingsFor.split(':')[0] !== id) { $('#gSettings').innerHTML = ''; gSettingsFor = ''; }
  $('#gCmdInput').placeholder = id === 'beammp' ? 'Befehl, z. B. say Hallo zusammen' : 'Befehl …';
  setLog($('#gConsole'), []);
  gSec = sec;
  loadGame(true);
}
let gSec = 'overview', gData = null;

// fresh = navigation: everything is rebuilt. Otherwise (SSE status/job events) only status parts are
// refreshed, so unsaved edits, focus and messages survive. changed = 'content' after uploads/deletes/installs.
let gSettingsFor = '';
async function loadGame(fresh, changed, relog) {
  const id = currentGame;
  if (id === 'mxbikes') return;
  let d;
  try { d = await api(`/api/g/${id}`); } catch (e) {
    if (gSec === 'settings' && !$('#gSettings').childElementCount) $('#gSettings').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    return setState($('#gState'), e.message, 'bad');
  }
  if (id !== currentGame) return;
  gData = d;
  setStatus(d.status, id);
  if (fresh || relog) setLog($('#gConsole'), d.log);
  const c = d.checks;
  setHTML($('#gInstallRow'), `<button class="btn primary" id="btnGAuto">${d.status.running ? 'Alles prüfen' : c.installed ? 'Einrichten und starten' : 'Alles einrichten und starten'}</button>
    ${c.installed ? '<button class="btn" id="btnGInstall">Aktualisieren</button>' : ''}`);
  renderMcPre(c, fresh);
  if (jobs.has(`auto-${id}`)) renderSteps($('#gSteps'), jobs.get(`auto-${id}`));
  else $('#gSteps').hidden = true;
  $('#gAdmin').hidden = !(id === 'minecraft' && c.installed);
  if (!$('#gAdmin').hidden && gSec === 'overview') loadAdmin();
  if (fresh || !$('[data-autostart="game"]').childElementCount) renderAutostart(); // empty: the first load had failed
  if (gSec === 'backups') loadBackups(fresh);
  if (gSec === 'world' && (fresh || (wData && !!wData.running !== !!d.status.running))) loadWorld(!fresh); // the rules are greyed while it is off
  if (gSec === 'files' && fresh) loadFiles('');
  setState($('#gState'), c.missing?.length ? `Es fehlt auf dem Server: ${c.missing.join(', ')}. Im Panel-Ordner ausführen: sudo bash install.sh` : c.installed ? `Installiert${c.version ? `: ${c.version}` : ''}${c.note ? `. ${c.note}` : ''}` : 'Noch nicht installiert', c.missing?.length ? 'bad' : c.installed ? 'ok' : '');
  $('#gUpdate').hidden = !d.updateHint?.newer;
  $('#gUpdate').textContent = d.updateHint?.note || '';
  $('#gHint').textContent = d.hint || '';
  $('#gHint').hidden = id === 'beammp' && d.playit.on; // the box below shows IP and port
  $('#gGuide').hidden = !d.guide;
  if (d.guide) {
    setHTML($('#gGuide'), d.guide.map(st => `<li class="${st.ok ? 'ok' : ''}">${st.href && !st.ok ? `<a href="${st.href}">${esc(st.name)}</a>` : esc(st.name)}${st.note ? ` <small>${esc(st.note)}</small>` : ''}</li>`).join(''));
  }
  renderReach();
  if (gSec === 'overview') loadPlayers(fresh);
  // The settings form is only rebuilt on navigation or when it switches between "not installed" and the fields.
  const settingsKey = `${id}:${!!c.installed}`;
  if (gSec === 'settings' && (fresh || gSettingsFor !== settingsKey)) { gSettingsFor = settingsKey; renderSettings(d.settings, c.installed); renderMcVersion(c); }
  else if (gSec === 'settings' && changed === 'content') renderMcVersion(c); // after a version change
  if (gSec === 'content') renderContent(d, fresh ? 'fresh' : changed);
}

$('#gInstallRow').addEventListener('click', async e => {
  if (e.target.id === 'btnGAuto') {
    try { await post(`/api/g/${currentGame}/auto`); } catch (err) { setState($('#gState'), err.message, 'bad'); }
    return;
  }
  if (e.target.id !== 'btnGInstall') return;
  try {
    if (currentGame === 'minecraft') {
      // a version change converts the world for good: ask first (fresh data, the field may just have been saved)
      const c = (await api('/api/g/minecraft')).checks;
      if (c.wanted && c.mcVersion && c.wanted !== c.mcVersion
        && !confirm(`Minecraft von ${c.mcVersion} auf ${c.wanted} wechseln?\n\nVorher macht das Panel ein Backup der Welt. Danach lässt sich die Welt nicht mehr mit ${c.mcVersion} öffnen. Mods, die es für ${c.wanted} nicht gibt, werden entfernt.`)) return;
    }
    await post(`/api/g/${currentGame}/install`); setState($('#gState'), 'Läuft, Fortschritt unter „Aufgaben“'); }
  catch (err) { setState($('#gState'), err.message, 'bad'); }
});

const lapFmt = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
async function loadLaps() {
  const box = $('#gLaps');
  box.hidden = !gData?.can?.laps;
  if (box.hidden) return;
  const id = currentGame;
  try {
    const l = await api(`/api/g/${id}/laps`);
    if (id !== currentGame) return;
    setHTML($('#gLapsBest'), l.best.length ? l.best.map((r, i) => `<li><span class="name">${i + 1}. ${esc(r.name)}</span><span class="cat">${lapFmt(r.ms)}</span></li>`).join('') : '<li class="empty">Noch keine gültige Runde.</li>');
    setHTML($('#gLapsLast'), l.last.map(r => `<li><span class="name">${esc(r.name)}${r.cuts ? ` <span class="muted">(${r.cuts}× Abkürzung)</span>` : ''}</span><span class="cat">${lapFmt(r.ms)} · ${esc(new Date(r.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }))}</span></li>`).join(''));
  } catch { box.hidden = true; }
}
$('#gLapsClear').addEventListener('click', async () => {
  if (!confirm('Alle gespeicherten Rundenzeiten löschen?')) return;
  try { await api(`/api/g/${currentGame}/laps`, { method: 'DELETE' }); loadLaps(); } catch (e) { setState($('#gState'), e.message, 'bad'); }
});

async function loadPlayers(fresh) {
  loadLaps();
  let list = [];
  if (fresh) showLoading($('#gPlayers'));
  const id = currentGame;
  try { list = await api(`/api/g/${id}/players`); }
  catch (e) { if (id !== currentGame) return; return setHTML($('#gPlayers'), `<li class="empty err">Spielerliste nicht abrufbar: ${esc(e.message)}</li>`); }
  if (id !== currentGame) return; // the Kick buttons would hit the other game
  const acts = currentGame === 'minecraft' ? n => `<span class="row-actions"><button class="link" data-act="op" data-name="${esc(n)}">OP geben</button><button class="btn small" data-act="kick" data-name="${esc(n)}">Kicken</button><button class="btn small danger" data-act="ban" data-name="${esc(n)}">Sperren</button></span>`
    : currentGame === 'beammp' ? n => `<span class="row-actions"><button class="btn small" data-act="kick" data-name="${esc(n)}">Kicken</button></span>` : () => '';
  setHTML($('#gPlayers'), list.length ? list.map(p => `<li><span class="name">${esc(p.name)}</span><span class="cat">${esc(p.car || '')}</span>${acts(p.name)}</li>`).join('')
    : `<li class="empty">${gameStatus[currentGame]?.running ? 'Gerade ist niemand online.' : 'Der Server läuft nicht.'}</li>`);
}

$('#gCmdForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('#gCmdInput').value.trim();
  if (!text) return;
  try { await post(`/api/g/${currentGame}/command`, { text }); $('#gCmdInput').value = ''; }
  catch (err) { appendTo($('#gConsole'), `[Panel] ${err.message}`); }
});

function renderSettings(fields, installed) {
  const f = $('#gSettings');
  if (currentGame === 'minecraft') fields = fields.filter(x => x.key !== 'mcVersion'); // the pickers (Übersicht before, here after the install) replace the text field
  if (!installed && !fields.length) { f.innerHTML = '<p class="muted">Installier den Server zuerst unter „Übersicht“. Dort wählst du auch die Version.</p>'; return; }
  f.innerHTML = fields.map(x => {
    const id = `gs-${x.key}`;
    const hint = x.hint ? `<span class="muted">${esc(x.hint)}</span>` : '';
    if (x.type === 'check') return `<label class="check"><input type="checkbox" name="${esc(x.key)}" ${String(x.value) === 'true' || String(x.value) === '1' ? 'checked' : ''}> ${esc(x.label)}</label>${hint}`;
    if (x.type === 'select') return `<label>${esc(x.label)} <select name="${esc(x.key)}">${x.options.map(([v, n]) => `<option value="${esc(v)}" ${String(v) === String(x.value) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>${hint}</label>`;
    return `<label>${esc(x.label)} <input name="${esc(x.key)}" type="${x.type === 'number' ? 'number' : 'text'}" value="${esc(x.value)}">${hint}</label>`;
  }).join('') + '<div><button class="btn primary">Speichern</button> <span class="muted">Gilt ab dem nächsten Start.</span></div><p class="state" id="gSetState" role="status"></p>';
}
$('#gSettings').addEventListener('submit', async e => {
  e.preventDefault();
  const values = {};
  for (const el of e.target.elements) if (el.name) values[el.name] = el.type === 'checkbox' ? String(el.checked) : el.value;
  const id = currentGame;
  try {
    await post(`/api/g/${id}/settings`, { values });
    if (id === 'beammp') { // the AuthKey leaves the field, its hint says "Gesetzt"
      const d = await api(`/api/g/${id}`);
      if (id !== currentGame) return;
      renderSettings(d.settings, true);
    }
    setState($('#gSetState'), 'Gespeichert', 'ok');
  }
  catch (err) { setState($('#gSetState'), err.message, 'bad'); }
});

const UPLOAD_HINT = {
  beammp: 'Eigene Autos, Karten und andere BeamNG-Mods als .zip, auch mehrere auf einmal. Mods von beamng.com holst du unten mit einem Klick. Nicht entpacken: BeamMP gibt die Datei so an deine Freunde weiter, sie laden sie beim Beitreten automatisch. Eine Karte wählst du danach unter „Einstellungen“.',
  assetto: 'Auto- oder Strecken-Mods als .zip, .7z oder .rar, z. B. von assettoworld.com. Das Panel behält nur, was der Server braucht. Die ZIP vom PC-Programm und Content-Manager-Pakete gehen auch.',
  minecraft: 'Eigene Mods als .jar, mehrere auf einmal, oder eine .zip mit vielen Mods. Aus einer ZIP nimmt das Panel alle .jar-Dateien, auch aus Unterordnern. Es müssen Fabric-Mods für dieselbe Minecraft-Version sein.',
};
// ['Auto: a', 'Auto: b', 'Strecke: c', 'Übersprungen: d'] -> short text, the full list only when it is short
function summarise(list) {
  if (list.length <= 4 || gShown === 'beammp') return list.join(', ');
  const n = p => list.filter(x => x.startsWith(p)).length;
  const skipped = list.filter(x => x.startsWith('Übersprungen')).map(x => x.slice(14));
  return `${n('Auto')} Autos, ${n('Strecke')} Strecken${skipped.length ? `. Übersprungen (ungültiger Ordnername): ${skipped.join(', ')}` : ''}`;
}

function renderContent(d, mode) {
  $('#gUpload').hidden = !d.can.upload;
  $('#gUploadTitle').hidden = !d.can.upload;
  $('#gLineup').hidden = d.id !== 'assetto' || !d.checks.installed;
  $('#acPc').hidden = d.id !== 'assetto';
  if (!$('#gLineup').hidden && mode) loadLineup(mode === 'fresh');
  setHTML($('#gUploadTitle'), d.id === 'assetto'
    ? 'Mods hinzufügen <a class="btn small" href="https://www.assettoworld.com/" target="_blank" rel="noopener">assettoworld.com öffnen</a>'
    : d.id === 'beammp' ? 'Mods hinzufügen <a class="btn small" href="https://www.beamng.com/resources/" target="_blank" rel="noopener">beamng.com öffnen</a>' : 'Mods hinzufügen');
  $('#gSearch').hidden = !d.can.search;
  mcModsShow(d, mode);
  $('#gUploadHint').textContent = UPLOAD_HINT[d.id] || 'Datei hochladen';
  $('#gFile').multiple = d.id !== 'assetto';
  setHTML($('#gContent'), d.content.length ? d.content.map(m => `<li><span class="name">${esc(m.name)}</span><span class="cat">${esc(m.detail || '')}</span><button class="btn small danger" data-gdel="${esc(m.id)}">Löschen</button></li>`).join('')
    : '<li class="empty">Noch nichts installiert.</li>');
  if (d.can.search && !$('#gGrid').childElementCount) gSearch();
}
let gSearchTimer;
$('#gQ').addEventListener('input', () => { clearTimeout(gSearchTimer); gSearchTimer = setTimeout(gSearch, 300); });
for (const id of ['#gCat', '#gSort']) $(id).addEventListener('change', () => gSearch());
// A text search on beamng.com reads a few list pages per request: it goes on by itself until 20 hits or the end of the list.
let gNext = 0, gSearchRun = 0, gAuto = false;
$('#gMore').addEventListener('click', () => {
  if (!gAuto) return gSearch(true);
  gAuto = false; gSearchRun++; // stop: what is shown stays, "Mehr laden" goes on from there
  $('#gMore').textContent = 'Mehr laden';
  setState($('#gSearchState'), 'Suche angehalten');
  if (!$('#gGrid [data-ginst], #gGrid .card')) $('#gGrid').innerHTML = '<p class="muted">Bisher nichts gefunden.</p>';
});
async function gSearch(more) {
  const id = currentGame;
  if (id === 'mxbikes') return;
  const run = ++gSearchRun; // a slow answer must not replace a newer one or another game's
  const stale = () => id !== currentGame || run !== gSearchRun;
  // left for another game or an MX page, no newer search: the page must not claim it is still searching
  const stopSearch = () => { if (run === gSearchRun && id === 'beammp') { gAuto = false; $('#gMore').textContent = 'Mehr laden'; setState($('#gSearchState'), 'Suche angehalten'); } };
  const q = $('#gQ').value;
  const f = `&category=${encodeURIComponent($('#gCat').value)}&sort=${encodeURIComponent($('#gSort').value)}`;
  gAuto = false;
  $('#gMore').textContent = 'Mehr laden';
  if (id === 'beammp') setState($('#gSearchState'), 'beamng.com wird gelesen …');
  let offset = more === true ? gNext : 0, found = 0, shown = more === true;
  try {
    for (;;) {
      const r = await api(`/api/g/${id}/search?q=${encodeURIComponent(q)}&offset=${offset}${f}`);
      if (stale()) return stopSearch();
      gNext = offset = r.next ?? 0;
      found += r.hits.length;
      const rest = !!r.next && r.next < r.total;
      gAuto = id === 'beammp' && !!q.trim() && rest && found < 20;
      const html = r.hits.map(h => `<div class="card">${h.icon ? `<img src="${esc(h.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer" style="aspect-ratio:1">` : '<div class="noimg" style="aspect-ratio:1"></div>'}
      <b>${esc(h.name)}</b><span>${esc(h.description || '')}</span>
      ${h.installed ? '<span class="muted">Installiert</span>' : `<button class="btn small" data-ginst="${esc(h.id)}" data-title="${esc(h.name)}">Installieren</button>`}</div>`).join('');
      if (shown) $('#gGrid').insertAdjacentHTML('beforeend', html);
      else if (html) { $('#gGrid').innerHTML = html; shown = true; }
      else $('#gGrid').innerHTML = `<p class="muted">${gAuto ? 'Suche läuft …' : 'Nichts gefunden.'}</p>`;
      $('#gMore').hidden = !rest;
      $('#gMore').textContent = gAuto ? 'Suche abbrechen' : 'Mehr laden';
      if (id === 'beammp') setState($('#gSearchState'), gAuto ? `Suche läuft … Seite ${r.next} von ${r.total}` : '');
      if (!gAuto) return;
      await new Promise(done => setTimeout(done, 1000)); // go easy on beamng.com
      if (stale()) return stopSearch();
    }
  } catch (e) {
    if (stale()) return stopSearch();
    gAuto = false;
    $('#gMore').textContent = 'Mehr laden';
    if (shown) return setState($('#gSearchState'), e.message, 'bad'); // keep what was found
    if (id === 'beammp') setState($('#gSearchState'), '');
    $('#gGrid').innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}
$('#gGrid').addEventListener('click', async e => {
  const b = e.target.closest('[data-ginst]');
  if (!b) return;
  try { await post(`/api/g/${currentGame}/content`, { id: b.dataset.ginst, title: b.dataset.title }); b.textContent = 'Wird installiert …'; b.disabled = true; setState($('#gSearchState'), `${b.dataset.title} wird installiert, Fortschritt unter „Aufgaben“`); }
  catch (err) { setState($('#gSearchState'), err.message, 'bad'); }
});
$('#gContent').addEventListener('click', async e => {
  const id = e.target.dataset.gdel;
  if (!id) return;
  const name = e.target.closest('li')?.querySelector('.name')?.textContent || id;
  if (!confirm(`„${name}“ wirklich vom Server löschen?`)) return;
  const game = currentGame;
  try {
    await api(`/api/g/${game}/content/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (game !== gShown) return;
    setState($('#gContentState'), `„${name}“ gelöscht`, 'ok'); loadGame(false, 'content');
    if (!$('#gSearch').hidden) gSearch(); // the cards there would still say "Installiert"
  } catch (err) { if (game === gShown) setState($('#gContentState'), err.message, 'bad'); }
});
onUpload('#btnGUpload', async () => {
  const picked = [...$('#gFile').files];
  if (!picked.length) return setState($('#gUploadState'), 'Erst eine Datei auswählen', 'bad');
  const game = currentGame; // switching games meanwhile must not redirect the remaining files
  uploadNote('#gProgress', '#gUploadState', game, 'Wird hochgeladen …');
  try {
    const r = [];
    for (const file of picked) { // Minecraft: several .jar or .zip files, one after the other
      if (picked.length > 1) uploadNote('#gProgress', '#gUploadState', game, `Wird hochgeladen: ${file.name} (${r.length + 1} von ${picked.length}) …`);
      const more = game === 'minecraft' && picked.slice(picked.indexOf(file) + 1).some(f => /\.jar$/i.test(f.name)) && /\.jar$/i.test(file.name);
      const sent = upload(`/api/g/${game}/upload?name=${encodeURIComponent(file.name)}${more ? '&more=1' : ''}`, file, $('#gProgress'));
      $('#gProgress').hidden = game !== gShown;
      const got = await sent;
      if (Array.isArray(got)) r.push(...got);
    }
    if (game !== gShown) return;
    setState($('#gUploadState'), r.length ? `Fertig: ${game === 'minecraft' && r.length > 1 && r.every(x => /\.jar$/.test(x)) ? `${r.length} Mods übernommen` : summarise(r)}` : 'Fertig', 'ok');
    loadGame(false, 'content');
  }
  catch (e) { if (game === gShown) { setState($('#gUploadState'), e.message, 'bad'); loadGame(false, 'content'); } } // what already arrived shows up
  finally { uploadDone('#gProgress'); }
});

// ---------- Minecraft: Dateien ----------
let fPath = '';
const fSize = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
const fJoin = name => (fPath ? `${fPath}/` : '') + name;
async function loadFiles(path) {
  const id = currentGame;
  if (id === 'mxbikes') return; // an answer arriving after the switch; routeGame loads the list again
  try {
    const d = await api(`/api/g/${id}/files?path=${encodeURIComponent(path)}`);
    if (id !== currentGame || gSec !== 'files') return;
    fPath = d.path;
    const parts = d.path ? d.path.split('/') : [];
    setHTML($('#fPath'), `<button class="link" type="button" data-fgo="">Server</button>${parts.map((p, i) => ` / <button class="link" type="button" data-fgo="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('')}`);
    setHTML($('#fList'), d.entries.map(e => `<li><span class="name">${e.dir ? `<button class="link" type="button" data-fgo="${esc(fJoin(e.name))}">${esc(e.name)}/</button>` : esc(e.name)}</span>
      <span class="cat">${e.dir ? '' : fSize(e.size)}</span>
      ${e.dir ? '' : `<a class="link" href="/api/g/${id}/files/download?path=${encodeURIComponent(fJoin(e.name))}">Herunterladen</a>`}
      <button class="btn small danger" type="button" data-fdel="${esc(e.name)}">Löschen</button></li>`).join('') || '<li class="empty">Leer.</li>');
  } catch (e) { setState($('#fState'), e.message, 'bad'); }
}
$('#fPath').addEventListener('click', e => { if (e.target.dataset.fgo !== undefined) loadFiles(e.target.dataset.fgo); });
$('#fList').addEventListener('click', async e => {
  const go = e.target.dataset.fgo, del = e.target.dataset.fdel;
  if (go !== undefined) return loadFiles(go);
  if (!del || !confirm(`„${del}“ wirklich vom Server löschen? Ordner werden mit allem darin gelöscht.`)) return;
  try { await api(`/api/g/${currentGame}/files?path=${encodeURIComponent(fJoin(del))}`, { method: 'DELETE' }); setState($('#fState'), `„${del}“ gelöscht`, 'ok'); loadFiles(fPath); }
  catch (err) { setState($('#fState'), err.message, 'bad'); }
});
onUpload('#btnFUpload', async () => {
  const picked = [...$('#fFile').files];
  if (!picked.length) return setState($('#fState'), 'Erst eine Datei auswählen', 'bad');
  const game = currentGame, dir = fPath; // where it was started, also if the user clicks elsewhere
  try {
    for (const [i, f] of picked.entries()) {
      uploadNote('#fProgress', '#fState', game, `Wird hochgeladen: ${f.name}${picked.length > 1 ? ` (${i + 1} von ${picked.length})` : ''} …`);
      const sent = upload(`/api/g/${game}/files?path=${encodeURIComponent(dir)}&name=${encodeURIComponent(f.name)}`, f, $('#fProgress'));
      $('#fProgress').hidden = game !== gShown;
      await sent;
    }
    if (game !== gShown) return;
    $('#fFile').value = '';
    setState($('#fState'), picked.length > 1 ? `${picked.length} Dateien hochgeladen` : `„${picked[0].name}“ hochgeladen`, 'ok');
    loadFiles(fPath);
  } catch (err) { if (game === gShown) setState($('#fState'), err.message, 'bad'); }
  finally { uploadDone('#fProgress'); }
});
$('#btnFMkdir').addEventListener('click', async () => {
  const name = prompt('Name des neuen Ordners:');
  if (!name) return;
  try { await post(`/api/g/${currentGame}/files/mkdir`, { path: fPath, name }); setState($('#fState'), '', ''); loadFiles(fPath); }
  catch (err) { setState($('#fState'), err.message, 'bad'); }
});

// ---------- Minecraft: import from Exaroton ----------
const impReset = () => { $('#impResult').hidden = true; setHTML($('#impResult'), ''); };
onUpload('#btnImpCheck', async () => {
  const file = $('#impFile').files[0];
  if (!file) return setState($('#impState'), 'Erst eine ZIP auswählen', 'bad');
  impReset();
  setState($('#impState'), 'Wird hochgeladen und geprüft …');
  const game = currentGame;
  try {
    const r = await upload(`/api/g/${game}/import?name=${encodeURIComponent(file.name)}`, file, $('#impProgress'));
    const box = (key, on, text) => `<label><input type="checkbox" id="${key}" ${on ? 'checked' : 'disabled'}> ${text}</label>`;
    setHTML($('#impResult'), `<p>${box('impWorld', r.world, r.world ? `Welt ersetzen${r.world.version ? ` (Minecraft ${esc(r.world.version)})` : ''}. Von der jetzigen Welt macht das Panel vorher ein Backup.` : 'Keine Welt in der ZIP')}</p>
      <p>${box('impCfg', r.configs, r.configs ? `${r.configs.count} Config-Dateien kopieren. Gleich benannte Dateien werden überschrieben.` : 'Kein Ordner „config“ in der ZIP')}</p>
      <p>${box('impSrv', r.server.length, r.server.length ? `Server-Dateien übernehmen: ${esc(r.server.join(', '))}. Gleich benannte Dateien werden überschrieben. Port und Weltordner bleiben die des Panels.` : 'Keine server.properties, Whitelist, Banliste oder Icon in der ZIP')}</p>
      ${r.note ? `<p class="warn muted">${esc(r.note)}</p>` : ''}
      <div class="row"><button class="btn primary" type="button" id="btnImpApply">Importieren</button> <button class="btn" type="button" id="btnImpCancel">Abbrechen</button></div>`);
    $('#impResult').hidden = false;
    setState($('#impState'), '');
  } catch (e) { setState($('#impState'), e.message, 'bad'); }
});
$('#impResult').addEventListener('click', async e => {
  if (e.target.id === 'btnImpCancel') {
    try { await api(`/api/g/${currentGame}/import`, { method: 'DELETE' }); } catch {} // the staging folder is cleaned on the next check anyway
    impReset();
    return setState($('#impState'), '');
  }
  if (e.target.id !== 'btnImpApply') return;
  const world = $('#impWorld').checked, configs = $('#impCfg').checked, server = $('#impSrv').checked;
  if (world && !confirm('Die Welt auf dem Server wird durch die importierte ersetzt. Das Panel sichert die jetzige vorher als Backup. Weiter?')) return;
  e.target.disabled = true;
  setState($('#impState'), 'Wird importiert …');
  const game = currentGame;
  try {
    const r = await post(`/api/g/${game}/import/apply`, { world, configs, server });
    impReset();
    if (gSec === 'files') loadFiles(fPath);
    setState($('#impState'), `Fertig: ${[r.world ? 'Welt ersetzt' : '', r.configs ? `${r.configs} Config-Dateien kopiert` : '', r.server.length ? `${r.server.join(', ')} übernommen` : ''].filter(Boolean).join(', ')}.${r.backup ? ` Die alte Welt ist im Backup „${r.backup}“.` : ''} Starte den Server neu, damit die Configs gelten.`, 'ok');
  } catch (err) { e.target.disabled = false; setState($('#impState'), err.message, 'bad'); }
});

// ---------- Minecraft: Mods-Panel und Versionswahl ----------
const MM_CATS = { adventure: 'Abenteuer', decoration: 'Dekoration', economy: 'Wirtschaft', equipment: 'Ausrüstung', food: 'Essen', 'game-mechanics': 'Spielmechanik', library: 'Bibliothek', magic: 'Magie', management: 'Verwaltung', minigame: 'Minispiel', mobs: 'Mobs', optimization: 'Leistung', social: 'Sozial', storage: 'Lagerung', technology: 'Technik', transportation: 'Transport', utility: 'Werkzeuge', worldgen: 'Weltgenerierung' };
const BM_CATS = { land: 'Autos', maps: 'Karten', parts: 'Teile und Umbauten', skins: 'Lackierungen', boats: 'Boote', sounds: 'Sounds' }; // keys: server/beamng.js
const MM_CHIP = { current: ['Aktuell', 'ok'], update: ['Update verfügbar', 'up'], uploaded: ['Hochgeladen (nicht verwaltet)', ''], disabled: ['Deaktiviert', ''] };
let mmData = null, mmBusy = false, mmAgain = null;

// Called by renderContent on every refresh: the list comes from disk (cheap); a check with Modrinth only on navigation and after jobs.
function mcModsShow(d, mode) {
  const mc = d.id === 'minecraft';
  $('#mcMods').hidden = !mc;
  $('#gInstalledTitle').hidden = $('#gContent').hidden = mc;
  $('#gCat').hidden = $('#gSort').hidden = !d.can.search;
  $('#gFindTitle').hidden = d.id !== 'beammp'; // Minecraft has its own heading
  if (d.can.search && $('#gSearch').dataset.for !== d.id) { // the search block is shared: start afresh for another game
    $('#gSearch').dataset.for = d.id;
    $('#gQ').value = ''; $('#gGrid').innerHTML = ''; $('#gMore').hidden = true; $('#gSort').value = 'relevance'; setState($('#gSearchState'), '');
    $('#gQ').placeholder = mc ? 'Mods suchen …' : 'Name oder Link von beamng.com …';
    $('#gCat').innerHTML = (mc ? '<option value="">Alle Kategorien</option>' : '') + Object.entries(mc ? MM_CATS : BM_CATS).map(([k, v]) => '<option value="' + k + '">' + v + '</option>').join('');
  }
  if (mc) loadMcMods(!!d.checks.installed && (mode === 'fresh' || mode === 'content'));
}
// note: a message that stays instead of the progress text. A plain refresh (no check) leaves the message alone.
async function loadMcMods(check, force, note) {
  if (mmBusy) return void (mmAgain = [check || mmAgain?.[0], force || mmAgain?.[1], note || mmAgain?.[2]]); // run it afterwards
  mmBusy = true;
  try {
    if (check && !note) setState($('#mmState'), 'Suche nach Updates …');
    try {
      if (check && !force) { mmData = await api('/api/g/minecraft/mods'); drawMcMods(); }
      mmData = check ? await post('/api/g/minecraft/mods/check', { force: !!force }) : await api('/api/g/minecraft/mods');
      if (check || note) setState($('#mmState'), note || (force && !mmData.mods.some(m => m.status === 'update') ? 'Alle Mods sind auf dem neuesten Stand' : ''), 'ok');
    }
    catch (e) { mmData = await api('/api/g/minecraft/mods'); setState($('#mmState'), 'Updates konnten nicht geprüft werden: ' + e.message, 'bad'); }
    drawMcMods();
  } catch (e) { setState($('#mmState'), e.message, 'bad'); }
  finally {
    mmBusy = false;
    const again = mmAgain;
    mmAgain = null;
    if (again) loadMcMods(...again);
  }
}
function drawMcMods() {
  const f = $('#mmFilter').value.trim().toLowerCase();
  const all = mmData?.mods || [];
  const list = all.filter(m => !f || (m.name + ' ' + m.id).toLowerCase().includes(f));
  const updates = all.filter(m => m.status === 'update').length;
  $('#mmAll').hidden = !updates;
  $('#mmAll').textContent = 'Alle aktualisieren (' + updates + ')';
  setHTML($('#mmList'), list.map(m => {
    const chip = MM_CHIP[m.status];
    const act = [];
    if (m.status === 'update') act.push('<button class="btn small primary" data-mm="update" data-pid="' + esc(m.projectId) + '" data-name="' + esc(m.name) + '">Aktualisieren</button>');
    if (m.rollback) act.push('<button class="link" data-mm="rollback" data-pid="' + esc(m.projectId) + '" title="Zurück auf ' + esc(m.rollback) + '">Zurücksetzen</button>');
    act.push('<button class="link" data-mm="toggle" data-id="' + esc(m.id) + '" data-on="' + (m.status === 'disabled' ? '1' : '') + '">' + (m.status === 'disabled' ? 'Aktivieren' : 'Deaktivieren') + '</button>');
    act.push('<button class="btn small danger" data-mm="remove" data-id="' + esc(m.id) + '" data-name="' + esc(m.name) + '">Entfernen</button>');
    return '<li class="mm-item' + (m.status === 'disabled' ? ' off' : '') + '">'
      + (m.icon ? '<img src="' + esc(safeUrl(m.icon)) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<div class="noimg"></div>')
      + '<div class="mm-main"><div class="mm-top"><b class="name">' + esc(m.name) + '</b>' + (m.version ? ' <span class="muted">' + esc(m.version) + '</span>' : '')
      + (chip ? ' <span class="mm-chip ' + chip[1] + '">' + chip[0] + '</span>' : '') + (m.update ? ' <span class="muted">neu: ' + esc(m.update) + '</span>' : '') + '</div>'
      + (m.description ? '<span class="muted mm-desc">' + esc(m.description) + '</span>' : '')
      + m.missing.map(x => '<span class="mm-dep">Benötigt ' + esc(x.title) + ', fehlt <button class="link" data-mm="dep" data-pid="' + esc(x.id) + '" data-name="' + esc(x.title) + '">Installieren</button></span>').join('')
      + '</div><span class="row-actions">' + act.join('') + '</span></li>';
  }).join('') || '<li class="empty">' + (all.length ? 'Keine Treffer.' : 'Noch nichts installiert.') + '</li>');
}
$('#mmFilter').addEventListener('input', drawMcMods);
$('#mmCheck').addEventListener('click', () => loadMcMods(true, true));
$('#mmAll').addEventListener('click', async () => {
  try { await post('/api/g/minecraft/mods/update-all'); setState($('#mmState'), 'Mods werden aktualisiert, Fortschritt unter „Aufgaben“'); }
  catch (e) { setState($('#mmState'), e.message, 'bad'); }
});
$('#mmList').addEventListener('click', async e => {
  const b = e.target.closest('[data-mm]');
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.mm === 'update' || d.mm === 'dep') {
      await post('/api/g/minecraft/content', { id: d.pid, title: d.name });
      b.disabled = true;
      lastHTML.delete($('#mmList')); // the next draw brings the button back, also after a failed install
      return setState($('#mmState'), d.name + ' wird installiert, Fortschritt unter „Aufgaben“');
    }
    if (d.mm === 'remove' && !confirm('„' + d.name + '“ wirklich vom Server löschen?')) return;
    if (d.mm === 'rollback' && !confirm('Auf die vorherige Version zurücksetzen?')) return;
    if (d.mm === 'remove') await api('/api/g/minecraft/content/' + encodeURIComponent(d.id), { method: 'DELETE' });
    if (d.mm === 'toggle') await post('/api/g/minecraft/mods/enable', { id: d.id, on: !!d.on });
    if (d.mm === 'rollback') await post('/api/g/minecraft/mods/rollback', { id: d.pid });
    const note = d.mm === 'toggle' ? 'Gilt ab dem nächsten Start des Servers' : 'Erledigt';
    setState($('#mmState'), note, 'ok');
    loadMcMods(true, false, note);
    if (d.mm === 'remove' && currentGame === 'minecraft') gSearch(); // the cards there would still say "Installiert"
  } catch (err) { setState($('#mmState'), err.message, 'bad'); }
});

// Version choice before the first install (Übersicht): "Alles einrichten" and "Installieren" read the saved choice.
let mpList, mpSnap = false; // undefined: not asked yet, null: could not be loaded
async function renderMcPre(c, fresh) {
  const box = $('#mcPre');
  box.hidden = currentGame !== 'minecraft' || c.installed;
  if (box.hidden) return;
  if (fresh || mpList === undefined) { mpList = undefined; try { mpList = (await api('/api/g/minecraft/version')).versions; } catch { mpList = null; } }
  if (box.hidden || currentGame !== 'minecraft') return;
  const sel = c.wanted || '', stable = (mpList || []).filter(x => x.stable);
  const opts = (mpList || []).filter(x => x.stable || mpSnap || x.version === sel);
  setHTML(box, '<label for="mpSel">Minecraft-Version</label><select id="mpSel"><option value="">Immer die neueste</option>'
    + opts.map(x => `<option value="${esc(x.version)}"${x.version === sel ? ' selected' : ''}>${esc(x.version)}${x === stable[0] ? ' (neueste)' : x.stable ? '' : ' (Snapshot)'}</option>`).join('') + '</select>'
    + (mpList ? `<label class="check"><input type="checkbox" id="mpSnap"${mpSnap ? ' checked' : ''}> Snapshots anzeigen</label>` : '<span class="muted">Die Versionsliste lässt sich gerade nicht laden. Es wird die neueste Version installiert.</span>'));
}
$('#mcPre').addEventListener('change', async e => {
  if (e.target.id === 'mpSnap') { mpSnap = e.target.checked; return renderMcPre(gData.checks); }
  if (e.target.id !== 'mpSel') return;
  try { await post('/api/g/minecraft/settings', { values: { mcVersion: e.target.value } }); gData.checks.wanted = e.target.value; setState($('#gState'), 'Noch nicht installiert', ''); }
  catch (err) { setState($('#gState'), err.message, 'bad'); }
});

// Version picker (Einstellungen): list from Fabric, compatibility preview from Modrinth, confirm with the consequences.
let mvData = null, mvPrev = null, mvToken = 0;
async function renderMcVersion(c) {
  const box = $('#mcVersion');
  box.hidden = currentGame !== 'minecraft' || !c.installed;
  if (box.hidden) return;
  setHTML(box, '<h2>Minecraft-Version</h2><p class="muted">Wird geladen …</p>');
  try { mvData = await api('/api/g/minecraft/version'); } catch (e) { return setHTML(box, '<h2>Minecraft-Version</h2><p class="err">' + esc(e.message) + '</p>'); }
  drawMcVersion(mvData.installed);
}
function drawMcVersion(selected) {
  const box = $('#mcVersion'), v = mvData;
  const snaps = $('#mvSnap')?.checked;
  const opts = v.versions.filter(x => x.stable || snaps || x.version === v.installed || x.version === selected);
  setHTML(box, '<h2>Minecraft-Version</h2>'
    + '<p>Installiert: <b>' + esc(v.installed) + '</b>' + (v.newest && v.newest !== v.installed ? ' · Neueste stabile: <b>' + esc(v.newest) + '</b>' : ' · das ist die neueste stabile Version') + '</p>'
    + '<div class="row"><select id="mvSel" aria-label="Minecraft-Version">' + opts.map(x => '<option value="' + esc(x.version) + '"' + (x.version === selected ? ' selected' : '') + '>' + esc(x.version) + (x.version === v.installed ? ' (installiert)' : x.stable ? '' : ' (Snapshot)') + '</option>').join('') + '</select>'
    + '<label class="check"><input type="checkbox" id="mvSnap"' + (snaps ? ' checked' : '') + '> Snapshots anzeigen</label></div>'
    + '<div id="mvPreview" class="mv-preview" aria-live="polite"></div>'
    + '<div class="row"><button class="btn primary" type="button" id="mvGo" disabled>Auf Version ' + esc(selected) + ' wechseln</button></div>'
    + '<p class="state" id="mvState" role="status"></p>');
  mvChoose(selected);
}
async function mvChoose(ver) {
  const go = $('#mvGo'), pv = $('#mvPreview'), token = ++mvToken;
  mvPrev = null;
  go.disabled = true;
  go.textContent = 'Auf Version ' + ver + ' wechseln';
  if (ver === mvData.installed) return void (pv.textContent = '');
  pv.textContent = 'Prüfe, welche Mods es für ' + ver + ' gibt …';
  try {
    const p = await api('/api/g/minecraft/version/preview?target=' + encodeURIComponent(ver));
    if (token !== mvToken) return;
    mvPrev = p;
    const lost = p.mods.filter(m => !m.ok).map(m => m.name);
    pv.innerHTML = (p.downgrade ? '<p class="err">Das ist eine ältere Version als die installierte. Eine Welt, die mit einer neueren Version gespielt wurde, lässt sich in einer älteren nicht öffnen.</p>' : '')
      + '<p>' + (p.mods.length ? (p.mods.length - lost.length) + ' von ' + p.mods.length + ' Mods des Panels gibt es für ' + esc(ver) + '.' : 'Das Panel hat keine eigenen Mods installiert.') + '</p>'
      + (lost.length ? '<p class="err">Keine Version für ' + esc(ver) + ': ' + lost.map(esc).join(', ') + '. Diese Mods würden entfernt.</p>' : '')
      + (p.uploads.length ? '<p class="muted">Hochgeladene Mods kommen nach mods-deaktiviert/: ' + p.uploads.map(esc).join(', ') + '.</p>' : '');
  } catch (e) { if (token === mvToken) { pv.innerHTML = '<p class="muted">Die Mods konnten nicht geprüft werden: ' + esc(e.message) + '</p>'; } }
  if (token === mvToken) go.disabled = false;
}
$('#mcVersion').addEventListener('change', e => {
  if (e.target.id === 'mvSel') mvChoose(e.target.value);
  if (e.target.id === 'mvSnap') drawMcVersion($('#mvSel').value);
});
$('#mcVersion').addEventListener('click', async e => {
  if (e.target.id !== 'mvGo') return;
  const ver = $('#mvSel').value, cur = mvData.installed, p = mvPrev;
  const lost = p ? p.mods.filter(m => !m.ok).map(m => m.name) : [];
  const text = ['Minecraft von ' + cur + ' auf ' + ver + ' wechseln?', ''];
  if (p?.downgrade) text.push('ACHTUNG: ' + ver + ' ist älter als ' + cur + '. Welten lassen sich nicht auf eine ältere Version zurücksetzen, eine Welt aus ' + cur + ' lässt sich mit ' + ver + ' vielleicht nicht mehr öffnen. Das Backup hilft nur, wenn du wieder auf ' + cur + ' wechselst.', '');
  text.push('Das passiert:');
  if (!p || p.world) text.push('- Vorher sichert das Panel die Welt (Backup „vor-update“).');
  text.push('- Die Mods des Panels werden für ' + ver + ' neu geladen.');
  text.push(p ? (lost.length ? '- Ohne Version für ' + ver + ' und deshalb entfernt: ' + lost.join(', ') + '.' : '- Für alle Mods gibt es eine Version für ' + ver + '.') : '- Mods ohne Version für ' + ver + ' werden entfernt (die Prüfung ging nicht).');
  text.push('- Hochgeladene Mods ' + (p?.uploads.length ? '(' + p.uploads.join(', ') + ') ' : '') + 'kommen nach mods-deaktiviert/, weil sie wohl nicht zu ' + ver + ' passen.');
  text.push('- Danach lässt sich die Welt nicht mehr mit ' + cur + ' öffnen.');
  if (!confirm(text.join('\n'))) return;
  try {
    await post('/api/g/minecraft/settings', { values: { mcVersion: ver } });
    await post('/api/g/minecraft/install');
    setState($('#mvState'), 'Läuft, Fortschritt unter „Aufgaben“');
  } catch (err) { setState($('#mvState'), err.message, 'bad'); }
});

// ---------- Reachability: playit.gg or router ----------
let playitState = null;
const claimRunning = c => c?.state === 'wartet' || c?.state === 'verbindet';
const mmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const CLAIM_PHASE = {
  WaitingForUserVisit: 'Wartet, bis du den Link öffnest',
  WaitingForUser: 'Link ist offen, wartet auf deine Bestätigung bei playit.gg',
};
// Elapsed time lives outside the rebuilt markup, so ticking does not rebuild buttons or steal focus.
function tickClaim() {
  const c = playitState?.claim;
  if (!claimRunning(c)) return;
  const now = Date.now();
  for (const s of document.querySelectorAll('[data-claim-elapsed]')) {
    s.textContent = `seit ${mmss(now - c.since)}` + (c.state === 'wartet' ? ` · Link gilt noch ${Math.max(0, Math.ceil((c.expires - now) / 60e3))} Min.` : '');
  }
}
// ---- playit location: only when the account may pick one (regional_tunnels) ----
function regionHTML(p) {
  if (!p.regional) return '';
  const opts = ['', ...Object.keys(p.regions || {})].map(k => `<option value="${esc(k)}"${k === p.region ? ' selected' : ''}>${esc(k ? p.regions[k] : 'Automatisch')}</option>`).join('');
  return `<label class="region-pick">Standort <select data-region>${opts}</select></label>
    <p class="muted">Gilt für neu angelegte Tunnel. Vorhandene bleiben, wo sie sind.</p>${p.regionNote ? `<p class="err">${esc(p.regionNote)}</p>` : ''}`;
}
document.addEventListener('change', async e => {
  if (!e.target.matches('[data-region]')) return;
  const inSettings = !!e.target.closest('#ptRegion');
  try { await post('/api/playit/region', { region: e.target.value }); } catch (err) { alert(err.message); }
  if (inSettings) loadTunnels();
  renderReach(true);
});
// BeamMP's Direct Connect has two fields, so the address is shown and copied in two parts.
function directHTML(address) {
  const [, ip, port] = String(address).match(/^(.*?)(?::(\d+))?$/);
  const row = (name, v) => `<li><span class="direct-name">${name}</span><span class="addr">${esc(v)}</span><button class="btn small" type="button" data-copy-text="${esc(v)}" aria-label="${name} kopieren">Kopieren</button></li>`;
  return `<div class="direct"><h2>Das gibst du bei „Direct Connect“ ein</h2>
    <ul class="addr-list">${row('IP', ip)}${row('Port', port || '30814')}</ul>
    <p class="muted">In BeamMP links auf „Direct Connect“ klicken und beides einzeln eintragen. Mods lädt BeamMP beim Beitreten selbst.</p></div>`;
}
function playitBlock(p, id, info) {
  const c = p.claim;
  const addrs = Object.values(info?.on ? info.ports || {} : {}).map(x => x.address);
  if (p.preview) return '<p class="muted">playit.gg läuft nur auf dem Linux-Server, nicht in der Vorschau unter Windows.</p>';
  if (claimRunning(c)) {
    const live = c.state === 'verbindet'
      ? (c.phase === 'Tunnel' ? (p.agentWaiting ? 'Bestätigt. Warte, bis der playit-Agent online ist …' : 'Bestätigt. Tunnel wird angelegt …') : 'Bestätigt. playit-Agent wird eingerichtet …')
      : CLAIM_PHASE[c.phase] || 'Wartet auf playit.gg …';
    return `<div class="claim">
      <ol class="claim-steps">
        <li>Öffne den Link und melde dich bei playit.gg an. Ein kostenloses Konto reicht, du kannst es dort anlegen.</li>
        <li>Bestätige dort, dass der Agent zu deinem Konto gehört („Accept“ bzw. „Agent hinzufügen“).</li>
        <li>Das Panel merkt das von selbst und legt den Tunnel an.</li>
      </ol>
      <div class="row">
        <a class="btn primary" href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener">playit.gg-Link öffnen</a>
        <button class="btn" data-copy-text="${esc(c.url)}">Link kopieren</button>
        <button class="link" data-claim-cancel>Abbrechen</button>
      </div>
      <p class="claim-live"><span>${esc(live)}</span> <span class="muted" data-claim-elapsed></span></p>
      ${c.note ? `<p class="err">${esc(c.note)} Das Panel versucht es weiter.</p>` : ''}
    </div>`;
  }
  if (!p.linked) {
    const again = c?.state === 'abgelaufen' || c?.state === 'fehler';
    return `${c?.state === 'abgelaufen' ? '<p class="err">Der Link ist abgelaufen, bevor du ihn bestätigt hast.</p>' : ''}
      ${c?.state === 'fehler' ? `<p class="err">${esc(c.error)}</p>` : ''}
      <div class="row"><button class="btn primary" data-claim="${id}">${again ? 'Neuen Link erzeugen' : 'Mit playit.gg verbinden'}</button></div>`;
  }
  const agent = p.agent?.running ? 'Agent läuft' : p.agentStarting ? 'Agent startet …' : 'Agent läuft nicht';
  const mine = c?.state === 'fertig' && c.game === id && !addrs.length ? c.error : '';
  return `<p class="playit-status"><i class="dot${p.agent?.running && !p.revoked ? ' on' : ''}"></i>Verbunden mit playit.gg · ${agent} · ${p.tunnels} Tunnel<span data-ping></span></p>
    ${p.revoked ? '<p class="err">Der playit-Schlüssel gilt nicht mehr, z. B. weil der Agent im playit-Konto gelöscht wurde.</p><div class="row"><button class="btn primary" data-relink="' + id + '">Trennen und neu verbinden</button></div>' : ''}
    ${p.agentError ? `<p class="err">${esc(p.agentError)}</p>` : ''}
    ${p.agentLog?.length ? `<details><summary>Log des playit-Agenten</summary><pre class="console">${esc(p.agentLog.join('\n'))}</pre></details>` : ''}
    ${p.agentWaiting ? '<p class="muted">Warte, bis der playit-Agent online ist …</p>' : ''}
    ${!p.revoked && !p.agent?.running && !p.agentStarting ? '<div class="row"><button class="btn" data-agent>playit-Agent starten</button></div>' : ''}
    ${mine ? `<p class="err">${esc(mine)}</p>` : ''}
    ${c?.state === 'fertig' && c.game === id && c.result?.restart ? '<p>Der Port hat sich geändert. Starte den Server neu.</p>' : ''}
    ${addrs.length && id !== 'beammp' ? `<ul class="addr-list">${addrs.map(a => `<li><span class="addr">${esc(a)}</span><button class="btn small" data-copy-text="${esc(a)}">Kopieren</button></li>`).join('')}</ul>` : ''}
    ${regionHTML(p)}
    <div class="row"><button class="btn${addrs.length ? '' : ' primary'}" data-mode="playit" data-id="${id}">${addrs.length ? 'Tunnel prüfen' : 'Tunnel anlegen'}</button></div>`;
}
// The choice playit.gg or router, the same for every game, and below it only what belongs to the chosen way.
function wayBlock(p, id) {
  const via = p.via?.[id], claiming = claimRunning(p.claim) && p.claim.game === id;
  const chip = (mode, name) => `<button class="chip" aria-pressed="${via === mode}" ${mode === 'playit' && !p.linked && !p.preview ? `data-claim="${id}"` : `data-mode="${mode}" data-id="${id}"`}>${name}</button>`;
  const note = !via ? 'Noch nichts ausgewählt. Beim Einrichten nimmt das Panel playit.gg, wenn es verbunden ist, sonst den Router.'
    : p.chosen?.[id] ? '' : 'Das hat das Panel selbst ausgewählt. Klick auf einen Knopf, dann bleibt es dabei.';
  const zt = id === 'mxbikes', open = zt && !claiming && (ztOpen || via === 'zerotier'); // a running claim shows its link
  const ztChip = zt ? `<button class="chip" aria-pressed="${via === 'zerotier'}" data-ztopen>Über ZeroTier</button>` : '';
  return `<div class="chips" role="group" aria-label="Verbindungsweg">${chip('playit', 'Über playit.gg')}${chip('router', 'Über den Router')}${ztChip}</div>
    ${note ? `<p class="muted">${note}</p>` : ''}
    ${p.problem && !(p.revoked && via === 'playit') ? `<p class="err">${esc(p.problem)}</p>` : ''}
    ${open ? zeroTierBlock(p) : via === 'router' && !claiming ? `<p class="muted">Der Server ist über den Router erreichbar, wenn der Port dort freigegeben ist. Schafft das Panel das nicht selbst, gib ${id === 'mxbikes' ? `Port ${p.zerotier?.port} (UDP und TCP)` : 'den Port'} im Router von Hand frei.${id === 'beammp' ? ' IP und Port für „Direct Connect“ zeigt „Verbindung prüfen“.' : ''}</p>
      <div class="row"><button class="btn" data-mode="router" data-id="${id}">Port im Router freigeben</button></div>` : playitBlock(p, id, p.games?.[id])}`;
}
// ZeroTier is a virtual LAN. Its steps open without switching anything; the switch comes once the server is in.
let ztOpen = false;
function zeroTierBlock(p) {
  const z = p.zerotier || {}, on = p.via?.mxbikes === 'zerotier', address = z.ip ? `${z.ip}:${z.port}` : '';
  const command = z.network ? `curl -s https://install.zerotier.com | sudo bash && sudo zerotier-cli join ${z.network}; sudo ufw allow 9993/udp; sudo ufw allow ${z.port}/udp` : '';
  const copy = (text, cls) => `<li><span class="${cls}">${esc(text)}</span><button class="btn small" data-copy-text="${esc(text)}">Kopieren</button></li>`;
  return `<p>ZeroTier ist ein virtuelles LAN, ohne Portfreigabe. Jeder Mitfahrer braucht es auch. Damit der Server im Spiel unter „Race“ → „Local“ steht, startet jeder Mitfahrer MX Bikes mit der Datei „ZeroTier-Vorrang.bat“.</p>
    <ol>
      <li>Auf <code>central.zerotier.com</code> ein Netz anlegen und die Network ID hier eintragen (kostenlos für private Nutzung bis 10 Geräte, der Server zählt mit):
        <div class="row"><input id="ztNetwork" maxlength="16" spellcheck="false" aria-label="ZeroTier Network ID" value="${esc(z.network || '')}"><button class="btn" data-ztsave>Speichern</button></div></li>
      ${command ? `<li>Diesen Befehl einmal auf dem Server-Rechner im Terminal ausführen:<ul class="addr-list">${copy(command, 'cmd')}</ul></li>
      <li>Auf <code>central.zerotier.com</code> das neue Gerät freischalten („Authorize“ oder Haken „Auth“).</li>
      <li>Mitfahrer installieren ZeroTier, wählen „Join New Network“ mit derselben ID, und du schaltest sie genauso frei. Wer freigeschaltet ist, erreicht den ganzen Server-Rechner: nur Leute, denen du vertraust.</li>
      ${on && address ? `<li>Mitfahrer starten MX Bikes mit dieser Datei, dann steht der Server unter „Race“ → „Local“. Windows fragt nach Admin-Rechten: Die Datei gibt ZeroTier Vorrang und stellt das zurück, wenn MX Bikes beendet wird.<div class="row"><a class="btn" href="/api/zerotier/local-file" download>ZeroTier-Vorrang.bat herunterladen</a></div></li>` : ''}
      <li>Ping prüfen: Wenn alle verbunden sind, auf dem Server <code>sudo zerotier-cli peers</code> ausführen. Bei den Mitfahrern soll <code>DIRECT</code> stehen. <code>RELAY</code> heißt Umweg und höherer Ping.</li>` : ''}
    </ol>
    ${address ? `<p>${on ? 'Der Server ist im ZeroTier-Netz unter dieser Adresse:' : 'Der Server ist im Netz. Diese Adresse gilt erst nach „ZeroTier verwenden“ und, falls er läuft, einem Neustart:'}</p><ul class="addr-list">${copy(address, 'addr')}</ul>` : '<p class="muted">Der Server ist noch nicht im Netz (nicht beigetreten oder nicht freigeschaltet).</p><div class="row"><button class="btn" data-ztopen>Neu prüfen</button></div>'}
    <div class="row"><button class="btn${on ? '' : ' primary'}" data-mode="zerotier" data-id="mxbikes"${address ? '' : ' disabled'}>${on ? 'ZeroTier ist ausgewählt' : 'ZeroTier verwenden'}</button></div>
    ${on ? '' : '<p class="muted">Danach ist playit.gg für MX Bikes aus. Wer ZeroTier nicht hat, kommt dann nicht mehr drauf.</p>'}`;
}
// fresh: true = ask the server, an object = state pushed over SSE, nothing = reuse state younger than 10 s
// (SSE keeps it current; loadGame and loadSetup call this on every visit).
let playitAt = 0;
async function renderReach(fresh) {
  const was = playitState?.claim;
  try {
    if (fresh && typeof fresh === 'object') playitState = fresh;
    else if (fresh || !playitState || Date.now() - playitAt > 10000) playitState = await api('/api/playit');
    playitAt = Date.now();
  } catch {
    if (claimRunning(was)) document.querySelectorAll('[data-reach-state]').forEach(st => setState(st, 'Panel gerade nicht erreichbar, neuer Versuch läuft …', 'bad'));
    return;
  }
  const p = playitState;
  for (const el of document.querySelectorAll('[data-reach]')) {
    const id = el.dataset.reach === 'game' ? currentGame : 'mxbikes';
    if (id === 'mxbikes' && el.dataset.reach === 'game') continue;
    const premium = id !== 'mxbikes' && gData?.tunnels?.some(t => t.premium);
    // The state message and the check result live outside the rebuilt body, so they survive refreshes.
    if (el.dataset.for !== id || !el.querySelector('.reach-body')) {
      el.dataset.for = id;
      el.innerHTML = '<div class="reach-body"></div><p class="state" data-reach-state role="status"></p><div class="check-result"></div>';
    }
    const st = el.querySelector('[data-reach-state]');
    if (st.textContent.startsWith('Panel gerade nicht erreichbar')) setState(st, '');
    const direct = id === 'beammp' && p.games?.beammp?.on && Object.values(p.games.beammp.ports || {})[0]?.address;
    const typed = el.querySelector('#ztNetwork'), half = typed && typed.value !== typed.defaultValue ? typed.value : null;
    setHTML(el.querySelector('.reach-body'), `${direct ? directHTML(direct) : ''}<h2>Erreichbarkeit</h2>
      <p class="muted">Mit playit.gg kommen deine Freunde ohne Portfreigabe auf den Server, auch ohne eigene IPv4-Adresse. Über den Router geht es direkt, dafür braucht der Anschluss eine eigene IPv4-Adresse.${id === 'mxbikes' ? ' Über ZeroTier seid ihr in einem virtuellen LAN, dafür braucht jeder Mitfahrer ZeroTier.' : ''}${premium ? ` ${esc(gData.name)} braucht bei playit.gg TCP, und das gibt es nur mit Premium.` : ''}</p>
      ${wayBlock(p, id)}
      <div class="reach-more">
        <button class="link" data-check="${id}">Verbindung prüfen</button>
        ${p.linked ? '<button class="link" data-unlink>playit trennen</button>' : ''}
      </div>`);
    if (half !== null && el.querySelector('#ztNetwork')) el.querySelector('#ztNetwork').value = half; // half typed, not saved yet
  }
  tickClaim();
  showPing();
  if (p.linked) pingTimer ||= setInterval(pingTick, 30000);
  if (claimRunning(p.claim)) pollClaim();
  // Claim just finished: the game page shows the new public address and port.
  if (claimRunning(was) && !claimRunning(p.claim) && p.claim?.game) {
    if (p.claim.game === 'mxbikes') loadSetup(); else if (p.claim.game === currentGame) loadGame();
  }
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch { // no clipboard API over plain http
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
}
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-reach]');
  if (!el) return;
  const st = el.querySelector('[data-reach-state]');
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.check) { refreshPing(true); return void runCheck(b.dataset.check, el.querySelector('.check-result')); }
    if (b.hasAttribute('data-copy')) {
      await copyText(el.querySelector('.check-result textarea').value);
      b.textContent = 'Kopiert';
      return;
    }
    if (b.dataset.copyText) { await copyText(b.dataset.copyText); b.textContent = 'Kopiert'; return; }
    if (b.dataset.claim) { ztOpen = false; b.disabled = true; await post('/api/playit/claim', { game: b.dataset.claim }); setState(st, ''); await renderReach(true); return; }
    if (b.hasAttribute('data-claim-cancel')) { await post('/api/playit/claim/cancel'); await renderReach(true); return; }
    if (b.hasAttribute('data-agent')) { setState(st, 'playit-Agent wird gestartet …'); await post('/api/playit/agent'); setState(st, ''); await renderReach(true); return; }
    if (b.hasAttribute('data-unlink') || b.dataset.relink) {
      if (b.hasAttribute('data-unlink') && !confirm('playit.gg trennen? Die Tunnel, die das Panel angelegt hat, verschwinden dann aus deinem playit-Konto.')) return;
      setState(st, 'playit wird getrennt …');
      const r = await post('/api/playit/reset');
      if (b.dataset.relink) await post('/api/playit/claim', { game: b.dataset.relink });
      setState(st, r.warning || '', r.warning ? 'bad' : '');
      await renderReach(true);
      return;
    }
    if ('ztopen' in b.dataset) { ztOpen = true; b.disabled = false; return void await renderReach(true); }
    if ('ztsave' in b.dataset) {
      await post('/api/zerotier', { network: $('#ztNetwork').value });
      b.disabled = false;
      return void await renderReach(true);
    }
    if (b.dataset.mode) {
      ztOpen = false;
      setState(st, b.dataset.mode === 'playit' ? 'Tunnel wird angelegt …' : b.dataset.mode === 'router' ? 'Router wird gefragt …' : 'Wird umgestellt …');
      const r = await post(`/api/g/${b.dataset.id}/reach`, { mode: b.dataset.mode });
      // restart: the server runs on the old port (the server only says so when the port really changed)
      const msg = r.zerotier ? `Erreichbar im ZeroTier-Netz unter ${r.zerotier}${r.restart ? '. Der Port hat sich geändert, starte den Server neu.' : ''}` : r.address ? `Erreichbar unter ${r.address}${r.restart ? '. Der Port hat sich geändert, starte den Server neu.' : ''}`
        : typeof r.router === 'string' ? `Router: ${r.router}` : `Port im Router freigegeben${r.router?.external ? `, Adresse: ${r.router.external}` : ''}${r.restart ? '. Der Port hat sich geändert, starte den Server neu.' : ''}`;
      if (r.router?.cgnat) setState(st, `Im Router freigegeben, aber dein Anschluss hat keine eigene öffentliche IPv4-Adresse (${r.router.external}). Von außen kommt so niemand drauf. Nimm „Über playit.gg“.`, 'bad');
      else setState(st, msg, 'ok');
      renderReach(true);
      if (b.dataset.id === 'mxbikes') loadSetup(); else loadGame();
    }
  } catch (err) { setState(st, err.message, 'bad'); b.disabled = false; if (b.dataset.mode) renderReach(true); }
});
// One timer while a claim runs: ticks the elapsed time every second, asks the server every 3 s
// (SSE also pushes changes; this covers a dropped event stream and a page opened mid-claim).
let claimTimer = null;
function pollClaim() {
  if (claimTimer) return;
  let n = 0;
  claimTimer = setInterval(() => {
    if (!claimRunning(playitState?.claim)) { clearInterval(claimTimer); claimTimer = null; return; }
    tickClaim();
    if (++n % 3 === 0) renderReach(true);
  }, 1000);
}

// ---------- Minecraft: whitelist, OP, kick/ban ----------
async function loadAdmin() {
  let l;
  try { l = await api(`/api/g/${currentGame}/admin`); } catch { return; }
  $('#gWlOn').checked = l.whitelistOn;
  const row = (n, tag, acts) => `<li><span class="name">${esc(n)}</span><span class="cat">${tag}</span>${acts}</li>`;
  setHTML($('#gWl'), [
    ...l.whitelist.map(n => row(n, 'Whitelist', `<button class="btn small" data-act="whitelist-remove" data-name="${esc(n)}">Entfernen</button>`)),
    ...l.ops.map(n => row(n, 'OP', `<button class="btn small" data-act="deop" data-name="${esc(n)}">OP entziehen</button>`)),
    ...l.banned.map(n => row(n, 'gesperrt', `<button class="btn small" data-act="pardon" data-name="${esc(n)}">Entsperren</button>`)),
  ].join('') || '<li class="empty">Noch niemand auf der Whitelist.</li>');
}
async function adminAct(act, name) {
  const mc = currentGame === 'minecraft', st = mc ? $('#gAdminState') : $('#gState'); // the whitelist block is Minecraft only
  try {
    await post(`/api/g/${currentGame}/admin`, { act, name });
    setState(st, mc ? 'Erledigt' : `${name} wird gekickt`, 'ok');
    setTimeout(mc ? loadAdmin : loadPlayers, 1500); // the server writes its JSON files a moment later
    loadPlayers();
  } catch (e) { setState(st, e.message, 'bad'); }
}
$('#gWlForm').addEventListener('submit', e => { e.preventDefault(); adminAct('whitelist-add', $('#gWlName').value.trim()); });
$('#gWlForm').addEventListener('click', e => { if (e.target.type === 'button' && e.target.dataset.act) adminAct(e.target.dataset.act, $('#gWlName').value.trim()); });
$('#gWlOn').addEventListener('change', e => adminAct(e.target.checked ? 'whitelist-on' : 'whitelist-off', ''));
for (const sel of ['#gWl', '#gPlayers']) {
  $(sel).addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'ban' && !confirm(`${b.dataset.name} wirklich sperren?`)) return;
    adminAct(b.dataset.act, b.dataset.name);
  });
}

// ---------- Backups (Minecraft: the world; the others: the configuration) ----------
const RESTORE_ASK = { minecraft: 'Die aktuelle Welt durch dieses Backup ersetzen? Von der aktuellen Welt macht das Panel vorher noch ein Backup.',
  other: 'Die aktuellen Einstellungen durch dieses Backup ersetzen? Der Server muss gestoppt sein. Vom jetzigen Stand macht das Panel vorher noch ein Backup. Passwörter stehen im Backup, wie sie waren.' };
function backupsUi(game, ids) {
  const load = async fresh => {
    const id = game(), box = $(ids.list);
    const help = $('#gBackupHelp');
    if (help && id !== 'mxbikes') {
      help.dataset.mc ??= help.textContent; // the HTML text is the Minecraft one
      help.textContent = id === 'minecraft' ? help.dataset.mc : id === 'beammp' ? 'Das Panel sichert jeden Tag ab 4 Uhr die Einstellungen samt AuthKey, wenn sie sich geändert haben, und behält die letzten 10. Keine Mods. Wiederherstellen geht nur bei gestopptem Server.' : 'Das Panel sichert jeden Tag ab 4 Uhr die Dateien im Ordner cfg (server_cfg.ini, entry_list.ini …), wenn sie sich geändert haben, und behält die letzten 10. Keine Autos, Strecken oder Server-Programme. Wiederherstellen geht nur bei gestopptem Server.';
    }
    if (fresh) showLoading(box);
    let list = [];
    try { list = await api(`/api/g/${id}/backups`); } catch (e) { if (id === game()) { setHTML(box, '<li class="empty">Backups konnten nicht geladen werden.</li>'); setState($(ids.state), e.message, 'bad'); } return; }
    if (id !== game()) return; // the answer of a game that was left meanwhile
    setHTML(box, list.map(b => `<li><span class="name">${esc(new Date(b.date).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }))}</span>
      <span class="cat">${b.size < 2 ** 20 ? Math.max(1, Math.round(b.size / 1024)) + ' KB' : (b.size / 2 ** 20).toFixed(0) + ' MB'}</span>
      <a class="link" href="/api/g/${id}/backups/${encodeURIComponent(b.name)}" aria-label="Backup vom ${esc(new Date(b.date).toLocaleString('de-DE'))} herunterladen">Herunterladen</a>
      <button class="btn small" data-restore="${esc(b.name)}" aria-label="Backup vom ${esc(new Date(b.date).toLocaleString('de-DE'))} wiederherstellen">Wiederherstellen</button>
      <button class="btn small danger" data-bdel="${esc(b.name)}" aria-label="Backup vom ${esc(new Date(b.date).toLocaleString('de-DE'))} löschen">Löschen</button></li>`).join('') || '<li class="empty">Noch kein Backup.</li>');
  };
  $(ids.btn).addEventListener('click', async () => {
    const btn = $(ids.btn);
    btn.disabled = true; // a double click would start two backups
    setState($(ids.state), 'Backup läuft …');
    try { await post(`/api/g/${game()}/backups`); setState($(ids.state), 'Backup erstellt', 'ok'); load(); }
    catch (e) { setState($(ids.state), e.message, 'bad'); }
    finally { btn.disabled = false; }
  });
  $(ids.list).addEventListener('click', async e => {
    const r = e.target.dataset.restore, d = e.target.dataset.bdel, id = game();
    if (!r && !d) return;
    e.target.disabled = true; // a double click on "Wiederherstellen" would send it twice
    try {
      if (r && confirm(RESTORE_ASK[id === 'minecraft' ? 'minecraft' : 'other'])) {
        setState($(ids.state), 'Wird wiederhergestellt …');
        await post(`/api/g/${id}/backups/restore`, { name: r });
        setState($(ids.state), 'Wiederhergestellt', 'ok');
        if (id === 'mxbikes') { forgetTyped(); loadServer(); loadProfiles(); } // else "Speichern" would undo the restore
      }
      if (d && confirm('Backup löschen?')) await api(`/api/g/${id}/backups/${encodeURIComponent(d)}`, { method: 'DELETE' });
      load();
    } catch (err) { setState($(ids.state), err.message, 'bad'); }
    finally { e.target.disabled = false; }
  });
  return load;
}
const loadBackups = backupsUi(() => currentGame, { list: '#gBackups', state: '#gBackupState', btn: '#btnBackup' });
const loadMxBackups = backupsUi(() => 'mxbikes', { list: '#mxBackups', state: '#mxBackupState', btn: '#btnMxBackup' });

// ---------- Restart after crash / start with the panel ----------
async function renderAutostart() {
  for (const el of document.querySelectorAll('[data-autostart]')) {
    const id = el.dataset.autostart === 'game' ? currentGame : 'mxbikes';
    if (el.dataset.autostart === 'game' && id === 'mxbikes') continue;
    if (el.closest('[hidden]')) continue; // the other view's block: it is loaded when that view opens
    let a;
    try { a = await api(`/api/g/${id}/autostart`); } catch { continue; }
    if (el.dataset.autostart === 'game' && id !== currentGame) continue; // the game was left meanwhile
    el.innerHTML = `<h2>Automatik</h2>
      <label class="check"><input type="checkbox" data-as="restart" ${a.restart ? 'checked' : ''}> Nach einem Absturz neu starten</label>
      <label class="check"><input type="checkbox" data-as="boot" ${a.boot ? 'checked' : ''}> Starten, wenn der Server-Rechner hochfährt</label>
      ${a.scheduled ? '<p class="muted">Zeitplan hat Vorrang: Nach dem Hochfahren startet der Server nur, wenn laut Zeitplan gerade seine Zeit ist.</p>' : ''}
      <p class="state" data-as-state role="status"></p>`;
    el.onchange = async () => {
      const v = k => el.querySelector(`[data-as="${k}"]`).checked;
      const st = el.querySelector('[data-as-state]');
      try { await post(`/api/g/${id}/autostart`, { restart: v('restart'), boot: v('boot') }); setState(st, 'Gespeichert', 'ok'); }
      catch (e) { setState(st, e.message, 'bad'); }
    };
  }
}

// ---------- Connection check ----------
async function runCheck(id, el) {
  el.innerHTML = '<p class="muted">Wird geprüft …</p>';
  try {
    const r = await api(`/api/g/${id}/check`);
    el.innerHTML = `${id === 'beammp' && r.address && playitState?.via?.beammp === 'router' ? directHTML(r.address) : ''}<ul class="checks">${r.checks.map(c => `<li class="${c.ok ? 'ok' : ''}">${esc(c.name)}${!c.ok && c.note ? ` <span class="muted">– ${esc(c.note)}</span>` : ''}</li>`).join('')}</ul>
      ${r.join ? `<p><a class="btn primary" href="${esc(safeUrl(r.join))}" target="_blank" rel="noopener">Im Content Manager beitreten</a></p>` : ''}
      ${r.zeroTierFile ? `<p><a class="btn primary" href="/api/zerotier/local-file" download>ZeroTier-Vorrang.bat für Freunde herunterladen</a> <span class="muted">Startet MX Bikes so, dass der Server unter „Race“ → „Local“ steht. MX Bikes vorher beenden, die Windows-Frage mit „Ja“ bestätigen.</span></p>` : ''}
      ${r.joinFile ? `<p><a class="btn primary" href="/api/g/${esc(id)}/join-file" download>Beitreten.bat für Freunde herunterladen</a> <span class="muted">Doppelklick startet MX Bikes über Steam und verbindet mit dem Server. MX Bikes vorher beenden.</span></p>` : ''}
      ${/^steam:\/\/run\/655500\/\//.test(r.joinUrl || '') ? `<p class="muted">Blockiert der Browser die .bat-Datei (oft bei einer Seite ohne https)? Dann den Link kopieren und in die Adresszeile eines Browsers einfügen. Steam öffnet sich und startet das Spiel.</p>
      <p><span class="addr">${esc(r.joinUrl)}</span> <button class="btn small" type="button" data-copy-text="${esc(r.joinUrl)}">Link kopieren</button></p>` : ''}
      <p class="${r.verdict === 'Alles in Ordnung' ? '' : 'err'}">${esc(r.verdict)}</p>
      <p class="muted">Zum Weiterschicken an deine Freunde:</p>
      <textarea rows="4" readonly>${esc(r.share)}</textarea>
      <button class="btn small" type="button" data-copy>Kopieren</button>`;
  } catch (e) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

// ---------- Assetto Corsa: track and cars of the race ----------
let lineup = null;
async function loadLineup(fresh) {
  // Keep what the user typed but has not saved yet (a refresh after an upload rebuilds the list).
  const typed = fresh ? {} : Object.fromEntries([...document.querySelectorAll('#luCars [data-car]')].map(i => [i.dataset.car, i.value]));
  const keepTrack = fresh ? null : $('#luTrack').value, keepLayout = fresh ? null : $('#luLayout').value;
  if (fresh) $('#luCars').innerHTML = LOADING;
  try { lineup = await api(`/api/g/${currentGame}/lineup`); } catch (e) { return setState($('#luState'), e.message, 'bad'); }
  const l = lineup;
  if (keepTrack && l.tracks.some(t => t.id === keepTrack)) { l.track = keepTrack; l.layout = keepLayout; }
  for (const c of l.cars) if (c.id in typed) c.slots = typed[c.id];
  $('#luTrack').innerHTML = l.tracks.length
    ? l.tracks.map(t => `<option value="${esc(t.id)}" ${t.id === l.track ? 'selected' : ''}>${esc(t.name)}</option>`).join('')
    : '<option value="">Erst eine Strecke hochladen</option>';
  fillLayouts(l.layout);
  const cars = [...l.cars].sort((a, b) => (b.slots > 0) - (a.slots > 0));
  $('#luFilter').hidden = l.cars.length < 12;
  $('#luCars').innerHTML = cars.length ? cars.map(c => `<li><span class="name">${esc(c.name)}</span>
      <input type="number" min="0" max="64" value="${c.slots}" data-car="${esc(c.id)}" aria-label="Plätze für ${esc(c.name)}" style="width:80px"></li>`).join('')
    : '<li class="empty">Erst ein Auto hochladen.</li>';
  sumSlots();
  $('#luFilter').dispatchEvent(new Event('input')); // keep an active filter after a rebuild
}
function fillLayouts(current) {
  const t = lineup?.tracks.find(x => x.id === $('#luTrack').value);
  const layouts = t?.layouts || [];
  // a track whose own folder is also a layout gets "Standard" (CONFIG_TRACK empty) next to its layouts
  $('#luLayout').innerHTML = (t?.hasDefault || !layouts.length ? `<option value="" ${current ? '' : 'selected'}>Standard</option>` : '')
    + layouts.map(x => `<option value="${esc(x.id)}" ${x.id === current ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  $('#luLayout').disabled = !layouts.length;
}
function sumSlots() {
  const n = [...document.querySelectorAll('#luCars [data-car]')].reduce((a, i) => a + (Number(i.value) || 0), 0);
  $('#luTotal').textContent = `${n} Plätze`;
}
$('#luTrack').addEventListener('change', () => fillLayouts(''));
$('#luCars').addEventListener('input', sumSlots);
$('#luFilter').addEventListener('input', e => {
  const q = e.target.value.trim().toLowerCase();
  for (const li of $('#luCars').children) li.hidden = !!q && !li.textContent.toLowerCase().includes(q) && !li.querySelector('[data-car]')?.dataset.car.toLowerCase().includes(q);
});
$('#gLineup').addEventListener('submit', async e => {
  e.preventDefault();
  const cars = {};
  for (const i of document.querySelectorAll('#luCars [data-car]')) cars[i.dataset.car] = Number(i.value) || 0;
  try {
    await post(`/api/g/${currentGame}/lineup`, { track: $('#luTrack').value, layout: $('#luLayout').value, cars });
    setState($('#luState'), 'Gespeichert. Gilt ab dem nächsten Start.', 'ok');
  } catch (err) { setState($('#luState'), err.message, 'bad'); }
});

// ---------- General settings (gear) ----------
const RAM_ZERO = { minecraft: '0 = automatisch: 40 % des RAMs, höchstens 4 GB', assetto: '0 = keine Grenze' };
async function loadSettings() {
  loadTunnels();
  refreshPing();
  loadHistory();
  loadNotify();
  let r;
  try { r = await api('/api/settings'); } catch (e) { return setState($('#resState'), e.message, 'bad'); }
  if (r.features?.discordBot) loadBot(); else $('#botSection').hidden = true; // no request while the bot switch is off
  $('#resHint').textContent = `Der Server-Rechner hat ${r.cpus} CPU-Kerne und ${(r.totalMb / 1024).toFixed(1).replace('.', ',')} GB Arbeitsspeicher. CPU-Kerne 0 = alle Kerne. Gilt ab dem nächsten Start.`;
  $('#resForm').innerHTML = r.games.map(g => `<div class="res-row" data-id="${g.id}">
      <span class="name">${esc(g.name)}</span>
      <label>CPU-Kerne <input type="number" min="0" max="${r.cpus}" value="${g.cores}" data-f="cores"></label>
      ${g.ram ? `<label>Arbeitsspeicher (MB) <input type="number" min="0" step="256" value="${g.ramMb}" data-f="ramMb"> <span class="muted">${RAM_ZERO[g.id] || ''}</span></label>` : `<span class="muted">RAM lässt sich bei ${esc(g.name)} nicht begrenzen</span>`}
      <button class="btn" type="button" data-save>Speichern</button>
    </div>`).join('');
}
$('#resForm').addEventListener('click', async e => {
  const row = e.target.closest('[data-save]')?.closest('.res-row');
  if (!row) return;
  const v = f => Number(row.querySelector(`[data-f="${f}"]`)?.value || 0);
  try {
    await post('/api/settings/resources', { id: row.dataset.id, cores: v('cores'), ramMb: v('ramMb') });
    setState($('#resState'), `${row.querySelector('.name').textContent}: gespeichert. Gilt ab dem nächsten Start.`, 'ok');
  } catch (err) { setState($('#resState'), err.message, 'bad'); }
});
// ---------- Discord notifications (settings) ----------
const NOTIFY_EVENTS = { start: 'Server gestartet', stop: 'Server gestoppt', crash: 'Absturz', giveup: 'Aufgegeben (zu viele Abstürze)', join: 'Fahrer beigetreten oder gegangen (nur MX Bikes)', update: 'Neue Spielversion verfügbar', playit: 'Problem mit dem playit-Agent' };
async function loadNotify() {
  let r;
  try { r = await api('/api/notify'); } catch (e) { return setState($('#notState'), e.message, 'bad'); }
  $('#notHint').textContent = r.set ? `gespeichert (${r.hint}). Leer lassen behält die URL, zum Entfernen „Entfernen“ klicken.` : 'Noch keine URL gespeichert.';
  $('#notEvents').innerHTML = Object.entries(NOTIFY_EVENTS).map(([k, t]) => `<label class="check"><input type="checkbox" data-ev="${k}"${r.events[k] ? ' checked' : ''}> ${t}</label>`).join('')
    + (r.set ? '<div><button class="btn" type="button" id="btnNotRemove">Entfernen</button></div>' : '');
}
const notEvents = () => Object.fromEntries([...document.querySelectorAll('#notEvents [data-ev]')].map(i => [i.dataset.ev, i.checked]));
$('#notForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, body = { events: notEvents() };
  if (f.webhook.value.trim()) body.webhook = f.webhook.value.trim();
  try { await post('/api/notify', body); f.webhook.value = ''; setState($('#notState'), 'Gespeichert', 'ok'); loadNotify(); }
  catch (err) { setState($('#notState'), err.message, 'bad'); }
});
$('#notForm').addEventListener('click', async e => {
  if (e.target.id === 'btnNotRemove') {
    try { await post('/api/notify', { webhook: '' }); setState($('#notState'), 'URL entfernt', 'ok'); loadNotify(); } catch (err) { setState($('#notState'), err.message, 'bad'); }
  }
  if (e.target.id !== 'btnNotTest') return;
  try {
    const r = await post('/api/notify/test', { webhook: $('#notForm').webhook.value.trim() });
    setState($('#notState'), r.ok ? `Testnachricht gesendet (HTTP ${r.status})` : `Discord hat die Nachricht abgelehnt (HTTP ${r.status})`, r.ok ? 'ok' : 'bad');
  } catch (err) { setState($('#notState'), err.message, 'bad'); }
});
// ---------- Discord bot (settings; the section stays hidden when the panel runs with MXB_DISCORD_BOT=0) ----------
const BOT_STATE = { aus: 'Aus', verbindet: 'Verbindet …', bereit: 'Verbunden', fehler: 'Fehler' };
async function loadBot() {
  let r;
  try { r = await api('/api/discord-bot'); } catch { $('#botSection').hidden = true; return; } // 404: feature off
  const f = $('#botForm');
  $('#botSection').hidden = false;
  f.enabled.checked = r.enabled; f.statusPublic.checked = r.statusPublic;
  f.allowedUsers.value = r.allowedUsers.join(', '); f.allowedRoles.value = r.allowedRoles.join(', '); f.statusChannel.value = r.statusChannel || ''; f.commandChannels.value = (r.commandChannels || []).join(', '); f.freeGamesChannel.value = r.freeGamesChannel || ''; f.resultsChannel.value = r.resultsChannel || ''; f.backupChannel.value = r.backupChannel || ''; f.joinChannel.value = r.joinChannel || '';
  $('#botHint').textContent = r.tokenSet ? `Token gespeichert (${r.tokenHint}). Leer lassen behält ihn.` : 'Noch kein Token gespeichert.';
  if (!r.installed) setState($('#botState'), 'Das Paket discord.js ist nicht installiert (siehe docs/discord-bot.md).', 'bad');
  else setState($('#botState'), BOT_STATE[r.state] + (r.error ? `: ${r.error}` : ''), r.state === 'fehler' ? 'bad' : r.state === 'bereit' ? 'ok' : '');
}
function botBody() {
  const f = $('#botForm'), body = { enabled: f.enabled.checked, statusPublic: f.statusPublic.checked, allowedUsers: f.allowedUsers.value, allowedRoles: f.allowedRoles.value, statusChannel: f.statusChannel.value, commandChannels: f.commandChannels.value, freeGamesChannel: f.freeGamesChannel.value, resultsChannel: f.resultsChannel.value, backupChannel: f.backupChannel.value, joinChannel: f.joinChannel.value };
  if (f.token.value.trim()) body.token = f.token.value.trim();
  return body;
}
$('#botForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { await post('/api/discord-bot', botBody()); e.target.token.value = ''; await loadBot(); setState($('#botState'), 'Gespeichert', 'ok'); }
  catch (err) { setState($('#botState'), err.message, 'bad'); }
});
$('#btnBotTest').addEventListener('click', async () => {
  setState($('#botState'), 'Verbindet …', '');
  try {
    await post('/api/discord-bot', botBody()); $('#botForm').token.value = '';
    const r = await post('/api/discord-bot/test', {});
    setState($('#botState'), r.ok ? 'Verbunden, die Befehle sind bei Discord angemeldet' : `Nicht verbunden: ${r.error || BOT_STATE[r.state]}`, r.ok ? 'ok' : 'bad');
  } catch (err) { setState($('#botState'), err.message, 'bad'); }
});
// ---------- History charts (settings) ----------
let histRange = '24h', histData = null;
const HIST_GAPS = 6 * 60e3; // longer pause between two points = panel was off, the line breaks
const num1 = v => String(Math.round(v * 10) / 10).replace('.', ',');
function histSvg(w, h, inner) { return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Verlauf">${inner}</svg>`; }
function histChart(title, pts, { max, unit, fmt = num1 }) { // pts: [t, value|null]
  const vals = pts.map(p => p[1]).filter(v => v != null);
  if (!vals.length) return '';
  const W = Math.max(280, $('#histBody').clientWidth || 600), H = 96, L = 36, T = 6, B = 16, t0 = histData.from, t1 = histData.to;
  const x = t => L + (t - t0) / (t1 - t0 || 1) * (W - L - 2), y = v => T + (1 - Math.min(v, max) / max) * (H - T - B);
  let d = '', last = null;
  for (const [t, v] of pts) {
    if (v == null) { last = null; continue; }
    d += (last == null || t - last > HIST_GAPS ? 'M' : 'L') + x(t).toFixed(1) + ' ' + y(v).toFixed(1);
    last = t;
  }
  const grid = [0, max / 2, max].map(v => `<line class="hist-grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="hist-axis" x="0" y="${y(v) + 4}">${fmt(v)}</text>`).join('');
  const fmtT = t => new Date(t).toLocaleString('de-DE', histRange === '7d' ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
  const ends = `<text class="hist-axis" x="${L}" y="${H}">${fmtT(t0)}</text><text class="hist-axis hist-axis-end" x="${W}" y="${H}">${fmtT(t1)}</text>`;
  return `<div class="hist-chart"><h3>${title}<span>jetzt ${fmt(vals.at(-1))}${unit} · min ${fmt(Math.min(...vals))}${unit} · max ${fmt(Math.max(...vals))}${unit}</span></h3>${histSvg(W, H, grid + `<path class="hist-line" d="${d}"/>` + ends)}</div>`;
}
function histStrip(names, pts) { // when each server ran: one bar row per game
  const W = Math.max(280, $('#histBody').clientWidth || 600), L = 96, t0 = histData.from, t1 = histData.to;
  const x = t => L + (t - t0) / (t1 - t0 || 1) * (W - L - 2);
  const rows = names.map((name, i) => {
    let bars = '', start = null, prev = null;
    const close = () => { if (start != null) bars += `<rect class="hist-bar" x="${x(start).toFixed(1)}" y="${i * 20 + 4}" width="${Math.max(2, x(prev) - x(start)).toFixed(1)}" height="8"/>`; start = null; };
    for (const p of pts) {
      if (p[3] >> i & 1) { if (start != null && p[0] - prev > HIST_GAPS) close(); start ??= p[0]; prev = p[0]; } else close();
    }
    close();
    return `<text class="hist-axis" x="0" y="${i * 20 + 13}">${esc(name)}</text><rect class="hist-track" x="${L}" y="${i * 20 + 4}" width="${W - L - 2}" height="8"/>${bars}`;
  }).join('');
  return `<div class="hist-chart"><h3>Server aktiv</h3>${histSvg(W, names.length * 20, rows)}</div>`;
}
function drawHistory() {
  const body = $('#histBody'), d = histData;
  if (!d) return;
  const pts = d.points;
  if (pts.length < 10 || pts.at(-1)[0] - pts[0][0] < 10 * 60e3) {
    body.innerHTML = '<p class="muted">Noch zu wenig Daten. Das Panel misst jede Minute, nach etwa 10 Minuten erscheint hier der Verlauf.</p>';
    return;
  }
  d.from = pts[0][0]; d.to = pts.at(-1)[0];
  const names = d.games.map(id => games.find(g => g.id === id)?.name || GAME_NAMES[id] || id);
  const players = pts.map(p => [p[0], p.slice(4).some(v => v != null) ? p.slice(4).reduce((s, v) => s + (v || 0), 0) : null]);
  const pMax = Math.max(4, ...players.map(p => p[1] || 0));
  body.innerHTML = histChart('CPU', pts.map(p => [p[0], p[1]]), { max: 100, unit: ' %', fmt: v => Math.round(v) })
    + histChart('Arbeitsspeicher', pts.map(p => [p[0], p[2] / 1024]), { max: Math.max(1, d.memTotalMb / 1024), unit: ' GB' })
    + histStrip(names, pts)
    + histChart('Spieler', players, { max: pMax, unit: '', fmt: v => Math.round(v) })
    + (players.some(p => p[1] != null) ? '<p class="muted">Spielerzahlen kennt das Panel nur bei MX Bikes ohne Abfrage; bei den anderen Spielen fehlen sie.</p>' : '');
}
async function loadHistory() {
  for (const b of document.querySelectorAll('#histRange .chip')) b.setAttribute('aria-pressed', String(b.dataset.range === histRange));
  try {
    const r = await api(`/api/history?range=${histRange}`);
    histData = r;
    drawHistory();
  } catch (e) { $('#histBody').innerHTML = `<p class="state bad">${esc(e.message)}</p>`; }
}
$('#histRange').addEventListener('click', e => {
  const r = e.target.closest('[data-range]')?.dataset.range;
  if (r) { histRange = r; loadHistory(); }
});
window.addEventListener('resize', () => { if (!$('#view-settings').hidden) drawHistory(); });
$('#pwForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  try {
    await post('/api/settings/password', { current: f.current.value, next: f.next.value });
    f.reset();
    setState($('#pwState'), 'Passwort geändert. Alle anderen Geräte müssen sich neu anmelden.', 'ok');
  } catch (err) { setState($('#pwState'), err.message, 'bad'); }
});
onUpload('#btnReport', async () => {
  setState($('#reportState'), 'Wird gesendet …');
  try { await post('/api/logs/report', { game: $('#logGame').value }); setState($('#reportState'), 'Gesendet. Die Datei liegt jetzt in Discord.', 'ok'); }
  catch (err) { setState($('#reportState'), err.message, 'bad'); }
});
$('#btnLogoutOthers').addEventListener('click', async () => {
  try { await post('/api/settings/logout-others'); setState($('#sessState'), 'Alle anderen sind abgemeldet', 'ok'); }
  catch (err) { setState($('#sessState'), err.message, 'bad'); }
});

// ---------- Panel update (gear) ----------
$('#btnUpdCheck').addEventListener('click', async () => {
  const btn = $('#btnUpdCheck');
  btn.disabled = true;
  $('#btnUpdRun').hidden = true;
  $('#updList').innerHTML = '';
  setState($('#updState'), 'Suche nach Updates …');
  try {
    const r = await api('/api/update/check');
    $('#updInfo').textContent = `Installiert: Stand ${r.commit} vom ${new Date(r.date).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}.`;
    $('#updList').innerHTML = r.subjects.map(s => `<li>${esc(s)}</li>`).join('') + (r.behind > r.subjects.length ? `<li class="muted">und ${r.behind - r.subjects.length} weitere</li>` : '');
    if (!r.behind) setState($('#updState'), 'Das Panel ist auf dem neuesten Stand.', 'ok');
    else if (!r.canRun) setState($('#updState'), `${r.behind} neue Änderung(en). Unter Windows aktualisiert sich das Panel nicht selbst.`);
    else if (r.dirty.length) setState($('#updState'), `${r.behind} neue Änderung(en), aber im Panel-Ordner gibt es lokale Änderungen an: ${r.dirty.join(', ')}. Sichere sie oder verwirf sie mit "git checkout -- <datei>".`, 'bad');
    else {
      setState($('#updState'), `${r.behind} neue Änderung(en).` + (r.systemd ? '' : ' Das Panel läuft nicht als Dienst, nach dem Aktualisieren startest du es selbst neu.'));
      $('#btnUpdRun').hidden = false;
    }
  } catch (err) { setState($('#updState'), err.message, 'bad'); }
  btn.disabled = false;
});
$('#btnUpdRun').addEventListener('click', async () => {
  if (!confirm('Das Panel lädt den neuen Stand und startet neu. Laufende Spielserver werden dabei gestoppt. Von selbst starten sie danach nur, wenn „Mit dem Server-Rechner starten“ an ist, sonst startest du sie wieder von Hand. Jetzt aktualisieren?')) return;
  $('#btnUpdRun').disabled = $('#btnUpdCheck').disabled = true;
  setState($('#updState'), 'Lade Update …');
  let r, boot;
  try { ({ boot } = await api('/api/me')); r = await post('/api/update/run'); }
  catch (err) {
    setState($('#updState'), err.message, 'bad');
    $('#btnUpdRun').disabled = $('#btnUpdCheck').disabled = false;
    return;
  }
  $('#btnUpdRun').hidden = true;
  $('#btnUpdRun').disabled = $('#btnUpdCheck').disabled = false;
  if (!r.restarting) return setState($('#updState'), `Update installiert. ${r.message}`, 'ok');
  setState($('#updState'), r.message + ' Die Seite lädt danach von selbst neu.');
  // Logins survive the restart: the new process shows by its boot id (or the old one went away in between).
  const until = Date.now() + 180e3;
  let wentDown = false;
  while (Date.now() < until) {
    await new Promise(ok => setTimeout(ok, 1500));
    try {
      const me = await (await fetch('/api/me', { cache: 'no-store' })).json();
      if (wentDown || !me.authed || me.boot !== boot) { try { sessionStorage.setItem('mxbp-updated', '1'); } catch {} return location.reload(); }
    } catch { wentDown = true; }
  }
  setState($('#updState'), 'Das Panel ist nach 3 Minuten noch nicht wieder da. Sieh auf dem Server mit "systemctl status mxb-panel" nach.', 'bad');
});

async function boot() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  api('/api/me').then(r => { $('#chkEvery').checked = !!r.every; }).catch(() => {}); // before the login the answer is always "off"
  try { // right after an update the page reloads: say once that it worked
    if (sessionStorage.getItem('mxbp-updated')) {
      sessionStorage.removeItem('mxbp-updated');
      const b = $('#updDone');
      b.hidden = false;
      setTimeout(() => { b.hidden = true; }, 12000);
    }
  } catch {}
  connectEvents();
  await loadGames();
  renderReach();
  if (!location.hash) { // reopen the game used last time
    let last = 'mxbikes';
    try { last = localStorage.getItem('game') || 'mxbikes'; } catch {}
    if (last !== 'mxbikes' && games.some(g => g.id === last)) history.replaceState(null, '', `#g/${last}/overview`);
  }
  route();
  loadSystem();
  systemTimer ??= setInterval(loadSystem, 10000); // boot() runs again after a re-login
}
let systemTimer;
// The game switcher: retried until it works, otherwise Minecraft and Assetto Corsa would just be missing.
// Asked at page load together with /api/me (one round trip less before the page can draw); only used if the login is valid.
let earlyGames = api('/api/games');
earlyGames.catch(() => {});
async function loadGames(retry = 0) {
  let ok = true;
  try { games = await (retry || !earlyGames ? api('/api/games') : earlyGames); earlyGames = null; for (const g of games) gameStatus[g.id] = g.status; }
  catch {
    ok = false;
    setTimeout(() => loadGames(retry + 1).then(done => { if (done && /^#g\//.test(location.hash)) route(); }), Math.min(2000 * 2 ** retry, 30000));
  }
  renderSwitch();
  return ok;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && systemTimer) loadSystem(); });
// sessionStorage lives as long as the tab: with "password at every opening" a new tab (or browser) asks again.
for (const p of location.hash.startsWith('#g/') ? [`/api/g/${location.hash.split('/')[1]}`] : ['', '#setup'].includes(location.hash) ? ['/api/setup'] : []) {
  const r = fetch(p).then(res => (res.ok ? res.json() : Promise.reject())).catch(() => request(p, {})); // not logged in yet: no message, asked again when needed
  r.catch(() => {});
  early.set(p, r);
}
setTimeout(() => early.clear(), 5000); // an unused answer must not turn up later as if it were new
api('/api/me').then(r => {
  $('#chkEvery').checked = !!r.every;
  if (r.authed && !(r.every && !sessionStorage.getItem('mxbp-tab'))) boot(); else { earlyGames = null; showLogin(); }
}).catch(e => { earlyGames = null; showLogin(); $('#loginErr').textContent = e.message; }); // else the page stays blank
$('#chkEvery').addEventListener('change', async e => {
  try { await post('/api/settings/login-every-time', { on: e.target.checked }); sessionStorage.setItem('mxbp-tab', '1'); setState($('#everyState'), e.target.checked ? 'Eingeschaltet' : 'Ausgeschaltet', 'ok'); }
  catch (err) { e.target.checked = !e.target.checked; setState($('#everyState'), err.message, 'bad'); }
});
// PWA: zum Einschalten die Zeilen darunter einkommentieren (nur über HTTPS oder auf localhost, sonst lehnt der Browser ab)
// if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});

// --- Minecraft: Welt & Regeln -------------------------------------------
const WORLD_GROUPS = { world: 'Welten', server: 'Server', mobs: 'Spawning und Dimensionen', perf: 'Leistung und Netzwerk' };
const RULE_TEXT = { true: '\u2713', false: '\u2715' };
let wData = null;
const wToggle = (attr, key, on, label = key) => `<button type="button" class="wtog ${on ? 'on' : 'off'}" ${attr}="${esc(key)}" data-orig="${on}" data-val="${on}" aria-pressed="${on}" aria-label="${esc(label)}"><span aria-hidden="true">${RULE_TEXT[on]}</span><span class="sr">${on ? 'An' : 'Aus'}</span></button>`;
const wStep = (attr, key, val, min, max, label = key) => `<span class="wstep"><button type="button" data-step="-1" aria-label="Weniger">\u2212</button><input type="number" ${attr}="${esc(key)}" aria-label="${esc(label)}" data-orig="${esc(val)}" value="${esc(val)}" min="${min}" max="${max}"><button type="button" data-step="1" aria-label="Mehr">+</button></span>`;
const wCard = (label, ctrl, raw, help) => `<div class="wcard"><div class="wrow"><span class="wlabel">${esc(label)}</span>${ctrl}</div>${help ? `<small class="muted">${esc(help)}</small>` : ''}<code class="wraw">${esc(raw)}</code></div>`;
const wChips = (list, on) => list.length ? list.map(n => `<span class="chip">${esc(n)}${on === undefined ? '' : `<button type="button" data-dp="${esc(n)}" data-en="${!on}" aria-label="${on ? 'Deaktivieren' : 'Aktivieren'}: ${esc(n)}">${on ? '\u00d7' : '+'}</button>`}</span>`).join('') : '<span class="muted">keine</span>';
function renderWorld(d) {
  wData = d;
  const fieldCard = f => {
    const attr = 'data-p';
    const ctrl = f.type === 'bool' ? wToggle(attr, f.key, String(f.value) === 'true', f.label)
      : f.type === 'enum' ? `<select ${attr}="${esc(f.key)}" aria-label="${esc(f.label)}" data-orig="${esc(f.value)}">${f.options.map(([v, n]) => `<option value="${esc(v)}" ${v === f.value ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`
      : f.type === 'int' ? wStep(attr, f.key, f.value, f.min, f.max, f.label)
      : `<input ${attr}="${esc(f.key)}" aria-label="${esc(f.label)}" data-orig="${esc(f.value)}" value="${esc(f.value)}" maxlength="${f.max}" ${f.locked ? 'readonly' : ''}>`;
    return wCard(f.label, ctrl, `${f.key}: ${f.value === '' ? '(leer)' : f.value}`, f.help);
  };
  const group = g => `<h2>${WORLD_GROUPS[g]}</h2><div class="wgrid">${d.fields.filter(f => f.group === g).map(fieldCard).join('')}</div>`;
  const w = d.world;
  const dp = w.datapacks;
  const info = `<div class="wcard wide"><span class="wlabel">Aktivierte Funktionen</span><div class="chips">${wChips(w.features)}</div><code class="wraw">enabled_features: [${esc(w.features.join(', '))}]</code></div>
    <div class="wcard wide"><span class="wlabel">Aktivierte Datapacks</span><div class="chips">${wChips(dp.enabled, true)}</div><code class="wraw">DataPacks.Enabled: [${esc(dp.enabled.join(', '))}]</code></div>
    <div class="wcard wide"><span class="wlabel">Deaktivierte Datapacks</span><div class="chips">${wChips(dp.disabled, false)}</div><code class="wraw">DataPacks.Disabled: [${esc(dp.disabled.join(', '))}]</code></div>
    ${w.bonusChest === null ? '' : wCard('Bonustruhe', `<span class="muted">${w.bonusChest ? 'Ja' : 'Nein'}</span>`, `bonus_chest: ${w.bonusChest}`, 'Wird nur beim Erzeugen der Welt festgelegt.')}`;
  const rules = d.rules.map(r => wCard(r.key, !r.available ? '<span class="muted">nicht verfügbar</span>' : r.type === 'bool' ? wToggle('data-r', r.key, r.value) : wStep('data-r', r.key, r.value, 0, 2147483647), `${r.key}: ${r.value}${r.known ? '' : ' (Standard)'}`)).join('');
  setHTML($('#gWorld'), `<p class="muted">Einstellungen aus der Datei gelten ab dem nächsten Start. Spielregeln und Datapacks wirken sofort, aber nur, solange der Server läuft. Version: ${esc(d.version || '–')}.</p>
    ${group('world')}<div class="wgrid">${info}</div>
    <h2>Spielregeln</h2>${d.rulesNote ? `<p class="muted">${esc(d.rulesNote)}</p>` : ''}${d.running ? '' : '<p class="muted">Der Server ist aus: Spielregeln lassen sich erst ändern, wenn er läuft.</p>'}
    ${w.savedAt ? `<p class="muted">Welt gespeichert am ${esc(new Date(w.savedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }))}. Die Werte können neuer sein, als in der Datei steht.</p>` : ''}
    <div class="wgrid three"${d.running ? '' : ' inert aria-disabled="true"'}>${rules}</div>
    ${group('server')}${group('mobs')}${group('perf')}
    <p class="warn muted">Hinweis: Spieler ohne gekauftes Minecraft kommen nur auf den Server, wenn „Nur echte Minecraft-Accounts“ (online-mode) unter „Einstellungen“ aus ist. Das ist unsicher: jeder kann sich dann als beliebiger Spieler ausgeben, auch als Operator.</p>
    <div class="wbar"><button class="btn primary" type="button" id="wSave">Speichern</button> <span class="state" id="wState" role="status"></span></div>`);
}
// keep: a refresh after the server started or stopped; what was changed and not saved stays.
async function loadWorld(keep) {
  const id = currentGame;
  if (!keep) showLoading($('#gWorld'));
  try {
    const d = await api(`/api/g/${id}/world`);
    if (id !== currentGame || gSec !== 'world') return;
    const fields = () => [...$('#gWorld').querySelectorAll('[data-p],[data-r]')];
    const key = el => (el.dataset.p !== undefined ? `p ${el.dataset.p}` : `r ${el.dataset.r}`);
    const typed = new Map(keep ? fields().filter(el => wVal(el) !== el.dataset.orig).map(el => [key(el), wVal(el)]) : []);
    renderWorld(d);
    for (const el of fields()) {
      const v = typed.get(key(el));
      if (v === undefined || v === wVal(el) || (el.dataset.r !== undefined && !d.running)) continue; // rules are locked while it is off
      if (el.classList.contains('wtog')) el.click(); else el.value = v;
    }
  } catch (e) { if (!keep) setHTML($('#gWorld'), `<p class="state bad">${esc(e.message)}</p>`); }
}
const wVal = el => el.classList.contains('wtog') ? el.dataset.val : el.value;
$('#gWorld').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.classList.contains('wtog')) {
    const on = t.dataset.val !== 'true';
    t.dataset.val = on; t.classList.toggle('on', on); t.classList.toggle('off', !on); t.setAttribute('aria-pressed', on);
    t.firstElementChild.textContent = RULE_TEXT[on]; t.lastElementChild.textContent = on ? 'An' : 'Aus';
  } else if (t.dataset.step) {
    const i = t.parentNode.querySelector('input');
    i.value = Math.min(+i.max, Math.max(+i.min, (+i.value || 0) + +t.dataset.step));
  } else if (t.dataset.dp !== undefined) {
    try { await post(`/api/g/${currentGame}/world`, { datapack: { name: t.dataset.dp, enable: t.dataset.en === 'true' } }); setState($('#wState'), 'Gesendet. Die Liste aktualisiert sich nach dem nächsten Speichern der Welt.', 'ok'); }
    catch (err) { setState($('#wState'), err.message, 'bad'); }
  } else if (t.id === 'wSave') {
    const props = {}, rules = {};
    for (const el of $('#gWorld').querySelectorAll('[data-p],[data-r]')) {
      if (el.readOnly || wVal(el) === el.dataset.orig) continue;
      (el.dataset.p !== undefined ? props : rules)[el.dataset.p ?? el.dataset.r] = wVal(el);
    }
    try {
      await post(`/api/g/${currentGame}/world`, { props, rules });
      await loadWorld(); // draws the page anew, so the message comes after it
      setState($('#wState'), 'Gespeichert', 'ok');
    } catch (err) { setState($('#wState'), err.message, 'bad'); }
  }
});

// ---------- playit: ping and custom tunnels (settings) ----------
let pingData = null, pingTimer = null;
const pingWord = ms => (ms < 60 ? 'gut' : ms < 120 ? 'ok' : 'hoch');
function pingText() {
  if (!pingData) return '';
  const { api: a, jitter, loss, level, relay, relayHost, relayNote } = pingData;
  let t = a === null ? 'Ping zu playit.gg: keine Antwort' : `Ping ${a} ms, Schwankung ${jitter} ms, Verluste ${loss} % (${level})`;
  if (relayHost) t += relay === null ? ` · ${relayHost}: keine Antwort` : ` · ${relayHost}: ${relay} ms, ${pingWord(relay)}`;
  else if (relayNote) t += ` · Relay: ${relayNote}`;
  return t;
}
function showPing() {
  const t = pingText();
  document.querySelectorAll('[data-ping]').forEach(el => { el.textContent = t ? ` · ${t}` : ''; el.title = 'Verbindungszeit vom Server zu playit.gg, nicht der Ping der Spieler'; });
  const s = $('#ptPing');
  if (s) s.textContent = t ? `${t}. Gemessen wird die Verbindungszeit vom Server zu playit.gg, nicht der Ping der Spieler.${pingData?.hint ? ' ' + pingData.hint : ''}` : '';
}
async function refreshPing(fresh) {
  try { pingData = await api('/api/playit/ping' + (fresh ? '?fresh=1' : '')); showPing(); } catch {}
}
// Only while a view with the playit block is on screen; otherwise the timer stops.
function pingTick() {
  const seen = !document.hidden && (!$('#view-settings').hidden || [...document.querySelectorAll('[data-reach]')].some(e => e.offsetParent));
  if (!seen) { clearInterval(pingTimer); pingTimer = null; return; }
  refreshPing();
}
const PT_GAME = { mxbikes: 'MX Bikes', minecraft: 'Minecraft', assetto: 'Assetto Corsa', beammp: 'BeamMP' };
const PT_PROTO = { tcp: 'TCP', udp: 'UDP', both: 'TCP+UDP' };
async function loadTunnels() {
  if (!pingTimer) pingTimer = setInterval(pingTick, 30000);
  let r;
  try { r = await api('/api/playit/tunnels'); } catch (e) { return setState($('#ptState'), e.message, 'bad'); }
  $('#ptForm').hidden = !r.linked;
  setHTML($('#ptRegion'), r.linked ? regionHTML(r) : '');
  if (!r.linked) return setHTML($('#ptList'), '<p class="muted">playit.gg ist noch nicht verbunden. Verbinde es auf der Seite eines Spiels unter „Erreichbarkeit“.</p>');
  setHTML($('#ptList'), r.tunnels.length ? `<ul class="addr-list pt-list">${r.tunnels.map(t => {
    const label = t.kind === 'game' ? `${esc(PT_GAME[t.game] || t.game)} (vom Panel)` : `${esc(t.name)}${t.proto ? ` · ${PT_PROTO[t.proto]} ${t.port}` : ''}`;
    const addr = t.address ? `<span class="addr">${esc(t.address)}</span><button class="btn small" type="button" data-pt-copy="${esc(t.address)}">Kopieren</button>`
      : `<span class="muted">${esc(t.error || t.disabled || (t.pending ? 'wartet auf eine Adresse …' : 'noch keine Adresse'))}</span>`;
    const del = t.kind === 'custom' ? `<button class="btn small" type="button" data-pt-del="${esc(t.name)}">Löschen</button>` : '';
    return `<li><span class="pt-name">${label}</span>${addr}${del}</li>`;
  }).join('')}</ul>` : '<p class="muted">Noch keine Tunnel.</p>');
}
$('#ptForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button');
  b.disabled = true;
  setState($('#ptState'), 'Tunnel wird angelegt …');
  try {
    const r = await post('/api/playit/tunnels', { name: f.name.value.trim(), proto: f.proto.value, port: Number(f.port.value) });
    f.reset();
    setState($('#ptState'), `Tunnel angelegt: ${r.address}`, 'ok');
  } catch (err) { setState($('#ptState'), err.message, 'bad'); }
  b.disabled = false;
  loadTunnels();
});
$('#ptList').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.ptCopy) { await copyText(b.dataset.ptCopy); b.textContent = 'Kopiert'; return; }
  if (!b.dataset.ptDel || !confirm(`Tunnel „${b.dataset.ptDel}“ löschen? Die Adresse ist danach weg.`)) return;
  b.disabled = true;
  try { await api(`/api/playit/tunnels/${encodeURIComponent(b.dataset.ptDel)}`, { method: 'DELETE' }); setState($('#ptState'), 'Tunnel gelöscht', 'ok'); }
  catch (err) { setState($('#ptState'), err.message, 'bad'); }
  loadTunnels();
});
