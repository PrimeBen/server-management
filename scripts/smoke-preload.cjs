// Used by smoke-ui.mjs (node -r): points the panel's third-party hosts at a local fake and blocks every other outgoing fetch.
const base = process.env.SMOKE_FAKE;
const real = globalThis.fetch;
globalThis.fetch = (u, o) => {
  const url = String(u?.url || u);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return real(u, o);
  return Promise.reject(new TypeError('blocked by smoke test: ' + url));
};
const mc = require('../server/games/minecraft');
Object.assign(mc.api, { fabric: `${base}/fabric`, mojang: `${base}/mojang/manifest.json`, modrinth: `${base}/modrinth` });
require('../server/playit').cfg.api = `${base}/playit`;
