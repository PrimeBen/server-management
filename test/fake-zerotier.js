// Preloaded into a test panel: a ZeroTier adapter appears once the file zt-on exists in its data folder.
const os = require('os');
const fs = require('fs');
const path = require('path');
const real = os.networkInterfaces;
os.networkInterfaces = () => ({
  ...Object.fromEntries(Object.entries(real()).filter(([name]) => !/^(zt|zerotier)/i.test(name))), // a real one on this PC must not count
  ...(fs.existsSync(path.join(process.env.MXB_DATA || '.', 'zt-on')) ? { ztfake: [{ family: 'IPv4', internal: false, address: '10.147.17.5' }] } : {}),
});
// the router always refuses, and no test ever talks to a real one
const upnp = require('../server/upnp');
upnp.openPort = async () => { throw new Error('Router ohne UPnP'); };
upnp.closePort = async () => {};
// lets a test on Windows reach the router code (the preview would answer before it)
if (process.env.MXB_TEST_LINUX) Object.defineProperty(process, 'platform', { value: 'linux' });
