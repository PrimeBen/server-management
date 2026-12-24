// Asks the home router (UPnP) to forward the game port to this machine. Many routers allow it,
// some only after a setting is switched on (FRITZ!Box: per device), a VPS has no router at all.
const dgram = require('dgram');

const SSDP = { host: '239.255.255.250', port: 1900 };
const SERVICE = /urn:schemas-upnp-org:service:WAN(IP|PPP)Connection:\d/;

function discover(target = SSDP, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const done = (err, val) => { clearTimeout(timer); try { sock.close(); } catch {} err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => done(new Error('Kein Router mit UPnP gefunden')), timeout);
    sock.on('error', e => done(e));
    sock.on('message', msg => {
      const loc = msg.toString().match(/^location:\s*(\S+)/im);
      if (loc) done(null, loc[1]);
    });
    const q = ['M-SEARCH * HTTP/1.1', `HOST: ${SSDP.host}:${SSDP.port}`, 'MAN: "ssdp:discover"', 'MX: 2',
      'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1', '', ''].join('\r\n');
    sock.send(q, target.port, target.host);
  });
}

async function findService(location) {
  const xml = await (await fetch(location, { signal: AbortSignal.timeout(5000) })).text();
  for (const block of xml.match(/<service>[\s\S]*?<\/service>/g) || []) {
    const type = block.match(/<serviceType>([^<]+)<\/serviceType>/)?.[1];
    const control = block.match(/<controlURL>([^<]+)<\/controlURL>/)?.[1];
    if (type && control && SERVICE.test(type)) return { type, control: new URL(control, location).href };
  }
  throw new Error('Der Router bietet keine Portfreigabe per UPnP an');
}

async function soap(svc, action, args = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${svc.type}">${
    Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(svc.control, {
    method: 'POST', body, signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.type}#${action}"` },
  });
  const text = await res.text();
  if (!res.ok) {
    const code = text.match(/<errorCode>(\d+)<\/errorCode>/)?.[1];
    const desc = text.match(/<errorDescription>([^<]*)<\/errorDescription>/)?.[1];
    throw Object.assign(new Error(`Router lehnt ab (${[code, desc].filter(Boolean).join(' ') || res.status})`), { code });
  }
  return text;
}

// Our address as seen from the router: the source address the OS picks for packets to it.
function localAddressFor(host) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.connect(1900, host, err => {
      if (err) { s.close(); return reject(err); }
      const a = s.address().address; s.close(); resolve(a);
    });
  });
}

const PRIVATE = /^(0\.|169\.254\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

const NAME = 'MX Bikes Server'; // description of the panel's forwardings
const ofPort = (port, proto) => ({ NewRemoteHost: '', NewExternalPort: port, NewProtocol: proto });
// The forwarding for a port as the router reports it, null when there is none, undefined when the router does not say.
async function entry(svc, port, proto) {
  try {
    const xml = await soap(svc, 'GetSpecificPortMappingEntry', ofPort(port, proto));
    return { client: xml.match(/<NewInternalClient>([^<]+)</)?.[1] || '', name: xml.match(/<NewPortMappingDescription>([^<]*)</)?.[1] || '' };
  } catch (e) { return e.code === '714' ? null : undefined; }
}
// Forwards to this machine under another name: the user made it, the panel neither changes nor removes it.
const byHand = (e, client) => !!e && e.client === client && !!e.name && e.name !== NAME;

// Returns { client, external, cgnat } and, only if there are any, manual: the protocols already forwarded by hand.
async function openPort(port, target, protos = ['UDP', 'TCP']) {
  const svc = await findService(await discover(target));
  const client = await localAddressFor(new URL(svc.control).hostname);
  const added = [], manual = []; // added: there was nothing before, so it can be taken back
  try {
    for (const proto of protos) {
      const before = await entry(svc, port, proto);
      if (byHand(before, client)) { manual.push(proto); continue; }
      // some routers overwrite instead of refusing: another device's named forwarding is left alone
      if (before?.client && before.client !== client && before.name && before.name !== NAME) throw new Error(`Der Port ist schon an ein anderes Gerät (${before.client}) vergeben`);
      const args = lease => ({
        ...ofPort(port, proto), NewInternalPort: port,
        NewInternalClient: client, NewEnabled: 1, NewPortMappingDescription: NAME, NewLeaseDuration: lease,
      });
      // Permanent first; some routers only take timed leases (renewed daily and at every server start).
      try { await soap(svc, 'AddPortMapping', args(0)); }
      catch { await soap(svc, 'AddPortMapping', args(604800)); }
      if (before === null) added.push(proto); // unknown (undefined) is never taken back
    }
    const check = await soap(svc, 'GetSpecificPortMappingEntry', ofPort(port, protos[0]));
    const mapped = check.match(/<NewInternalClient>([^<]+)</)?.[1];
    if (mapped && mapped !== client) throw new Error(`Der Port ist schon an ein anderes Gerät (${mapped}) vergeben`);
  } catch (e) { // half made (UDP taken, TCP refused): take back what this call added
    for (const proto of added) await soap(svc, 'DeletePortMapping', ofPort(port, proto)).catch(() => {}); // best effort
    throw e;
  }
  let external = '';
  try { external = (await soap(svc, 'GetExternalIPAddress')).match(/<NewExternalIPAddress>([^<]*)</)?.[1] || ''; } catch {} // router may not answer: external address stays empty
  return { client, external, cgnat: PRIVATE.test(external), ...(manual.length ? { manual } : {}) };
}

// Removes a forwarding the panel made earlier (e.g. the game now goes over playit.gg). Only mappings
// that point at this machine and were not made by hand; a mapping that is already gone is fine.
async function closePort(port, target, protos = ['UDP', 'TCP']) {
  const svc = await findService(await discover(target));
  const client = await localAddressFor(new URL(svc.control).hostname);
  for (const proto of protos) {
    const e = await entry(svc, port, proto);
    if (!e || (e.client && e.client !== client) || byHand(e, client)) continue; // none, or not ours to remove
    await soap(svc, 'DeletePortMapping', ofPort(port, proto));
  }
}

// Read only (for the connection check): is the port forwarded to this machine, and the router's public address.
async function checkPort(port, target, proto = 'UDP') {
  const svc = await findService(await discover(target));
  const client = await localAddressFor(new URL(svc.control).hostname);
  let mapped = '';
  try { mapped = (await soap(svc, 'GetSpecificPortMappingEntry', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: proto })).match(/<NewInternalClient>([^<]+)</)?.[1] || ''; } catch {} // no mapping: stays empty
  let external = '';
  try { external = (await soap(svc, 'GetExternalIPAddress')).match(/<NewExternalIPAddress>([^<]*)</)?.[1] || ''; } catch {} // router may not answer: external address stays empty
  return { mapped: mapped === client, other: mapped && mapped !== client ? mapped : '', external, cgnat: PRIVATE.test(external) };
}

module.exports = { openPort, closePort, checkPort, PRIVATE };
