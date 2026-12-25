// playit.gg: makes game servers reachable without port forwarding. The panel runs its own playit agent
// (no root, own secret in data/), links it to the user's playit account once (claim link), then creates
// one tunnel per game port through playit's API and reads back the public addresses.
// The API is not officially documented; names follow the agent's source (github.com/playit-cloud/playit-agent).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const EventEmitter = require('events');
const store = require('./store');
const { createProc } = require('./proc');

// playitd builds per CPU (release asset names); other CPUs have none.
const ARCH = { x64: 'amd64', arm64: 'aarch64', arm: 'armv7', ia32: 'i686' };
const cfg = {
  api: 'https://api.playit.gg',
  binUrl: ARCH[process.arch] && `https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-linux-${ARCH[process.arch]}`,
};
const dir = () => path.join(store.paths.data, 'playit');
const secretFile = () => path.join(dir(), 'playit.toml');
const stateFile = () => path.join(dir(), 'state.json');
const claimFile = () => path.join(dir(), 'claim.json');
const binFile = () => path.join(dir(), 'playitd');
const agent = createProc('playit');
const events = new EventEmitter(); // 'change': claim or link state moved, the UI should refresh
const changed = () => events.emit('change');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pollMs = () => cfg.pollMs ?? 2000;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
const state = () => readJson(stateFile(), { games: {} });
const saveState = s => writeJson(stateFile(), s);
const secret = () => {
  try { return fs.readFileSync(secretFile(), 'utf8').match(/secret_key\s*=\s*"([0-9a-fA-F]+)"/)?.[1] || ''; } catch { return ''; }
};

const MESSAGES = {
  Network: 'playit.gg ist gerade nicht erreichbar. Prüfe die Internetverbindung des Servers.',
  RateLimited: 'playit.gg bremst gerade (zu viele Anfragen). Warte eine Minute und versuche es dann noch einmal.',
  Internal: 'playit.gg hat gerade eine Störung. Versuche es in ein paar Minuten noch einmal.',
  RequiresPlayitPremium: 'Dafür brauchst du playit Premium (TCP-Tunnel). Ohne Premium gib den Port im Router frei.',
  RequiresVerifiedAccount: 'Bestätige zuerst die E-Mail-Adresse in deinem playit.gg-Konto.',
  EmailMustBeVerified: 'Bestätige zuerst die E-Mail-Adresse in deinem playit.gg-Konto.',
  GuestAccountNotAllowed: 'Mit einem Gast-Konto geht das nicht. Leg bei playit.gg ein richtiges Konto an.',
  AgentNotSelfManaged: 'Dieser playit-Agent darf keine Tunnel anlegen. Trenne playit und verbinde neu.',
  InvalidAgentKey: 'Der playit-Schlüssel gilt nicht mehr (z. B. im playit-Konto gelöscht). Trenne playit und verbinde neu.',
  NoLongerValid: 'Der playit-Schlüssel gilt nicht mehr (z. B. im playit-Konto gelöscht). Trenne playit und verbinde neu.',
  AccountDoesNotExist: 'Das playit-Konto gibt es nicht mehr. Trenne playit und verbinde neu.',
  CodeExpired: 'Der Link ist abgelaufen. Erzeuge einen neuen.',
  InvalidCode: 'Der Link ist ungültig. Erzeuge einen neuen.',
  UserRejected: 'Auf playit.gg abgelehnt. Erzeuge einen neuen Link, wenn du es noch einmal versuchen willst.',
  // playit's answer to /tunnels/create while the freshly started agent has not registered yet
  AgentVersionTooOld: 'Der playit-Agent ist noch nicht mit playit.gg verbunden. Warte kurz und klick dann noch einmal auf „Über playit.gg“.',
};
const REVOKED = new Set(['InvalidAgentKey', 'NoLongerValid', 'AccountDoesNotExist']);
// Tunnel location: playit's PlayitNetwork names. Only sent when the account may pick a region (account_features.regional_tunnels).
const REGIONS = {
  'germany': 'Deutschland', 'united-kingdom': 'Großbritannien', 'sweden': 'Schweden', 'poland': 'Polen', 'romania': 'Rumänien',
  'europe': 'Europa', 'north-america': 'Nordamerika', 'asia': 'Asien', 'india': 'Indien', 'south-america': 'Südamerika',
  'japan': 'Japan', 'australia': 'Australien', 'global': 'Global',
};
let accountRegional = null; // null: not asked yet
let regionNote = ''; // last time a region was refused and the tunnel went to automatic
let revoked = false; // the stored secret was refused: the UI offers "trennen und neu verbinden"

// Every call: POST JSON, answer {status: success|fail|error, data}. fail: data is the reason string;
// error: data is {type: auth|validation|internal|path-not-found, message}. Errors carry .reason and .transient.
async function api(p, body = {}, key = secret()) {
  let res, json;
  try {
    res = await fetch(cfg.api + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Agent-Key ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.timeoutMs ?? 15000),
    });
    json = await res.json().catch(() => null);
  } catch {
    throw Object.assign(new Error(MESSAGES.Network), { reason: 'Network', transient: true });
  }
  if (json?.status === 'success') {
    if (key && revoked) { revoked = false; changed(); } // one wrong answer must not stop the restarts for good
    if (p === '/v1/agents/rundata' && json.data?.account_features) accountRegional = !!json.data.account_features.regional_tunnels;
    return json.data;
  }
  const d = json?.data;
  let reason = typeof d === 'string' ? d : d?.type === 'auth' ? d.message : d?.error || d?.type || String(res.status);
  if (res.status === 429) reason = 'RateLimited';
  else if (!json || res.status >= 500 || reason === 'internal') reason = 'Internal';
  const transient = ['RateLimited', 'Internal'].includes(reason);
  if (key && REVOKED.has(reason) && !revoked) { revoked = true; changed(); }
  const detail = d?.type === 'validation' && typeof d.message === 'string' ? `${reason}: ${d.message}` : reason;
  throw Object.assign(new Error(MESSAGES[reason] || `playit.gg meldet: ${detail}`), { reason, transient });
}

// ---------- Linking the agent to an account ----------
// claim: { code, url, since, game, state: wartet|verbindet|fertig|abgelaufen|fehler, phase, error, note, result }
// Persisted in claim.json while it runs, so a panel restart mid-claim picks it up again (resumeClaim).
const CLAIM_MS = 15 * 60e3; // playit's claim codes do not live much longer
let claim = null;
let afterLink = null; // set by the routes: creates the tunnels for the game the user linked from

const running = c => c && (c.state === 'wartet' || c.state === 'verbindet');

function startClaim(game) {
  if (running(claim)) {
    if (game && claim.game !== game) { claim.game = game; writeJson(claimFile(), { code: claim.code, since: claim.since, game }); }
    return claimView();
  }
  runClaim({ code: crypto.randomBytes(5).toString('hex'), since: Date.now(), game: game || null });
  return claimView();
}

function runClaim({ code, since, game }) {
  const c = claim = { code, url: `https://playit.gg/claim/${code}`, since, game, state: 'wartet', phase: '', error: '', note: '', result: null };
  writeJson(claimFile(), { code, since, game });
  changed();
  claimLoop(c).catch(e => finish(c, 'fehler', e.message));
}

function finish(c, st, error = '') {
  if (claim !== c) return;
  Object.assign(c, { state: st, error, note: '' });
  fs.rmSync(claimFile(), { force: true });
  changed();
}

async function claimLoop(c) {
  const live = () => claim === c; // cancel, reset or a new link end this loop
  let fails = 0;
  const retry = async e => { // transient trouble: keep waiting, back off up to 30 s
    c.note = e.message; changed();
    await sleep(Math.min(pollMs() * 2 ** ++fails, 30000));
  };
  // 1) wait until the user clicked Accept on playit.gg
  for (;;) {
    if (!live()) return;
    if (Date.now() - c.since > CLAIM_MS) return finish(c, 'abgelaufen');
    let r;
    try {
      // self-managed: the only agent type that may create its own tunnels
      r = await api('/claim/setup', { code: c.code, agent_type: 'self-managed', version: 'mxb-panel 2.0' }, '');
    } catch (e) {
      if (!live()) return;
      if (e.reason === 'CodeExpired' || e.reason === 'InvalidCode') return finish(c, 'abgelaufen');
      if (!e.transient) throw e;
      await retry(e);
      continue;
    }
    if (!live()) return;
    if (r === 'UserRejected') throw new Error(MESSAGES.UserRejected);
    if (r === 'UserAccepted') break;
    if (r !== c.phase || c.note || fails) { c.phase = r; c.note = ''; fails = 0; changed(); }
    await sleep(pollMs());
  }
  // 2) fetch the key; right after Accept the exchange can still say NotAccepted for a moment
  c.state = 'verbindet'; c.note = ''; changed();
  let key;
  for (let i = 0; ; i++) {
    try { key = (await api('/claim/exchange', { code: c.code }, ''))?.secret_key; break; } catch (e) {
      if (!live()) return;
      if (e.reason === 'CodeExpired') return finish(c, 'abgelaufen');
      if (!(e.transient || e.reason === 'NotAccepted') || i >= 9) throw e;
      await sleep(pollMs());
    }
  }
  if (!live()) return;
  if (!/^[0-9a-fA-F]+$/.test(key || '')) throw new Error('playit.gg hat keinen gültigen Schlüssel geliefert. Erzeuge einen neuen Link.');
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(secretFile(), `secret_key = "${key}"\n`, { mode: 0o600 });
  revoked = false;
  fs.rmSync(claimFile(), { force: true });
  changed();
  // 3) agent and tunnels; their errors show up separately (agentError, claim.error) but the link stands
  await startAgent().catch(() => {}); // agent errors are shown through agentError
  if (c.game && afterLink) {
    c.phase = 'Tunnel'; changed();
    try { c.result = await afterLink(c.game); } catch (e) { c.error = e.message; }
  }
  finish(c, 'fertig', c.error);
}

function cancelClaim() {
  claim = null;
  fs.rmSync(claimFile(), { force: true });
  changed();
}

// After a panel restart: continue a claim that was still waiting. (The routes skip this in the Windows preview.)
function resumeClaim() {
  if (secret() || running(claim)) return;
  const saved = readJson(claimFile(), null);
  if (saved && /^[0-9a-f]{10}$/.test(saved.code) && Date.now() - saved.since < CLAIM_MS) runClaim(saved);
  else fs.rmSync(claimFile(), { force: true });
}

const claimView = () => claim && {
  url: claim.url, state: claim.state, phase: claim.phase, since: claim.since, expires: claim.since + CLAIM_MS,
  game: claim.game, error: claim.error, note: claim.note, result: claim.result,
};

// Unlink: delete the tunnels the panel made (best effort, otherwise they linger in the account and count
// against the free plan's limit), stop the agent, forget the key.
// Returns { warning } when tunnels may be left in the account, so the user can remove them there.
async function reset() {
  claim = null;
  fs.rmSync(claimFile(), { force: true });
  let warning = '';
  if (secret() && !revoked) {
    try {
      const run = await api('/v1/agents/rundata');
      let left = 0;
      for (const t of [...run.tunnels, ...run.pending]) {
        if (String(t.name).startsWith('panel-') && t.id) await api('/tunnels/delete', { tunnel_id: t.id }).catch(() => { left++; });
      }
      if (left) warning = `${left} Tunnel ${left === 1 ? 'konnte' : 'konnten'} nicht gelöscht werden. Entferne sie bitte im playit-Konto auf playit.gg.`;
    } catch (e) {
      warning = `Die Tunnel konnten nicht abgefragt werden (${e.message}) Sieh im playit-Konto auf playit.gg nach und entferne übrige Tunnel dort.`;
    }
  }
  agent.stop();
  clearTimeout(retryTimer);
  tries = 0; problem = ''; misses = {};
  fs.rmSync(secretFile(), { force: true });
  saveState({ games: {}, custom: [], region: state().region });
  revoked = false;
  agentError = '';
  changed();
  return { warning };
}

// ---------- The agent process ----------
let agentJob = null;
let agentError = '';
const logFile = () => path.join(dir(), 'playit.log');

// Last lines of what the agent said: its own log file (-l) and its output, for the error in the UI.
function agentLog(n = 8) {
  let file = [];
  try {
    const fd = fs.openSync(logFile(), 'r');
    try {
      const size = fs.fstatSync(fd).size, len = Math.min(size, 16384), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      file = buf.toString('utf8').split(/\r?\n/).filter(l => l.trim());
    } finally { fs.closeSync(fd); }
  } catch {} // no log file yet
  return [...file.slice(-n), ...agent.log.filter(l => !l.startsWith('[Panel]')).slice(-n)].slice(-n);
}
// "[Panel] playit beendet (Code 1)." or "[Panel] Fehler beim Start: …", pushed by proc.js
const lastExit = () => [...agent.log].reverse().find(l => /^\[Panel\] (playit beendet|Fehler beim Start)/.test(l))?.slice(8) || 'playit beendet';
const exitMessage = () => `Der playit-Agent ist ausgegangen (${lastExit().replace(/\.$/, '')}). Die letzten Zeilen aus seinem Log stehen unten.`;

// Single flight: claim end, route start and a manual retry may all ask at once. manual: the button, the quick tries start over.
function startAgent(manual) {
  if (manual) tries = 0;
  agentJob ||= runAgent()
    .then(() => { agentError = ''; }, e => { agentError = e.message; restartLater(e.message); throw e; })
    .finally(() => { agentJob = null; changed(); });
  return agentJob;
}

async function runAgent() {
  if (process.platform === 'win32' && !cfg.command) return; // preview on Windows: never run a tunnel from the user's PC
  if (agent.status().running || !secret()) return;
  const [cmd, pre] = cfg.command || [binFile(), []]; // cfg.command: tests run a stand-in
  if (!cfg.command && !fs.existsSync(binFile())) {
    agent.push('[Panel] playit-Agent wird heruntergeladen …');
    await download();
    if (!secret()) return; // unlinked (reset) during the download: an agent without key would ask for its own claim
  }
  agent.start(cmd, [...pre, '--secret-path', secretFile(), '--socket-path', path.join(dir(), 'playitd.sock'), '-l', logFile()], { cwd: dir() });
  // A wrong binary or key ends it within a moment; report that here instead of "läuft".
  const ended = new Promise(r => {
    const on = s => { if (!s.running) { agent.events.off('status', on); r(true); } };
    agent.events.on('status', on);
    setTimeout(() => { agent.events.off('status', on); r(false); }, cfg.startCheckMs ?? 3000).unref?.();
  });
  if (await ended) throw new Error(exitMessage());
}

// The agent ended or did not start (crash, no internet after a reboot): 3 quick tries, then one every 5 minutes for
// as long as playit is linked, so the server comes back by itself. A run of 10 minutes starts the count over.
let tries = 0, retryTimer = null, stableTimer = null;
function restartLater(why) {
  clearTimeout(retryTimer); // one plan only
  if (!secret() || revoked || agent.wasStopped() || (!cfg.command && !cfg.binUrl)) return;
  const quick = tries++ < 3, ms = quick ? cfg.restartMs ?? 10000 : cfg.slowRestartMs ?? 300000;
  agentError = quick ? `${why} Neuer Start in ${Math.round(ms / 1000)} Sekunden …`
    : `${why} Er ist 3-mal ohne Erfolg neu gestartet. Das Panel versucht es jetzt alle 5 Minuten weiter. Prüf das Log.`;
  changed();
  retryTimer = setTimeout(() => {
    if (!agent.status().running && !agent.wasStopped() && secret() && !revoked) startAgent().catch(() => {}); // it plans the next try
  }, ms);
  retryTimer.unref?.();
}
agent.events.on('status', s => {
  clearTimeout(stableTimer);
  if (s.running) { stableTimer = setTimeout(() => { tries = 0; }, cfg.stableMs ?? 10 * 60e3); stableTimer.unref?.(); return; }
  if (agentJob || agent.wasStopped() || !secret() || revoked) return; // startup failures: startAgent plans those
  restartLater(exitMessage());
});

// GitHub publishes a SHA-256 for every release file. Only for the real download address (tests use their own server).
const RELEASES = 'https://github.com/playit-cloud/playit-agent/';
// null: it could not be looked up, then the download is not taken.
async function expectedDigest() {
  if (!cfg.binUrl?.startsWith(RELEASES)) return '';
  try {
    const res = await fetch('https://api.github.com/repos/playit-cloud/playit-agent/releases/latest', { headers: { 'User-Agent': 'mxb-panel/2.0', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
    const asset = (await res.json()).assets?.find(a => a.name === `playit-linux-${ARCH[process.arch]}`);
    return /^sha256:([0-9a-f]{64})$/.exec(asset?.digest || '')?.[1] || null;
  } catch { return null; }
}
const MAX_BIN = 100 << 20;

// Three tries, then a German error the UI shows with a retry button.
async function download() {
  if (!cfg.binUrl) throw new Error(`playit.gg bietet für diesen Prozessor (${process.arch}) kein Programm an. Gib den Port stattdessen im Router frei.`);
  let last;
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(pollMs() * 2 ** i);
    try {
      const res = await fetch(cfg.binUrl, { headers: { 'User-Agent': 'mxb-panel/2.0' }, signal: AbortSignal.timeout(cfg.downloadMs ?? 120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get('content-length')) > MAX_BIN) throw new Error('Datei zu groß');
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BIN) throw new Error('Datei zu groß');
      if (buf.subarray(0, 4).toString('latin1') !== '\x7fELF') throw new Error('keine Linux-Programmdatei');
      const sum = require('crypto').createHash('sha256').update(buf).digest('hex');
      const want = await expectedDigest();
      if (want === null) throw new Error('die Prüfsumme lässt sich bei GitHub gerade nicht abfragen');
      if (want && want !== sum) throw new Error('Prüfsumme stimmt nicht mit der von GitHub überein');
      console.log(`[Panel] playit-Agent geladen, SHA-256 ${sum}${want ? ' (von GitHub bestätigt)' : ''}`);
      fs.mkdirSync(dir(), { recursive: true });
      fs.writeFileSync(binFile() + '.tmp', buf, { mode: 0o755 });
      fs.renameSync(binFile() + '.tmp', binFile());
      return;
    } catch (e) {
      last = e;
      fs.rmSync(binFile() + '.tmp', { force: true });
    }
  }
  throw new Error(`playit-Agent konnte nicht heruntergeladen werden (${last.message}). Prüfe die Internetverbindung des Servers und versuche es noch einmal.`);
}

// ---------- Tunnels ----------
const tunnelName = (game, key) => `panel-${game}-${key}`;
const portOf = addr => Number(String(addr).match(/:(\d+)$/)?.[1]) || null;
const ensuring = {}; // per game: a double click must not create the tunnels twice

// Right after linking, playitd needs a while to register with playit.gg. Until then /tunnels/create
// answers AgentVersionTooOld (the website says "Agent is offline"). Wait for it, up to ~2 minutes.
let agentWaiting = 0; // calls waiting right now (two games may wait at once)
async function untilAgentOnline(fn) {
  const until = Date.now() + (cfg.agentWaitMs ?? 120000);
  let waits = false;
  try {
    for (;;) {
      try { return await fn(); } catch (e) {
        if (e.reason !== 'AgentVersionTooOld' || Date.now() >= until || !secret()) throw e;
        // waiting only helps while the agent runs or starts; a stopped one is started once, else its error counts
        const preview = process.platform === 'win32' && !cfg.command;
        if (!preview && !agent.status().running && !agentJob) {
          await startAgent().catch(() => {}); // agent errors are shown through agentError
          if (!agent.status().running) throw new Error(agentError || e.message);
        }
        if (!waits) { waits = true; agentWaiting++; changed(); }
        await sleep(cfg.agentPollMs ?? 5000);
      }
    }
  } finally {
    if (waits) { agentWaiting--; changed(); }
  }
}

// specs: [{ key, portType: 'udp'|'tcp'|'both', tunnelType: null|'minecraft-java', localPort: null|number }]
// Returns { key: { address, port } }. Reuses tunnels the panel created earlier (matched by name).
function ensureTunnels(game, specs) {
  ensuring[game] ||= createTunnels(game, specs).finally(() => { delete ensuring[game]; });
  return ensuring[game];
}

const nameOf = (game, s) => s.name || tunnelName(game, s.key);
// A tunnel without a local port makes the agent use the public port, where the game does not listen: the player is
// let in and dropped at once. Correct it in place, so the address stays.
const localPortOf = t => Number(t.agent_config.fields?.find(f => f.name === 'local_port')?.value) || null;
async function fixLocalPorts(game, specs, run) {
  const off = now => specs.filter(s => s.localPort).map(s => [s, now.tunnels.find(t => t.name === nameOf(game, s))])
    .filter(([s, t]) => t?.agent_config && localPortOf(t) !== s.localPort);
  const wrong = off(run);
  if (!wrong.length) return;
  for (const [s, t] of wrong) await api('/tunnels/update', { tunnel_id: t.id, local_ip: '127.0.0.1', local_port: s.localPort, agent_id: run.agent_id, enabled: true });
  const left = off(await api('/v1/agents/rundata'));
  if (left.length) throw new Error(`Der Tunnel bei playit.gg leitet nicht auf den Port des Servers. Trag auf playit.gg beim Tunnel „${left[0][1].name}“ als lokalen Port ${left[0][0].localPort} ein.`);
}
async function makeTunnel(run, name, s, wait) {
  let region = run.account_features?.regional_tunnels ? state().region : '';
  if (!Object.hasOwn(REGIONS, region)) region = '';
  const origin = { type: 'agent', data: { agent_id: run.agent_id, local_ip: '127.0.0.1', local_port: s.localPort ?? null } };
  const flat = () => api('/tunnels/create', {
    name,
    tunnel_type: s.tunnelType || null,
    port_type: s.portType,
    port_count: s.portCount || 1,
    origin,
    enabled: true,
    alloc: region ? { type: 'region', details: { region } } : null, // read at call time: a refused region is dropped for the second try
    firewall_id: null,
    proxy_protocol: null,
  });
  // Raw ports on a free plan are refused with TunnelTypeRequiresDescription: the v1 schema takes a software_description.
  // shortcut: the v1 body is taken from playit's public clients, not from their docs; if playit refuses it, its message is shown.
  const withDescription = () => api('/v1/tunnels/create', {
    name,
    protocol: { type: 'raw-ports', details: { port_type: s.portType, port_count: s.portCount || 1, software_description: `${s.label || 'Game'} server` } },
    origin,
    endpoint: { type: 'region', details: { region: region || 'global', port: null } },
    enabled: true,
  });
  const create = () => flat().catch(e => { if (e.reason === 'TunnelTypeRequiresDescription' && !s.tunnelType) return withDescription(); throw e; });
  // A refused region (not available for this account or at the moment): once without, then automatic.
  const tryRegion = async () => {
    try { return await create(); } catch (e) {
      if (!region || e.transient || e.reason === 'AgentVersionTooOld' || REVOKED.has(e.reason)) throw e;
      regionNote = `Der Standort ${REGIONS[region]} ist bei playit.gg nicht verfügbar. Der Tunnel wurde mit automatischem Standort angelegt.`;
      region = '';
      return create();
    }
  };
  return wait ? untilAgentOnline(tryRegion) : tryRegion();
}

async function createTunnels(game, specs) {
  if (!secret()) throw new Error('playit ist noch nicht verbunden');
  let run = await api('/v1/agents/rundata');
  if (run.permissions && run.permissions.is_self_managed === false) throw new Error(MESSAGES.AgentNotSelfManaged);
  for (const s of specs) {
    const name = nameOf(game, s);
    // s.extra = { key: offset }: more ports of the same tunnel (same IP, which Content Manager needs). Older versions made one tunnel per key.
    const legacy = Object.keys(s.extra || {}).map(k => tunnelName(game, k));
    if (legacy.some(n => [...run.tunnels, ...run.pending].some(t => t.name === n))) {
      for (const n of [name, ...legacy]) await deleteByName(n);
      run = await api('/v1/agents/rundata');
    }
    if ([...run.tunnels, ...run.pending].some(t => t.name === name)) continue;
    await makeTunnel(run, name, s, true);
  }
  // New tunnels get their address after a few seconds.
  const out = {};
  for (let i = 0; i < 15; i++) {
    run = await api('/v1/agents/rundata');
    for (const s of specs) {
      const t = run.tunnels.find(x => x.name === nameOf(game, s));
      if (t?.disabled_reason) throw new Error(`playit.gg hat den Tunnel abgeschaltet: ${t.disabled_reason}`);
      if (t?.display_address) {
        out[s.key] = { address: t.display_address, port: portOf(t.display_address) };
        for (const [k, off] of Object.entries(s.extra || {})) {
          const port = out[s.key].port + off;
          out[k] = { address: `${t.display_address.replace(/:\d+$/, '')}:${port}`, port };
        }
      }
    }
    if (specs.every(s => out[s.key])) break;
    const waiting = run.pending.find(p => p.name.startsWith(`panel-${game}-`));
    if (waiting && /limit/i.test(waiting.status_msg || '')) throw new Error(`playit.gg: ${waiting.status_msg}`);
    await sleep(pollMs());
  }
  if (!specs.every(s => out[s.key])) throw new Error('playit.gg hat noch keine Adresse vergeben. Versuch es gleich noch mal.');
  await fixLocalPorts(game, specs, run);
  if (game === 'custom') return out; // custom tunnels are kept in state.custom by customAdd
  const st = state();
  st.games[game] = { ...st.games[game], on: true, ports: out };
  saveState(st);
  problem = ''; // just made or checked by hand
  changed();
  return out;
}

// A look at the tunnels now and then (games-routes.js, every 10 minutes): a tunnel that was deleted or switched off,
// or a new port, would else only show when a friend cannot join. Reads only, apart from a new host name with the same port.
let problem = '', misses = {};
const missed = (key, gone) => (misses[key] = gone ? (misses[key] || 0) + 1 : 0) >= 2; // twice in a row
// games: [[id, specs]] of the games that use playit; ztLost: ZeroTier is picked, MX Bikes runs, no ZeroTier address
const ZT_LOST = 'ZeroTier ist auf dem Server nicht mehr verbunden: MX Bikes ist darüber gerade nicht erreichbar.';
async function checkTunnels(games, ztLost = false) {
  const found = [];
  if (missed('zerotier', ztLost)) found.push(ZT_LOST);
  if (secret() && games.length) {
    let run;
    try { run = await api('/v1/agents/rundata'); } catch { if (revoked) found.push(MESSAGES.InvalidAgentKey); if (!ztLost) problem = problem.replace(ZT_LOST, '').trim(); changed(); return report(found, !revoked); } // no internet: keep what is known, but ZeroTier is checked without it
    const st = state();
    let moved = false;
    for (const [game, specs, title = game] of games) {
      for (const s of specs) {
        const name = nameOf(game, s), t = run.tunnels.find(x => x.name === name);
        const gone = !!t?.disabled_reason || (!t && !run.pending.some(x => x.name === name));
        if (missed(name, gone)) found.push(t ? `playit.gg hat den Tunnel für ${title} abgeschaltet: ${t.disabled_reason}` : `Der Tunnel für ${title} fehlt bei playit.gg. Klick unter „Erreichbarkeit“ auf „Tunnel prüfen“.`);
        const old = st.games[game]?.ports?.[s.key];
        if (gone || !old || !t?.display_address || t.display_address === old.address) continue;
        const port = portOf(t.display_address);
        if (port !== old.port) { found.push(`${title} hat bei playit.gg einen neuen Port. Klick unter „Erreichbarkeit“ auf „Tunnel prüfen“ und starte den Server neu.`); continue; }
        st.games[game].ports[s.key] = { address: t.display_address, port };
        for (const [k, off] of Object.entries(s.extra || {})) st.games[game].ports[k] = { address: `${t.display_address.replace(/:\d+$/, '')}:${port + off}`, port: port + off };
        moved = true;
      }
    }
    if (moved) { saveState(st); changed(); }
  }
  report(found);
}
function report(found, keep) {
  const text = keep ? [problem, ...found.filter(f => !problem.includes(f))].filter(Boolean).join(' ') : found.join(' ');
  if (text !== problem) { problem = text; changed(); }
}

function setRegion(region) {
  region = String(region || '');
  if (region && !Object.hasOwn(REGIONS, region)) throw new Error('Diesen Standort gibt es nicht.');
  const st = state(); st.region = region; saveState(st);
  regionNote = '';
  changed();
}

function disableGame(game) {
  const st = state();
  if (st.games[game]) st.games[game].on = false;
  saveState(st);
  problem = '';
  changed();
}

const zerotier = require('./zerotier');
const gameInfo = game => state().games[game] || { on: false };

// The way in use per game, for the choice on the page: { id: 'playit' | 'router' | 'zerotier' }. store.reachVia holds what the user picked.
function ways(games) {
  const s = store.get();
  const out = {};
  for (const id of Object.keys(s.upnpMapped || {})) out[id] = 'router';
  if (s.upnp) out.mxbikes = 'router';
  for (const [id, g] of Object.entries(games)) if (g.on) out[id] = 'playit';
  return { ...out, ...s.reachVia };
}

function status() {
  const games = state().games;
  return {
    linked: !!secret(),
    revoked,
    claim: claimView(),
    regions: REGIONS, region: state().region || '', regional: accountRegional, regionNote,
    agent: agent.status(),
    agentStarting: !!agentJob,
    agentError,
    problem,
    agentLog: agentError ? agentLog() : [],
    agentWaiting: agentWaiting > 0,
    preview: process.platform === 'win32',
    games, via: ways(games), chosen: store.get().reachVia || {},
    zerotier: { ip: zerotier.ip(), port: store.get().routerPort ?? store.get().gamePort, network: store.get().zerotierNetwork || '' },
    tunnels: Object.values(games).filter(g => g.on).reduce((n, g) => n + Object.keys(g.ports || {}).length, 0),
  };
}

// ---------- Custom tunnels (Dynmap, voice chat, web server ...), defined by the user ----------
// state.custom: [{ name, proto: tcp|udp|both, port }]; the tunnel in the account is `panel-custom-<name>`.
// Always points at 127.0.0.1. Tunnels need no router port.
const PORT_TYPE = { tcp: 'tcp', udp: 'udp', both: 'both' };
let customLock = Promise.resolve(); // adds and removals one after the other
let customBusy = 0;
const serial = fn => { customBusy++; const r = customLock.then(fn); customLock = r.catch(() => {}).then(() => { customBusy--; }); return r; };
const customName = n => `panel-custom-${n}`;
const customs = () => state().custom || [];
const saveCustom = list => { const st = state(); st.custom = list; saveState(st); };

function checkCustom({ name, proto, port }) {
  if (!/^[A-Za-z0-9-]{1,24}$/.test(String(name))) throw new Error('Der Name darf nur aus Buchstaben, Ziffern und Bindestrich bestehen (1 bis 24 Zeichen).');
  if (!Object.hasOwn(PORT_TYPE, proto)) throw new Error('Protokoll: TCP, UDP oder TCP+UDP.');
  const n = Number(port), panel = Number(process.env.PORT) || store.get().panelPort;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Der Port muss zwischen 1 und 65535 liegen.');
  if (n === panel || n === 22) throw new Error(`Port ${n} ist für das Panel${n === 22 ? ' (SSH)' : ''} reserviert und kann nicht freigegeben werden.`);
  return { name: String(name), proto, port: n };
}

async function deleteByName(name) {
  const run = await api('/v1/agents/rundata');
  for (const t of [...run.tunnels, ...run.pending]) if (t.name === name && t.id) await api('/tunnels/delete', { tunnel_id: t.id });
}

function customAdd(input) {
  return serial(async () => {
    const def = checkCustom(input);
    if (!secret()) throw new Error('playit ist noch nicht verbunden');
    if (customs().some(c => c.name.toLowerCase() === def.name.toLowerCase())) throw new Error(`Einen Tunnel „${def.name}“ gibt es schon.`);
    saveCustom([...customs(), def]);
    try {
      const out = await createTunnels('custom', [{ key: def.name, name: customName(def.name), portType: PORT_TYPE[def.proto], tunnelType: null, localPort: def.port }]);
      const address = out[def.name].address;
      saveCustom(customs().map(c => c.name === def.name ? { ...c, address } : c));
      changed();
      return { ...def, address };
    } catch (e) {
      if (!e.message.startsWith('playit.gg hat noch keine Adresse')) { // else it exists and gets its address later
        saveCustom(customs().filter(c => c.name !== def.name));
        await deleteByName(customName(def.name)).catch(() => {}); // best effort cleanup of a tunnel that may not exist
      }
      if (e.reason && !MESSAGES[e.reason]) { // unknown reason from playit (tunnel limit, ...): log it, show plain text
        console.warn(`[Panel] playit: Tunnel „${def.name}“ abgelehnt: ${e.message}`);
        throw new Error('playit.gg hat den Tunnel abgelehnt, vermutlich wegen des Tunnel-Limits deines Kontos. Lösche nicht benötigte Tunnel oder sieh im playit-Konto nach. Details stehen im Panel-Log.');
      }
      throw e;
    }
  });
}

function customRemove(name) {
  return serial(async () => {
    const list = customs(), def = list.find(c => c.name === name);
    if (!def) throw new Error('Diesen Tunnel gibt es nicht.');
    if (secret() && !revoked) await deleteByName(customName(name));
    saveCustom(list.filter(c => c !== def));
    changed();
  });
}

// All tunnels of the account that the panel made: game tunnels (read-only) and custom ones.
// Custom ones that are missing from the account (deleted there, new account) are created again.
async function tunnelList() {
  if (!secret() || revoked) return { linked: !!secret(), tunnels: [], defs: customs() };
  let run = await api('/v1/agents/rundata');
  const errors = {};
  let made = false;
  const missing = () => customs().filter(d => ![...run.tunnels, ...run.pending].some(t => t.name === customName(d.name)));
  // Recreating takes its turn with add and remove (and a second list call skips it), then looks again: else double or deleted tunnels.
  if (!customBusy && missing().length) await serial(async () => {
    run = await api('/v1/agents/rundata');
    for (const d of missing()) {
      try { await makeTunnel(run, customName(d.name), { portType: PORT_TYPE[d.proto], localPort: d.port }, false); made = true; } catch (e) { errors[d.name] = e.message; }
    }
  });
  if (made) run = await api('/v1/agents/rundata');
  const defs = customs(); // read after the waiting: never write an old list back
  const out = [];
  const seen = new Map(run.tunnels.map(t => [t.name, t.display_address]));
  if (defs.some(d => seen.get(customName(d.name)) && seen.get(customName(d.name)) !== d.address)) {
    saveCustom(defs.map(d => ({ ...d, address: seen.get(customName(d.name)) || d.address })));
  }
  for (const t of [...run.tunnels, ...run.pending.map(p => ({ ...p, pending: true }))]) {
    const n = String(t.name);
    if (!n.startsWith('panel-')) continue;
    const base = { id: t.id, address: t.display_address || '', pending: !!t.pending, disabled: t.disabled_reason || '' };
    if (n.startsWith('panel-custom-')) {
      const d = defs.find(c => customName(c.name) === n);
      out.push({ ...base, kind: 'custom', name: d?.name || n.slice(13), proto: d?.proto, port: d?.port, known: !!d });
    } else out.push({ ...base, kind: 'game', game: n.split('-')[1], name: n });
  }
  for (const d of defs) if (errors[d.name]) out.push({ kind: 'custom', name: d.name, proto: d.proto, port: d.port, address: '', known: true, error: errors[d.name] });
  return { linked: true, tunnels: out, regions: REGIONS, region: state().region || '', regional: accountRegional, regionNote };
}

// ---------- Ping: TCP connect time from this server to playit ----------
const connectMs = (host, port, ms = 2000) => new Promise(resolve => {
  const t0 = process.hrtime.bigint();
  const sock = net.connect({ host, port });
  const done = v => { sock.destroy(); resolve(v); };
  sock.setTimeout(ms, () => done(null));
  sock.on('connect', () => done(Number(process.hrtime.bigint() - t0) / 1e6));
  sock.on('error', () => done(null));
});
// 8 connects, one every 150 ms: median = ping, stddev = jitter, timeouts = loss
async function sample(host, port, n = 8) {
  const all = await Promise.all(Array.from({ length: n }, (_, i) => sleep(i * 150).then(() => connectMs(host, port))));
  const v = all.filter(x => x !== null).sort((a, b) => a - b);
  if (!v.length) return { ms: null, jitter: null, loss: 100 };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return { ms: Math.round(v[(v.length - 1) >> 1]), jitter: Math.round(Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length)), loss: Math.round(100 * (n - v.length) / n) };
}
// worst of ping, jitter and loss
const level = ({ ms, jitter, loss }) => Math.max(ms < 60 ? 0 : ms < 120 ? 1 : 2, jitter < 15 ? 0 : jitter < 40 ? 1 : 2, loss === 0 ? 0 : loss < 10 ? 1 : 2);
const LEVELS = ['gut', 'ok', 'hoch'];
let pingCache = null, pingJob = null;
function pingPlayit(fresh) {
  if (!fresh && pingCache && Date.now() - pingCache.at < 15000) return Promise.resolve(pingCache.value);
  pingJob ||= measurePing().then(value => { pingCache = { at: Date.now(), value }; return value; }).finally(() => { pingJob = null; });
  return pingJob;
}
async function measurePing() {
  const u = new URL(cfg.api);
  const value = { api: null, relay: null, relayHost: '', relayNote: '', jitter: null, loss: 0, relayJitter: null, relayLoss: 0, level: '', hint: '' };
  // a relay host: TCP tunnels of the panel (custom tcp/both, Minecraft) with a hostname address
  const st = state(), addrs = [];
  for (const d of customs()) if (d.proto !== 'udp') addrs.push(d.address);
  for (const p of Object.values(st.games.minecraft?.ports || {})) addrs.push(p.address);
  const addr = addrs.find(a => a && !net.isIP(String(a).replace(/:\d+$/, '')) && portOf(a));
  const jobs = [sample(u.hostname, Number(u.port) || 443)];
  if (agent.status().running && addr) {
    value.relayHost = addr.replace(/:\d+$/, '');
    jobs.push(sample(value.relayHost, portOf(addr)));
  } else value.relayNote = agent.status().running ? 'nur für TCP-Tunnel messbar' : 'Agent läuft nicht';
  const [a, r] = await Promise.all(jobs);
  Object.assign(value, { api: a.ms, jitter: a.jitter, loss: a.loss, relay: r?.ms ?? null, relayJitter: r?.jitter ?? null, relayLoss: r?.loss ?? 0 });
  const worst = Math.max(level(a), r ? level(r) : 0);
  if (a.ms !== null || r) value.level = LEVELS[worst];
  if (worst === 2) value.hint = 'Die Verbindung zu playit.gg ist schlecht. Das hilft: den Server per LAN-Kabel statt WLAN anschließen, bei einem Standort in deiner Nähe anlegen (wenn dein Konto das erlaubt), und prüfen, ob der Upload des Anschlusses gerade ausgelastet ist.';
  return value;
}

const onLinked = fn => { afterLink = fn; };

module.exports = {
  cfg, api, startClaim, cancelClaim, resumeClaim, onLinked, reset, startAgent, download,
  ensureTunnels, checkTunnels, disableGame, gameInfo, status, agent, events, portOf,
  customAdd, customRemove, tunnelList, pingPlayit, setRegion,
};
