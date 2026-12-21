// playit.gg: custom tunnels (Dynmap, voice chat, ...) and the latency to playit. Game tunnels live in games-routes.js.
const playit = require('./playit');

module.exports = function playitRoutes(app, { wrap }) {
  app.get('/api/playit/tunnels', wrap(() => playit.tunnelList()));
  app.post('/api/playit/tunnels', wrap(req => playit.customAdd(req.body || {})));
  app.delete('/api/playit/tunnels/:name', wrap(req => playit.customRemove(req.params.name)));
  app.post('/api/playit/region', wrap(req => { playit.setRegion(req.body?.region); }));
  app.get('/api/playit/ping', wrap(req => playit.pingPlayit(req.query.fresh === '1')));
};
