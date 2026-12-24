// ZeroTier (a virtual LAN) as a way to reach MX Bikes. The panel only reads the address: installing and joining
// need root, which the panel does not have, so the page shows the command for that.
const os = require('os');
const store = require('./store');

// shortcut: the first ZeroTier adapter wins; match the network ID if a server is ever in two networks.
// '' while this machine has not joined a network or has not been authorised in it
const ip = (nets = os.networkInterfaces()) => Object.entries(nets).filter(([name]) => /^(zt|zerotier)/i.test(name))
  .flatMap(([, list]) => list).find(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))?.address || '';
const validNetwork = id => /^[0-9a-f]{16}$/.test(id); // it ends up in a command that is run as root

// where MX Bikes is reached; '' unless ZeroTier is picked and this machine is in the network
const picked = () => store.get().reachVia?.mxbikes === 'zerotier';
const address = () => picked() && ip() ? `${ip()}:${store.get().gamePort}` : '';

module.exports = { ip, validNetwork, picked, address };
