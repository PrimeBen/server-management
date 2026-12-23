// Updates the panel from GitHub: the panel folder is a git checkout of REPO (branch main).
// check() fetches and lists the new commits; run() pulls, installs dependencies if they changed and
// lets systemd (Restart=on-failure) start the new version by exiting with a non-zero code.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const REPO = 'https://github.com/PrimeBen/server-management.git';
const CONVERT = ['git init -b main', `git remote add origin ${REPO}`, 'git fetch origin', 'git reset --hard origin/main', 'git branch -u origin/main', 'sudo bash install.sh'];
const NO_GIT = 'git ist auf dem Server nicht installiert. Installiere es mit: sudo apt install git';
const OWNER = 'Der Panel-Ordner gehört einem anderen Benutzer als dem, unter dem das Panel läuft (z. B. weil git mit sudo lief). Führe im Panel-Ordner "sudo bash install.sh" aus, das stellt die Rechte richtig.';
const notCheckout = dir => `Dieses Panel wurde nicht per git installiert, deshalb kann es sich nicht selbst aktualisieren. Führe einmal im Panel-Ordner (${dir}) diese Befehle aus, die git-Befehle als normaler Benutzer ohne sudo. Einstellungen und Spiele in data/ bleiben erhalten:\n${CONVERT.join('\n')}`;

function exec(file, args, opts) {
  return new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, maxBuffer: 4 << 20, ...opts }, (err, stdout, stderr) => {
    if (err) { err.stderr = String(stderr || ''); return reject(err); }
    resolve(String(stdout).trim());
  }));
}
// First meaningful line of git's error output, for messages
// (git prints progress such as "From <url>" first; the reason starts with fatal:/error:/hint:)
const detail = e => { const l = (e.stderr || e.message || '').split('\n').map(s => s.trim()).filter(Boolean); return l.find(s => /^(fatal|error):/i.test(s)) || l[0] || ''; };

// https and ssh spellings of the same repository compare equal
const sameRepo = u => String(u).trim().replace(/^git@([^:]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://').replace(/\.git\/?$/, '').replace(/\/$/, '').toLowerCase();

function createUpdater({
  dir = path.join(__dirname, '..'),
  platform = process.platform,
  isSystemd = !!process.env.INVOCATION_ID, // systemd sets this for every service it starts
  gitBin = 'git',
  expectedRemote = process.env.MXB_UPDATE_REPO || REPO, // null: no check (tests)
  npm = args => exec(fs.existsSync(path.join(path.dirname(process.execPath), 'npm')) ? path.join(path.dirname(process.execPath), 'npm') : 'npm', args, { cwd: dir, timeout: 5 * 60e3 }),
} = {}) {
  let busy = false;
  // LC_ALL=C: the messages are matched below, a German system would translate them
  const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  // Missing git and a folder owned by another user (git run with sudo) have one answer, whatever the command.
  const known = msg => Object.assign(new Error(msg), { known: true });
  const git = (args, timeout = 15e3) => exec(gitBin, args, { cwd: dir, timeout, env }).catch(e => {
    if (e.code === 'ENOENT') throw known(NO_GIT);
    if (/dubious ownership|Permission denied|insufficient permission/i.test(e.stderr)) throw known(OWNER);
    throw e;
  });

  // The folder itself must be the top of a checkout, not a ZIP install unpacked inside some other repository.
  async function ensureCheckout() {
    let top;
    try { top = await git(['rev-parse', '--show-toplevel']); }
    catch (e) {
      if (e.known) throw e;
      if (/not a git repository/i.test(e.stderr)) throw new Error(notCheckout(dir));
      throw new Error(`git meldet: ${detail(e)}`);
    }
    const same = (a, b) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (!same(fs.realpathSync(top), fs.realpathSync(dir))) throw new Error(notCheckout(dir));
    let remote;
    try { remote = await git(['remote', 'get-url', 'origin']); } catch (e) { throw e.known ? e : new Error(notCheckout(dir)); }
    // fetch and pull would bring whatever this remote offers into the folder the panel runs from
    if (expectedRemote && sameRepo(remote) !== sameRepo(expectedRemote)) {
      throw new Error(`Die Update-Quelle (origin) ist ${remote.slice(0, 120)}, erwartet wird ${expectedRemote}. Das Panel aktualisiert sich nur von dort. Ändere es mit: git remote set-url origin ${expectedRemote}`);
    }
  }
  async function fetchOrigin() {
    try { await git(['fetch', 'origin'], 30e3); }
    catch (e) {
      if (e.known) throw e;
      if (e.killed || /Could not resolve host|unable to access|Failed to connect|timed out/i.test(e.stderr)) {
        throw new Error(`GitHub ist nicht erreichbar. Prüfe die Internetverbindung des Servers und versuch es nochmal. (${e.killed ? 'keine Antwort nach 30 Sekunden' : detail(e)})`);
      }
      throw new Error(`git fetch hat nicht geklappt: ${detail(e)}`);
    }
    try { await git(['rev-parse', '--verify', 'origin/main']); } catch { throw new Error(notCheckout(dir)); }
  }
  async function dirtyFiles() {
    const out = await git(['diff', '--name-only', 'HEAD']); // tracked files changed, staged or not
    return out ? out.split('\n') : [];
  }
  const locked = fn => async () => {
    if (busy) throw new Error('Ein Update läuft gerade. Warte kurz.');
    busy = true;
    try { return await fn(); } finally { busy = false; }
  };

  const check = locked(async () => {
    await ensureCheckout();
    await fetchOrigin();
    const [commit, date] = (await git(['log', '-1', '--format=%h%x09%cI', 'HEAD'])).split('\t');
    const behind = Number(await git(['rev-list', '--count', 'HEAD..origin/main']));
    const subjects = behind ? (await git(['log', '--format=%s', '-n', '20', 'HEAD..origin/main'])).split('\n') : [];
    return { commit, date, behind, subjects, dirty: await dirtyFiles(), canRun: platform !== 'win32', systemd: isSystemd };
  });

  const run = locked(async () => {
    if (platform === 'win32') throw new Error('Unter Windows aktualisiert sich das Panel nicht selbst. Das geht nur auf dem Linux-Server.');
    await ensureCheckout();
    const dirty = await dirtyFiles();
    if (dirty.length) throw new Error(`Im Panel-Ordner gibt es lokale Änderungen an: ${dirty.join(', ')}. Sichere sie oder verwirf sie mit "git checkout -- <datei>" und versuch es dann nochmal.`);
    await fetchOrigin();
    const old = await git(['rev-parse', 'HEAD']);
    if (Number(await git(['rev-list', '--count', 'HEAD..origin/main'])) === 0) return { updated: false, message: 'Das Panel ist schon auf dem neuesten Stand.' };
    // merge instead of pull: also works on a detached HEAD (fetchOrigin has just updated origin/main)
    try { await git(['merge', '--ff-only', 'origin/main'], 60e3); }
    catch (e) { throw new Error(`git pull hat nicht geklappt: ${detail(e).replace(/\.+$/, "")}. Im Panel-Ordner gibt es vermutlich eigene Commits. Prüfe mit "git status".`); }
    const changed = await git(['diff', '--name-only', old, 'HEAD', '--', 'package.json', 'package-lock.json']);
    if (changed) {
      // --no-save: npm must not rewrite package-lock.json, otherwise the next update sees a local change
      try { await npm(['install', '--omit=dev', '--no-save', '--no-fund', '--no-audit', '--ignore-scripts']); }
      catch (e) {
        // new code with old node_modules would crash at the next start, and a retry would see "nothing changed": back to the old state (the tree was clean)
        const back = await git(['reset', '--hard', old]).then(() => true, () => false);
        throw new Error(`npm install hat nicht geklappt: ${detail(e)}. ${back ? 'Das Update wurde zurückgenommen, das Panel läuft wie vorher. Versuch es später noch einmal.' : `Der neue Stand ist geladen, aber nicht vollständig installiert: führe im Panel-Ordner "npm install --omit=dev" aus und starte das Panel neu.`}`);
      }
    }
    const commit = await git(['log', '-1', '--format=%h', 'HEAD']);
    if (!isSystemd) return { updated: true, restarting: false, commit, message: `Aktualisiert auf ${commit}. Das Panel läuft nicht als Dienst, starte es jetzt selbst neu, damit der neue Stand gilt.` };
    return { updated: true, restarting: true, commit, message: `Aktualisiert auf ${commit}. Spielserver werden gestoppt, das Panel startet neu.` };
  });

  return { check, run, get busy() { return busy; } };
}

// Routes; register after the auth middleware. The restart happens after the answer has gone out.
function routes(app, wrap, updater, shutdown) {
  app.get('/api/update/check', wrap(() => updater.check()));
  app.post('/api/update/run', wrap(async (req, res) => {
    const r = await updater.run();
    if (r.restarting) {
      const restart = () => setTimeout(() => shutdown(1), 200);
      if (res.destroyed) restart(); // the browser left during the update: 'close' is over, but the new code must run
      else res.on('close', restart);
    }
    return r;
  }));
}

module.exports = { createUpdater, routes, CONVERT, sameRepo };
