// PWA files are prepared but switched off: they exist, the manifest is valid, nothing links or registers them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const pub = f => path.join(__dirname, '..', 'public', f);

test('pwa: manifest valid, icons and sw.js exist, never linked or registered', () => {
  const m = JSON.parse(fs.readFileSync(pub('manifest.webmanifest'), 'utf8'));
  for (const k of ['name', 'short_name', 'start_url', 'display', 'background_color', 'theme_color']) assert.ok(m[k], k);
  assert.equal(m.lang, 'de');
  assert.ok(m.icons.some(i => i.purpose === 'maskable'));
  for (const i of m.icons) assert.ok(fs.existsSync(pub(i.src.slice(1))), i.src);
  const sw = fs.readFileSync(pub('sw.js'), 'utf8');
  assert.match(sw, /\/api\//);
  const live = (f, re) => fs.readFileSync(pub(f), 'utf8').split('\n').filter(l => re.test(l) && !/^\s*(\/\/|<!--)/.test(l));
  const html = fs.readFileSync(pub('index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/manifest/.test(html));
  assert.deepEqual(live('app.js', /serviceWorker\.register/), []);
});
