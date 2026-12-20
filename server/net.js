// Outgoing HTTP for mods and the game: a connection that stops sending is cut after a while, so a hanging
// host can't hold a download (and the install lock behind it) forever. Also turns raw errors into German.
const { Readable, PassThrough } = require('stream');

const UA = 'Mozilla/5.0 (compatible; mxb-server-panel)';
const IDLE_MS = 90e3;

const hangError = () => Object.assign(new Error('Download hängt: seit über einer Minute kommen keine Daten. Bitte noch mal versuchen.'), { code: 'IDLE' });

// fetch with an idle timer: it runs until the headers arrive and restarts with every body chunk.
// Returns { res, stream(), text(), json(), stop() }; stream() gives a Node stream of the body.
async function idleFetch(url, { idleMs = IDLE_MS, error = hangError } = {}) {
  const ac = new AbortController();
  let timer;
  const stop = () => clearTimeout(timer);
  const arm = () => { stop(); timer = setTimeout(() => ac.abort(error()), idleMs); };
  arm();
  let res;
  try { res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ac.signal }); }
  catch (e) { stop(); throw ac.signal.aborted ? ac.signal.reason : e; }
  arm();
  const settle = p => p.then(v => { stop(); return v; }, e => { stop(); throw ac.signal.aborted ? ac.signal.reason : e; });
  return {
    res,
    stop,
    text: () => settle(res.text()),
    json: () => settle(res.json()),
    stream() {
      const body = Readable.fromWeb(res.body);
      body.on('data', arm);
      body.on('close', stop);
      // undici ends the stream with its own AbortError; hand on ours with the German text
      const out = new PassThrough();
      body.on('error', e => out.destroy(ac.signal.aborted ? ac.signal.reason : e));
      return body.pipe(out);
    },
  };
}

// Raw English errors from fetch, undici and bsdtar in plain German. Known German messages pass unchanged.
function germanError(e) {
  const msg = String(e?.message || e);
  const cause = String(e?.cause?.code || e?.cause?.message || '');
  if (e?.code === 'IDLE') return e;
  if (msg === 'fetch failed') {
    return new Error(/ENOTFOUND|EAI_AGAIN/.test(cause)
      ? 'Download-Server nicht gefunden. Prüf die Internetverbindung des Servers.'
      : 'Download-Server nicht erreichbar. Prüf die Internetverbindung oder versuch es später noch mal.');
  }
  if (msg === 'terminated' || /ECONNRESET|socket hang up|other side closed|aborted/i.test(msg)) return new Error('Die Verbindung ist beim Download abgebrochen. Bitte noch mal versuchen.');
  if (/ENOSPC|No space left/i.test(msg)) return new Error('Kein Speicherplatz mehr frei. Lösch alte Dateien und versuch es noch mal.');
  return e;
}

module.exports = { UA, IDLE_MS, idleFetch, germanError, hangError };
