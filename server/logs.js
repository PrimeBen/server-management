// "Logs herunterladen" (gear): the panel's own console output and the consoles of the games in one text file that can be sent
// to someone. Keeps the last lines of the panel's output in memory; passwords, keys and webhook URLs are blanked out.
const util = require('util');
const os = require('os');

const lines = [];
for (const k of ['log', 'warn', 'error']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => { lines.push(`${new Date().toISOString()} [${k}] ${util.format(...a)}`); if (lines.length > 500) lines.shift(); orig(...a); };
}

// shortcut: patterns for what this panel is known to print (admin password, secret_key, tokens, webhooks); an unknown secret would get through.
const redact = text => String(text)
  .replace(/(authorization\s*[:=]\s*).*/gi, '$1***')
  .replace(/(["']?passwor[dt]\w*["']?[^:=\n]*[:=]\s*)("[^"\n]*"|'[^'\n]*'|\S+)/gi, '$1***')
  .replace(/(["']?(?:secret|token|key|auth)\w*["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|\S+)/gi, '$1***')
  .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 ***')
  .replace(/(\s-{1,2}pass(?:word)?[ =])\S+/gi, '$1***')
  .replace(/https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, 'https://discord.com/api/webhooks/***');

function report({ version, games }) {
  const out = [`Server Management ${version}`, `Zeit: ${new Date().toISOString()}`, `System: ${process.platform} ${os.release()}, Node ${process.version}, Panel läuft seit ${Math.round(process.uptime() / 60)} min`, ''];
  for (const [id, g] of Object.entries(games)) {
    out.push(`===== ${g.name || id} (${JSON.stringify(g.proc.status())}) =====`, ...g.proc.log.slice(-400), '');
  }
  out.push('===== Panel =====', ...lines, '');
  return redact(out.join('\n'));
}

module.exports = { report, redact };
