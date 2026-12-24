// Clients for the dedicated server's UDP interfaces (protocol from PiBoSo's livetiming.c / remoteadmin.c examples):
// every packet is a list of strings, each terminated by "\n".
const dgram = require('dgram');
const EventEmitter = require('events');

// A line break inside a value would start another field of the packet (another command): replaced here for every sender.
const packet = (...lines) => Buffer.from(lines.map(l => String(l).replace(/[\r\n]+/g, ' ') + '\n').join(''));

// Base: CONNECT <password> until OK, KEEPALIVE every 15 s.
class UdpClient extends EventEmitter {
  constructor(port, password) {
    super();
    this.port = port;
    this.password = password;
    this.connected = false;
    this.sock = dgram.createSocket('udp4');
    // only this machine; not the exact port: under Wine the game may answer from another one
    this.sock.on('message', (buf, from) => {
      if (from.address === '127.0.0.1') { this.lastRx = Date.now(); this.onPacket(buf.toString('latin1').split('\n')); }
    });
    this.sock.on('error', () => {});
    this.timer = setInterval(() => this.tick(), 2000);
    this.lastKeepAlive = 0;
    this.lastRx = Date.now();
    this.tick();
  }
  // A send after close() (e.g. from a pending timer) would throw and crash the panel.
  send(...lines) {
    if (this.closed) return;
    try { this.sock.send(packet(...lines), this.port, '127.0.0.1'); } catch {} // socket may be closed already
  }
  tick() {
    // The server forgets silent clients (restart, timeout): without any answer for 45 s connect again, or every command times out.
    if (this.connected && Date.now() - this.lastRx > 45000) this.connected = false;
    if (!this.connected) return this.send('CONNECT', this.password);
    if (Date.now() - this.lastKeepAlive > 15000) { this.lastKeepAlive = Date.now(); this.send('KEEPALIVE'); }
  }
  onPacket(lines) {
    const head = lines[0];
    if (head === 'OK' && !this.connected) { this.connected = true; this.refusedWhy = null; this.lastKeepAlive = Date.now(); this.emit('connected'); this.onConnected?.(); }
    else if ((head === 'WRONGPASSWORD' || head === 'FULL') && this.refusedWhy !== head) { this.refusedWhy = head; this.emit('refused', head); } // CONNECT repeats every 2 s: report once
    return head;
  }
  close() {
    clearInterval(this.timer);
    if (this.connected) this.send('DISCONNECT');
    this.closed = true;
    this.connected = false;
    setTimeout(() => { try { this.sock.close(); } catch {} }, 100); // already closed
  }
}

// Live timing: keeps the current event, session and per-rider lap data.
class LiveTiming extends UdpClient {
  constructor(port, password) {
    super(port, password);
    this.reset();
  }
  reset() { this.gone = []; this.state = { event: null, session: null, weather: null, riders: Object.create(null) }; this.seen = new Set(); } // riders: keys come from the network, no __proto__
  onConnected() { this.send('START', '0', '0'); }
  onPacket(lines) {
    const head = super.onPacket(lines);
    if (head === 'MSG') {
      this.send('ACK', lines[1]);
      // The server resends a MSG when our ACK got lost; parsing it twice would count laps twice.
      if (this.seen.has(lines[1])) return;
      this.seen.add(lines[1]);
      if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value);
      this.parse(lines.slice(2));
    } else if (head === 'DATA') this.parse(lines.slice(1));
  }
  // A packet holds one or more messages: type, fields..., empty string.
  parse(lines) {
    let i = 0;
    while (i < lines.length) {
      const type = lines[i++];
      if (!type) continue;
      const f = [];
      while (i < lines.length && lines[i] !== '') f.push(lines[i++]);
      this.apply(type, f);
    }
    this.emit('update', this.state);
  }
  rider(num) { return (this.state.riders[num] ??= { num, name: `#${num}`, bike: '', laps: 0, last: 0, best: 0, lastLapAt: 0, status: '' }); }
  apply(type, f) {
    const s = this.state;
    // a cut-off or garbled packet: no rider number means no rider (not an "undefined" row), missing fields are empty
    if (/^(ENTRY|ENTRYREMOVE|DRIVERSTATUS|LAP|LASTLAP)$/.test(type) && !f[0]) return;
    f = Array.from({ length: Math.max(f.length, 4) }, (_, i) => f[i] ?? '');
    const ms = v => Math.max(0, Number(v) || 0); // NaN would reach the page as "NaN"
    switch (type) {
      case 'EVENT': s.event = { type: f[0], name: f[1], track: f[2] }; break;
      case 'SESSION': if (f[0] && f[0] !== this.lastSession) this.finish(); s.session = { name: f[0], state: f[1] }; break;
      case 'WEATHER': s.weather = { conditions: f[0], temp: f[1] }; break;
      case 'ENTRY': {
        const guid = f[5], was = s.riders[f[0]]; // num, name, bike, short name, category, GUID
        // the number now belongs to someone else: the laps stay with who rode them
        if (guid && was?.guid && guid !== was.guid) { if (was.laps > 0) this.gone.push({ ...was }); delete s.riders[f[0]]; }
        const r = Object.assign(this.rider(f[0]), { name: f[1] || `#${f[0]}`, bike: f[2] });
        if (guid && guid !== r.guid) {
          r.guid = guid;
          const i = this.gone.findIndex(x => x.guid === guid); // back again: one row in the results
          if (i >= 0) {
            const [g] = this.gone.splice(i, 1);
            Object.assign(r, { laps: r.laps + g.laps, best: r.best && g.best ? Math.min(r.best, g.best) : r.best || g.best, last: r.last || g.last, lastLapAt: Math.max(r.lastLapAt, g.lastLapAt) });
          }
          this.emit('join', r);
        }
        break;
      }
      case 'ENTRYREMOVE': { const r = s.riders[f[0]]; if (r?.laps > 0) this.gone.push({ ...r }); delete s.riders[f[0]]; break; } // who leaves before the end still counts
      case 'DRIVERSTATUS': this.rider(f[0]).status = f[1]; break;
      // LAP is the only lap counter; BESTLAP may be the session best, so each rider's best is computed here.
      case 'LAP': {
        const r = this.rider(f[0]);
        const t = ms(f[3]);
        r.laps++;
        r.lastLapAt = ms(f[2]);
        r.last = t;
        if (f[1] === '0' && t > 0 && (!r.best || t < r.best)) r.best = t;
        break;
      }
      case 'LASTLAP': this.rider(f[0]).last = ms(f[2]); break;
      case 'END': this.finish(); break;
    }
    if (type === 'SESSION' && f[0] && f[0] !== this.lastSession) {
      this.lastSession = f[0];
      this.clearLaps();
    }
  }
  // The session is over (END, or the next one starts): hand out what the riders did, then start from zero. Nothing ridden: nothing to report.
  // shortcut: the order is by laps and last lap time (race) or best lap (other sessions), not the game's own result; the game's file is under "Ergebnisse".
  finish() {
    const riders = [...(this.gone || []), ...Object.values(this.state.riders).filter(r => r.laps > 0).map(r => ({ ...r }))];
    this.gone = [];
    if (riders.length) this.emit('sessionEnd', { event: this.state.event, session: this.state.session, riders });
    this.clearLaps();
  }
  clearLaps() { for (const r of Object.values(this.state.riders)) Object.assign(r, { laps: 0, last: 0, best: 0, lastLapAt: 0, status: '' }); }
}

// Remote admin: sends chat text and "!" commands; resends every 2 s until ACKed.
class RemoteAdmin extends UdpClient {
  constructor(port, password) {
    super(port, password);
    this.queue = [];
    this.id = 1;
    this.inFlight = null;
  }
  onPacket(lines) {
    const head = super.onPacket(lines);
    if (head === 'ACK' && this.inFlight && Number(lines[1]) === this.inFlight.id) {
      this.inFlight.resolve();
      this.inFlight = null;
      this.id++;
      this.flush();
    }
  }
  tick() {
    super.tick();
    if (this.inFlight) this.send('CMD', String(this.inFlight.id), 'MSG', this.inFlight.text, '');
  }
  flush() {
    if (this.inFlight || !this.queue.length || !this.connected) return;
    const next = this.queue.shift();
    this.inFlight = { item: next, text: next.text, resolve: next.resolve, id: this.id };
    this.send('CMD', String(this.id), 'MSG', next.text, '');
  }
  onConnected() { this.flush(); }
  // Rejects after `timeout` ms without ACK, so a server that ignores commands can't block the queue.
  say(text, timeout = 6000) {
    return new Promise((resolve, reject) => {
      if (!this.connected) return reject(new Error('Keine Verbindung zum Server (Remote-Admin)'));
      const item = { text };
      const timer = setTimeout(() => {
        this.queue = this.queue.filter(q => q !== item);
        if (this.inFlight?.item === item) { this.inFlight = null; this.id++; this.flush(); }
        reject(new Error('Der Server hat den Befehl nicht bestätigt'));
      }, timeout);
      item.resolve = () => { clearTimeout(timer); resolve(); };
      this.queue.push(item);
      this.flush();
    });
  }
}

module.exports = { LiveTiming, RemoteAdmin };
