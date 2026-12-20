// playit.gg: makes game servers reachable without port forwarding. The panel runs its own playit agent
// (no root, own secret in data/), links it to the user's playit account once (claim link), then creates
// one tunnel per game port through playit's API and reads back the public addresses.
// The API is not officially documented; names follow the agent's source (github.com/playit-cloud/playit-agent).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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
  if (json?.status === 'success') return json.data;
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
  await startAgent().catch(() => {});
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
  fs.rmSync(secretFile(), { force: true });
  saveState({ games: {} });
  revoked = false;
  agentError = '';
  crashes = [];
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
  } catch {}
  return [...file.slice(-n), ...agent.log.filter(l => !l.startsWith('[Panel]')).slice(-n)].slice(-n);
}
// "[Panel] playit beendet (Code 1)." or "[Panel] Fehler beim Start: …", pushed by proc.js
const lastExit = () => [...agent.log].reverse().find(l => /^\[Panel\] (playit beendet|Fehler beim Start)/.test(l))?.slice(8) || 'playit beendet';
const exitMessage = () => `Der playit-Agent ist ausgegangen (${lastExit().replace(/\.$/, '')}). Die letzten Zeilen aus seinem Log stehen unten.`;

// Single flight: claim end, route start and a manual retry may all ask at once.
function startAgent() {
  agentJob ||= runAgent()
    .then(() => { agentError = ''; }, e => { agentError = e.message; throw e; })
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

// A crash after a good start: restart after a pause, at most 3 times in 10 minutes.
let crashes = [];
agent.events.on('status', s => {
  if (s.running || agentJob || agent.wasStopped() || !secret() || revoked) return; // startup failures: runAgent reports them
  crashes = crashes.filter(t => Date.now() - t < 10 * 60e3);
  if (crashes.length >= 3) {
    agentError = `${exitMessage()} Er ist 3-mal in 10 Minuten abgestürzt, das Panel startet ihn nicht mehr von selbst. Prüf das Log und klick dann auf „playit-Agent starten“.`;
    return changed();
  }
  crashes.push(Date.now());
  agentError = `${exitMessage()} Neuer Start in ${Math.round((cfg.restartMs ?? 10000) / 1000)} Sekunden …`;
  changed();
  setTimeout(() => {
    if (agent.status().running || agent.wasStopped() || !secret()) return;
    startAgent().catch(() => {});
  }, cfg.restartMs ?? 10000).unref?.();
});

// GitHub publishes a SHA-256 for every release file. Only for the real download address (tests use their own server).
const RELEASES = 'https://github.com/playit-cloud/playit-agent/';
async function expectedDigest() {
  if (!cfg.binUrl?.startsWith(RELEASES)) return '';
  try {
    const res = await fetch('https://api.github.com/repos/playit-cloud/playit-agent/releases/latest', { headers: { 'User-Agent': 'mxb-panel/2.0', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
    const asset = (await res.json()).assets?.find(a => a.name === `playit-linux-${ARCH[process.arch]}`);
    return /^sha256:([0-9a-f]{64})$/.exec(asset?.digest || '')?.[1] || '';
  } catch { return ''; }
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
      if (want && want !== sum) throw new Error('Prüfsumme stimmt nicht mit der von GitHub überein');
      console.log(`[Panel] playit-Agent geladen, SHA-256 ${sum}${want ? ' (von GitHub bestätigt)' : ' (GitHub nennt keine Prüfsumme)'}`);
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
          await startAgent().catch(() => {});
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

async function createTunnels(game, specs) {
  if (!secret()) throw new Error('playit ist noch nicht verbunden');
  let run = await api('/v1/agents/rundata');
  if (run.permissions && run.permissions.is_self_managed === false) throw new Error(MESSAGES.AgentNotSelfManaged);
  for (const s of specs) {
    const name = tunnelName(game, s.key);
    if ([...run.tunnels, ...run.pending].some(t => t.name === name)) continue;
    await untilAgentOnline(() => api('/tunnels/create', {
      name,
      tunnel_type: s.tunnelType || null,
      port_type: s.portType,
      port_count: 1,
      origin: { type: 'agent', data: { agent_id: run.agent_id, local_ip: '127.0.0.1', local_port: s.localPort ?? null } },
      enabled: true,
      alloc: null,
      firewall_id: null,
      proxy_protocol: null,
    }));
  }
  // New tunnels get their address after a few seconds.
  const out = {};
  for (let i = 0; i < 15; i++) {
    run = await api('/v1/agents/rundata');
    for (const s of specs) {
      const t = run.tunnels.find(x => x.name === tunnelName(game, s.key));
      if (t?.disabled_reason) throw new Error(`playit.gg hat den Tunnel abgeschaltet: ${t.disabled_reason}`);
      if (t?.display_address) out[s.key] = { address: t.display_address, port: portOf(t.display_address) };
    }
    if (specs.every(s => out[s.key])) break;
    const waiting = run.pending.find(p => p.name.startsWith(`panel-${game}-`));
    if (waiting && /limit/i.test(waiting.status_msg || '')) throw new Error(`playit.gg: ${waiting.status_msg}`);
    await sleep(pollMs());
  }
  if (!specs.every(s => out[s.key])) throw new Error('playit.gg hat noch keine Adresse vergeben. Versuch es gleich noch mal.');
  const st = state();
  st.games[game] = { ...st.games[game], on: true, ports: out };
  saveState(st);
  changed();
  return out;
}

function disableGame(game) {
  const st = state();
  if (st.games[game]) st.games[game].on = false;
  saveState(st);
  changed();
}

const gameInfo = game => state().games[game] || { on: false };

function status() {
  const games = state().games;
  return {
    linked: !!secret(),
    revoked,
    claim: claimView(),
    agent: agent.status(),
    agentStarting: !!agentJob,
    agentError,
    agentLog: agentError ? agentLog() : [],
    agentWaiting: agentWaiting > 0,
    preview: process.platform === 'win32',
    games,
    tunnels: Object.values(games).filter(g => g.on).reduce((n, g) => n + Object.keys(g.ports || {}).length, 0),
  };
}

const onLinked = fn => { afterLink = fn; };

module.exports = {
  cfg, api, startClaim, cancelClaim, resumeClaim, onLinked, reset, startAgent, download,
  ensureTunnels, disableGame, gameInfo, status, agent, events, portOf,
};
