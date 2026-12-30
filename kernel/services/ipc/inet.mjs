// Loopback-only IPv4 / IPv6 sockets (TCP streams and UDP datagrams) inside the kernel. There is no host socket and no network: an address is
// reachable only when it is 127.0.0.0/8, ::1 or the IPv4-mapped form of 127.0.0.0/8; everything else is refused as Linux answers in a
// namespace that has only `lo` (bind: EADDRNOTAVAIL, connect and sendto: ENETUNREACH).
// InetSocket extends LocalSocket and re-uses its byte ring, message slots and WatchSource. InetStack is the kernel-global port table: the
// loopback runs between processes, so one stack serves every process of the kernel.
// Addresses are 16-byte IPv6 forms everywhere inside (an IPv4 address is stored IPv4-mapped); sockaddr bytes appear only at the syscall edge.
import {LocalSocket} from './socket.mjs';

export const AF_INET = 2, AF_INET6 = 10, TCP = 6, UDP = 17, PENDING = 1;
const EMPTY = Object.freeze([]);
const EPHEMERAL_FIRST = 32768, EPHEMERAL_LAST = 60999, SOMAXCONN = 4096, RST = 104;
const CORK_MS = 200, TCP_CORK = 6 * 256 + 3, TCP_MAXSEG = 6 * 256 + 2, DATAGRAM_OVERHEAD = 768, UDP_MAX4 = 65507, UDP_MAX6 = 65527, TIME_WAIT_MS = 60000, IPPROTO_TCP_LINGER2 = 6 * 256 + 8;
const IP_TOS = 1, IP_TTL = 2, IPV6_TCLASS = 41 * 256 + 67, IPV6_HOPS = 41 * 256 + 16;   // option keys (level * 256 + name) of services/ipc/inet-options.mjs

// ---- addresses -------------------------------------------------------------------------------------------------------------------------
export const mapped = (a, b, c, d) => { const ip = new Uint8Array(16); ip[10] = ip[11] = 255; ip[12] = a; ip[13] = b; ip[14] = c; ip[15] = d; return ip; };
// (shared, never written: typed arrays cannot be frozen)
export const LOOPBACK4 = mapped(127, 0, 0, 1), LOOPBACK6 = (() => { const ip = new Uint8Array(16); ip[15] = 1; return ip; })();
export const ZERO = new Uint8Array(16);
export const isMapped = ip => { for (let n = 0; n < 10; n++) if (ip[n]) return false; return ip[10] === 255 && ip[11] === 255; };
export const isAny6 = ip => { for (let n = 0; n < 16; n++) if (ip[n]) return false; return true; };
export const isAny4 = ip => isMapped(ip) && !(ip[12] | ip[13] | ip[14] | ip[15]);
export const isWildcard = ip => isAny6(ip) || isAny4(ip);
export const isLoopbackIp = ip => { if (isMapped(ip)) return ip[12] === 127; for (let n = 0; n < 15; n++) if (ip[n]) return false; return ip[15] === 1; };
export const sameIp = (a, b) => { for (let n = 0; n < 16; n++) if (a[n] !== b[n]) return false; return true; };
const v4Of = ip => ((ip[12] << 24) | (ip[13] << 16) | (ip[14] << 8) | ip[15]) >>> 0;
// The IPv4 address Linux keeps in sk_rcv_saddr: the mapped address, 0 for any, 127.0.0.6 for a genuine IPv6 address (LOOPBACK4_IPV6).
const rcv4Of = (family, ip) => family === AF_INET || isMapped(ip) ? v4Of(ip) : isAny6(ip) ? 0 : 0x7f000006;

export function encodeName(family, ip, port) {
  if (family === AF_INET) {
    const bytes = new Uint8Array(16); bytes[0] = AF_INET; bytes[2] = port >> 8; bytes[3] = port & 255;
    if (ip && isMapped(ip)) bytes.set(ip.subarray(12, 16), 4);
    return bytes;
  }
  const bytes = new Uint8Array(28); bytes[0] = AF_INET6; bytes[2] = port >> 8; bytes[3] = port & 255;
  if (ip) bytes.set(ip, 8);
  return bytes;
}
// sockaddr bytes -> {ip, port, unspec} for a socket of `family`, or a negative errno (the checks and their order are those of inet_bind / inet6_bind).
export function decodeName(family, bytes, length) {
  const wire = bytes[0] | (bytes[1] << 8);
  if (family === AF_INET) {
    if (length < 16) return -22;
    const ip = mapped(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (wire !== AF_INET) return wire === 0 ? {ip, port: bytes[2] << 8 | bytes[3], unspec: true} : -97;
    return {ip, port: bytes[2] << 8 | bytes[3], unspec: false};
  }
  if (length < 24) return -22;
  if (wire !== AF_INET6) return wire === 0 ? {ip: new Uint8Array(16), port: bytes[2] << 8 | bytes[3], unspec: true} : -97;
  return {ip: bytes.slice(8, 24), port: bytes[2] << 8 | bytes[3], unspec: false};
}

// Do two bound addresses overlap, wildcards included (Linux inet_rcv_saddr_equal with match_wildcard)?
export function overlap(a, b) {
  const a4 = rcv4Of(a.family, a.ip), b4 = rcv4Of(b.family, b.ip);
  if (a.family === AF_INET) return !(b.family === AF_INET6 && b.v6only) && (a4 === b4 || a4 === 0 || b4 === 0);
  const aMapped = isMapped(a.ip), bMapped = b.family === AF_INET || isMapped(b.ip);
  if (aMapped && bMapped) return !(b.family === AF_INET6 && b.v6only) && (a4 === b4 || a4 === 0 || b4 === 0);
  const aAny = isAny6(a.ip), bAny = b.family === AF_INET6 && isAny6(b.ip);
  if (bAny && !(b.v6only && aMapped)) return true;
  if (aAny && !(a.v6only && bMapped)) return true;
  return b.family === AF_INET6 && sameIp(a.ip, b.ip);
}
// Does a socket bound as `l` receive a packet addressed to the concrete address `dst`?
export function receives(l, dst) {
  if (isAny6(l.ip)) return isMapped(dst) ? l.family === AF_INET6 && !l.v6only : true;
  if (isAny4(l.ip)) return isMapped(dst);
  return sameIp(l.ip, dst);
}

// ---- the socket ------------------------------------------------------------------------------------------------------------------------
export class InetSocket extends LocalSocket {
  constructor(stack, type, pid, family, proto) {
    super(type, pid);
    this.inet = true; this.stack = stack; this.family = family; this.proto = proto;
    this.bound = false; this.ip = ZERO; this.port = 0; this.srcIp = null;
    this.v6only = false; this.reuseaddr = false; this.reuseport = false;
    this.tcp = 'closed';                      // TCP: closed | listen | connecting | connected
    this.connected = false;                   // UDP: has a default destination
    this.rip = null; this.rport = 0;          // the remote address of a connected socket
    this.rdShut = false;                      // shutdown(SHUT_RD) or end of file received; writeClosed is the write side (inherited name)
    this.error = 0;                           // pending asynchronous error (positive errno), reported once
    this.backlogMax = 0; this.pending = EMPTY; this.accepting = false;
    this.connectWait = false; this.nbConnect = false;   // a blocking connect is waiting / a non-blocking connect was started
    this.opts = new Map();                    // option values that need only storage, keyed level * 256 + name
    this.sndBuf = 0; this.rcvBuf = 0;
    this.linger = null;
    this.portLocked = false; this.addrLocked = false;   // bound by an explicit port / address: a disconnect keeps them (SOCK_BINDPORT_LOCK, SOCK_BINDADDR_LOCK)
    this.stamp = null;                        // the time of the datagram read last (SIOCGSTAMP)
    this.filter = false;                      // a socket filter was attached (stored, never run)
    this.corked = null; this.corkTimer = null;   // TCP_CORK
  }
  get rcv4() { return rcv4Of(this.family, this.ip); }

  // -- names
  localName() {
    const ip = this.bound ? (isWildcard(this.ip) && this.srcIp ? this.srcIp : this.ip) : ZERO;
    return encodeName(this.family, ip, this.port);
  }
  remoteName() { return encodeName(this.family, this.rip, this.rport); }
  hasPeerName() { return this.proto === TCP ? this.tcp === 'connected' : this.connected && this.rport !== 0; }

  // -- readiness (tcp_poll, datagram_poll): POLLIN 1, POLLOUT 4, POLLERR 8, POLLHUP 16, POLLRDNORM 64, POLLWRNORM 256, POLLRDHUP 8192
  pollMask() {
    if (this.proto === TCP && this.tcp === 'listen') return this.backlog.length ? 1 | 64 : 0;
    const rcvShut = this.rdShut || this.proto === TCP && this.peerFin(), sndShut = this.writeClosed;
    let mask = 0;
    if (this.error) mask |= 8;
    if (this.proto === TCP ? this.tcp === 'closed' || rcvShut && sndShut : this.rdShut && sndShut) mask |= 16;
    if (rcvShut) mask |= 1 | 64 | 8192;
    if (this.tcp === 'connecting') return mask;
    if (this.messageCount) mask |= 1 | 64;
    if (sndShut || this.proto === UDP || !this.peer || this.peer.closed || this.peer.queuedBytes < Math.min(262144, this.sndBuf || 262144) && this.peer.messageFree) mask |= 4 | 256;
    return mask;
  }
  peerFin() { const p = this.peer; return !!p && (p.closed || p.writeClosed); }

  // -- reading: what an empty queue means
  emptyRead() {
    if (this.error) { const e = this.error; this.error = 0; return -e; }
    if (this.proto === UDP) return this.rdShut ? 0 : null;
    if (this.tcp === 'listen') return -107;
    if (this.tcp === 'connecting') return null;
    if (this.rdShut) return 0;
    if (this.tcp === 'closed') return -107;
    return this.peerFin() ? 0 : null;
  }
  receive(into, peek = false, passRights = false) {
    this.result.shutdownEof = false;
    if (!this.messageCount) {
      const status = this.emptyRead();
      if (status !== null) { const r = this.result; r.count = status; r.packetBytes = 0; r.rights = EMPTY; r.flags = 0; r.address = null; r.shutdownEof = status === 0 && this.proto === UDP; return r; }
      if (this.proto === UDP || !this.peer) { const r = this.result; r.shutdownEof = false; r.count = -11; r.packetBytes = 0; r.rights = EMPTY; r.flags = 0; r.address = null; return r; }
    }
    const result = super.receive(into, peek, passRights);
    if (result.count >= 0 && !peek && result.address?.meta) this.stamp = result.address.meta.stamp;
    return result;
  }

  // -- writing
  send(bytes, rights = EMPTY) {
    if (this.proto === UDP) return this.stack.sendDatagram(this, bytes, null);
    if (this.error) { const e = this.error; this.error = 0; return -e; }
    if (this.tcp === 'connecting') return -11;
    if (this.tcp !== 'connected' || this.writeClosed) return -32;
    if (this.opts.get(TCP_CORK) === 1 && this.peer && !this.peer.closed) return this.corkedSend(bytes);
    if (this.sndBuf && this.peer) {   // SO_SNDBUF caps what may wait in the connection (the peer's queue holds it)
      const room = this.sndBuf - this.peer.queuedBytes;
      if (bytes.length && room <= 0) return -11;
      if (bytes.length > room) bytes = bytes.subarray(0, room);
    }
    return super.send(bytes, rights);
  }
  // TCP_CORK: bytes wait here until a full segment has gathered, the cork is removed, the connection is shut, or 200 ms have passed
  corkedSend(bytes) {
    if (this.corked) { const joined = new Uint8Array(this.corked.length + bytes.length); joined.set(this.corked); joined.set(bytes, this.corked.length); this.corked = joined; }
    else this.corked = bytes.slice();
    const segment = this.opts.get(TCP_MAXSEG) || 65483;
    if (this.corked.length >= segment) { this.flushCork(); return bytes.length; }
    if (!this.corkTimer) this.corkTimer = this.stack.schedule(CORK_MS, () => { this.corkTimer = null; this.flushCork(); });
    return bytes.length;
  }
  flushCork() {
    const data = this.corked; this.corked = null;
    if (this.corkTimer) { this.stack.unschedule(this.corkTimer); this.corkTimer = null; }
    if (data && this.tcp === 'connected' && !this.closed) super.send(data, EMPTY);
  }
  write(from) { return this.send(from); }

  // -- shutdown (inet_shutdown)
  shutdown(how) {
    if (how < 0 || how > 2) return -22;
    let status = 0;
    if (this.proto === TCP) {
      if (this.tcp === 'listen') { if (how !== 1) this.stack.stopListening(this); }
      else if (this.tcp === 'closed') status = -107;
      else if (this.tcp === 'connecting' && how !== 1) { this.stack.cancelConnect(this); status = 0; }
    } else if (!this.connected) status = -107;
    if (how === 0 || how === 2) this.rdShut = true;
    if ((how === 1 || how === 2) && this.corked) this.flushCork();
    if (how === 1 || how === 2) { this.writeClosed = true; if (this.proto === TCP && this.tcp === 'connected') this.stack.sendFin(this); }
    this.source.change(1 | 4 | 16 | 8192);
    this.peer?.source.change(1 | 4 | 16 | 8192);
    return status;
  }
  ioctl(op, ptr, mem, call) {
    switch (op) {
      case 0x541b:   // FIONREAD / SIOCINQ
        if (this.proto === TCP && this.tcp === 'listen') return -22;
        return mem.putU32(ptr, this.proto === UDP ? (this.messageCount ? this.message(0).length : 0) : this.readableBytesNow());
      case 0x5411: return mem.putU32(ptr, 0);   // TIOCOUTQ / SIOCOUTQ: nothing is ever left unsent
      case 0x8906: case 0x8907: {   // SIOCGSTAMP / SIOCGSTAMPNS: the time of the datagram read last
        if (!this.stamp) return -2;
        const out = new Uint8Array(16), v = new DataView(out.buffer); v.setBigInt64(0, BigInt(this.stamp[0]), true); v.setBigInt64(8, BigInt(op === 0x8906 ? Math.floor(this.stamp[1] / 1000) : this.stamp[1]), true);
        return mem.copyFrom(ptr, out, 0, 16);
      }
      default: return super.ioctl(op, ptr, mem, call);
    }
  }
  release() {
    if (this.corked) this.flushCork();
    this.stack.closing(this);
    super.release();
  }
}

// ---- the stack -------------------------------------------------------------------------------------------------------------------------
export class InetStack {
  // `now` is the kernel's monotonic clock in milliseconds: it dates the TIME_WAIT and FIN_WAIT2 remnants that keep a port reserved after a close.
  constructor(now = () => 0, wall = () => [0, 0], timers = null) { this.now = now; this.wall = wall; this.timers = timers; this.tables = {[TCP]: new Map(), [UDP]: new Map()}; this.nextPort = {[TCP]: EPHEMERAL_FIRST, [UDP]: EPHEMERAL_FIRST}; this.round = 0; }
  // one-shot callbacks after `ms` of the kernel's clock (the host supplies the timer service; a bare stack runs them at flush time only)
  schedule(ms, fn) { return this.timers ? this.timers.after(ms, fn) : null; }
  unschedule(handle) { if (handle && this.timers) this.timers.cancel(handle); }
  create(type, pid, family, proto) { return new InetSocket(this, type, pid, family, proto); }
  holders(proto, port) {
    const list = this.tables[proto].get(port);
    if (!list) return EMPTY;
    let now = -1;
    for (let n = list.length - 1; n >= 0; n--) if (list[n].ghost) { if (now < 0) now = this.now(); if (list[n].expires <= now) list.splice(n, 1); }
    if (!list.length) { this.tables[proto].delete(port); return EMPTY; }
    return list;
  }
  add(sock) { const table = this.tables[sock.proto]; let list = table.get(sock.port); if (!list) table.set(sock.port, list = []); if (!list.includes(sock)) list.push(sock); }
  remove(sock) {
    if (!sock.bound && !sock.ghost) return;
    const table = this.tables[sock.proto], list = table.get(sock.port); if (!list) return;
    const at = list.indexOf(sock); if (at >= 0) list.splice(at, 1);
    if (!list.length) table.delete(sock.port);
  }
  // A port that nothing holds, from the ephemeral range, advancing so that a closed port is not handed out again at once.
  ephemeral(proto) {
    const table = this.tables[proto], span = EPHEMERAL_LAST - EPHEMERAL_FIRST + 1;
    for (let n = 0; n < span; n++) {
      const port = this.nextPort[proto]; this.nextPort[proto] = port >= EPHEMERAL_LAST ? EPHEMERAL_FIRST : port + 1;
      if (!table.has(port)) return port;
    }
    return -98;
  }
  // The local port of an outgoing connection to (dst, dport) from `src`: as __inet_hash_connect, a port is usable when every holder of it was itself picked by a connect
  // (or is the remnant of such a connection) and none of them has this four-tuple, so a client can open far more connections than there are ephemeral ports.
  ephemeralConnect(sock, src, dst, dport) {
    const table = this.tables[TCP], span = EPHEMERAL_LAST - EPHEMERAL_FIRST + 1;
    for (let n = 0; n < span; n++) {
      const port = this.nextPort[TCP]; this.nextPort[TCP] = port >= EPHEMERAL_LAST ? EPHEMERAL_FIRST : port + 1;
      if (!table.has(port)) return port;
      let usable = true;
      for (const other of this.holders(TCP, port)) {
        if (!other.viaConnect || (other.rport === dport && other.rip && sameIp(other.rip, dst) && sameIp(other.ip, src))) { usable = false; break; }
      }
      if (usable) return port;
    }
    return -99;
  }
  autobindConnect(sock, src, dst, dport) {
    if (sock.bound) return 0;
    const port = this.ephemeralConnect(sock, src, dst, dport);
    if (port < 0) return port;
    sock.ip = this.wildcard(sock); sock.port = port; sock.bound = true; sock.viaConnect = true;
    this.add(sock);
    return 0;
  }
  conflicts(sock, port) {
    for (const other of this.holders(sock.proto, port)) {
      if (other === sock || !overlap(sock, other)) continue;
      if (sock.reuseport && other.reuseport) continue;
      if (sock.reuseaddr && other.reuseaddr && (sock.proto === UDP || other.tcp !== 'listen')) continue;
      return true;
    }
    return false;
  }
  // Give an unbound socket a local address (a port of 0 picks an ephemeral one). Returns 0 or a negative errno.
  bindTo(sock, ip, port) {
    if (port === 0) { port = this.ephemeral(sock.proto); if (port < 0) return port; }
    sock.ip = ip; sock.port = port; sock.bound = true;
    if (this.conflicts(sock, port)) { sock.bound = false; sock.viaConnect = false; sock.ip = ZERO; sock.port = 0; return -98; }
    this.add(sock); return 0;
  }
  wildcard(sock) { return sock.family === AF_INET ? mapped(0, 0, 0, 0) : new Uint8Array(16); }
  bind(sock, ip, port) {
    // inet6_bind checks a genuine IPv6 address's privileged port before the address itself; inet_bind (and the mapped form) the other way round
    const plain6 = sock.family === AF_INET6 && !isMapped(ip);
    if (plain6 && port && port < 1024) return -13;
    if (!isWildcard(ip) && !isLoopbackIp(ip)) return -99;
    if (sock.family === AF_INET6 && isMapped(ip) && sock.v6only) return -22;
    if (port && port < 1024) return -13;
    if (sock.bound || sock.proto === TCP && sock.tcp !== 'closed' || sock.connected) return -22;
    const status = this.bindTo(sock, ip, port);
    if (status === 0) { sock.portLocked = port !== 0; sock.addrLocked = !isWildcard(ip); }
    return status;
  }
  autobind(sock) { return sock.bound ? 0 : this.bindTo(sock, this.wildcard(sock), 0); }
  // The concrete destination for a connect or sendto, or a negative errno.
  destination(sock, ip) {
    if (isAny4(ip)) ip = LOOPBACK4; else if (isAny6(ip)) ip = sock.family === AF_INET ? LOOPBACK4 : LOOPBACK6;
    if (!isLoopbackIp(ip)) return -101;
    if (sock.family === AF_INET6) {
      if (isMapped(ip)) {
        if (sock.v6only) return -101;
        if (sock.bound && !isWildcard(sock.ip) && !isMapped(sock.ip)) return -101;
      } else if (sock.bound && isMapped(sock.ip)) return -97;
    }
    return ip;
  }
  sourceFor(sock, dst) { return sock.bound && !isWildcard(sock.ip) ? sock.ip : isMapped(dst) ? LOOPBACK4 : LOOPBACK6; }

  // ---- TCP
  listen(sock, backlog) {
    if (sock.proto !== TCP) return -95;
    const limit = backlog < 0 || backlog > SOMAXCONN ? SOMAXCONN : backlog;
    if (sock.tcp === 'listen') { sock.backlogMax = limit; this.promote(sock); return 0; }
    if (sock.tcp !== 'closed') return -22;
    if (!sock.bound) { const status = this.autobind(sock); if (status < 0) return status; }
    else {
      sock.tcp = 'listen';
      if (this.conflicts(sock, sock.port)) { sock.tcp = 'closed'; return -98; }
    }
    sock.tcp = 'listen'; sock.backlogMax = limit; sock.listening = true; sock.pending = []; sock.rdShut = sock.writeClosed = false;
    sock.source.change(1);
    return 0;
  }
  // The listener a SYN to (dst, port) reaches: the most specific bound address first; a reuseport group is shared round-robin.
  findListener(dst, port) {
    let specific = [], any = [];
    for (const l of this.holders(TCP, port)) {
      if (l.tcp !== 'listen' || l.closed || !receives(l, dst)) continue;
      (isWildcard(l.ip) ? any : specific).push(l);
    }
    const group = specific.length ? specific : any;
    return group.length ? group[this.round++ % group.length] : null;
  }
  // Start a connect. Returns 0 (established), PENDING (queued behind a full accept queue), or a negative errno. A refused connect has set
  // `sock.error` as well when the caller is non-blocking (it reports EINPROGRESS and the error arrives through SO_ERROR / poll).
  connectTcp(sock, ip, port, nonblock) {
    if (sock.connectWait) {   // a blocking connect woke up
      if (sock.tcp === 'connecting') return PENDING;
      sock.connectWait = false;
      if (sock.error) { const e = sock.error; sock.error = 0; return -e; }
      return 0;
    }
    if (sock.nbConnect) {     // the second call after a non-blocking connect
      if (sock.tcp === 'connecting') return -114;
      sock.nbConnect = false;
      if (sock.error) { const e = sock.error; sock.error = 0; return -e; }
      if (sock.tcp === 'connected') return 0;
      return -103;   // the connect that was under way failed and its error was already reported: ECONNABORTED (the socket is unconnected again)
    }
    if (sock.tcp === 'connected' || sock.tcp === 'listen') return -106;
    if (sock.tcp === 'connecting') return -114;
    const dst = this.destination(sock, ip);
    if (typeof dst === 'number') return dst;
    const src = this.sourceFor(sock, dst), wasBound = sock.bound;
    if (!wasBound) { const status = this.autobindConnect(sock, src, dst, port); if (status < 0) return status; }
    const refuse = () => {
      // a failed connect gives back the port unless bind(2) named one (SOCK_BINDPORT_LOCK)
      if (!sock.portLocked) { this.remove(sock); sock.bound = false; sock.viaConnect = false; sock.ip = ZERO; sock.port = 0; }
      if (nonblock) { sock.nbConnect = true; sock.error = 111; sock.rdShut = true; sock.source.change(4 | 8 | 16); return -115; }
      return -111;
    };
    if (port === 0) return refuse();
    const listener = this.findListener(dst, port);
    // a connect to the socket's own address, with nobody listening there, is a simultaneous open with itself
    if (!listener && wasBound && port === sock.port && sameIp(dst, src)) {
      this.remove(sock); sock.ip = src; this.add(sock);
      sock.rip = dst; sock.rport = port; sock.rdShut = sock.writeClosed = false;
      sock.peer = sock; sock.tcp = 'connected';
      if (nonblock) { sock.nbConnect = true; return -115; }
      return 0;
    }
    if (!listener) return refuse();
    // two live connections cannot share all four ends
    for (const other of this.holders(TCP, sock.port)) {
      if (other !== sock && !other.ghost && (other.tcp === 'connected' || other.tcp === 'connecting') && sameIp(other.ip, src) && sameIp(other.rip, dst) && other.rport === port) {
        if (!sock.portLocked) { this.remove(sock); sock.bound = false; sock.viaConnect = false; sock.ip = ZERO; sock.port = 0; }
        return -99;
      }
    }
    // The socket leaves its wildcard: the local address is now the one the route chose.
    this.remove(sock); sock.ip = src; this.add(sock);
    sock.rip = dst; sock.rport = port;
    sock.rdShut = sock.writeClosed = false;
    if (listener.backlog.length > listener.backlogMax) {
      sock.tcp = 'connecting'; listener.pending.push(sock);
      if (nonblock) sock.nbConnect = true; else sock.connectWait = true;
      return nonblock ? -115 : PENDING;
    }
    this.establish(sock, listener, dst, port);
    if (nonblock) { sock.nbConnect = true; return -115; }
    return 0;
  }
  establish(client, listener, dst, port) {
    const child = this.create(1, listener.pid, listener.family, TCP);
    child.bound = true; child.ip = dst; child.port = port;
    child.v6only = listener.v6only; child.reuseaddr = listener.reuseaddr; child.reuseport = listener.reuseport;
    child.rip = client.ip; child.rport = client.port; child.tcp = 'connected';
    for (const [key, value] of listener.opts) child.opts.set(key, value);
    child.sndBuf = listener.sndBuf; child.rcvBuf = listener.rcvBuf; child.linger = listener.linger;
    child.peer = client; client.peer = child; client.tcp = 'connected';
    this.add(child);
    listener.backlog.push(child);
    listener.source.change(1);
    client.source.change(4);
  }
  // The accept queue lost an entry: connects that waited behind it may enter.
  promote(listener) {
    while (listener.pending.length && listener.backlog.length <= listener.backlogMax) {
      const client = listener.pending.shift();
      this.establish(client, listener, client.rip, listener.port);
    }
  }
  accept(listener) {
    if (listener.proto !== TCP) return -95;
    if (listener.tcp !== 'listen') return -22;
    const child = listener.backlog.shift();
    if (!child) return -11;
    this.promote(listener);
    return child;
  }
  cancelConnect(sock) {
    for (const l of this.tables[TCP].get(sock.rport) ?? EMPTY) { const at = l.tcp === 'listen' ? l.pending.indexOf(sock) : -1; if (at >= 0) l.pending.splice(at, 1); }
    sock.tcp = 'closed'; sock.connectWait = false;
  }
  disconnectTcp(sock) {
    if (sock.tcp === 'connecting') this.cancelConnect(sock);
    if (sock.tcp === 'connected') { const peer = sock.peer; sock.peer = null; if (peer && !peer.closed) { peer.peer = null; this.reset(peer); } sock.clear(); }
    sock.tcp = 'closed'; sock.rip = null; sock.rport = 0; sock.rdShut = sock.writeClosed = false; sock.error = 0; sock.nbConnect = false;
    sock.source.change(1 | 4 | 16);
  }
  // The peer side of a connection is gone abruptly (RST): its readers see ECONNRESET once, then end of file.
  reset(sock, error = RST) {
    sock.error = error; sock.tcp = 'closed'; sock.rdShut = true; sock.writeClosed = true;
    sock.source.change(1 | 4 | 8 | 16 | 8192);
  }
  stopListening(listener) {
    for (const child of listener.backlog.splice(0)) { if (child.peer) this.reset(child.peer); child.peer = null; child.release(); }
    for (const client of listener.pending.splice(0)) { client.tcp = 'closed'; client.connectWait = false; client.error = 111; client.source.change(4 | 8 | 16); }
    listener.tcp = 'closed'; listener.listening = false;
    listener.source.change(1 | 4 | 16);
  }
  // ---- closing: FIN, FIN_WAIT2 and TIME_WAIT
  // A remnant of a closed connection: it reserves the local address and port (bind sees it) until `expires`, and takes no part in anything else.
  ghostOf(sock, tcp, ms) {
    return {ghost: true, closed: false, proto: TCP, family: sock.family, ip: sock.ip, port: sock.port, v6only: sock.v6only, reuseaddr: sock.reuseaddr,
      reuseport: sock.reuseport, viaConnect: sock.viaConnect === true, tcp, rip: sock.rip, rport: sock.rport, expires: this.now() + ms};
  }
  // `sock` sends its FIN (shutdown(SHUT_WR) or close). The side that sends the first FIN is the active closer and ends in TIME_WAIT.
  sendFin(sock) {
    if (sock.finSent) return;
    sock.finSent = true;
    const peer = sock.peer;
    if (!peer || !peer.finSent) { sock.activeClose = true; return; }
    if (peer.activeClose) this.timeWait(peer);
  }
  timeWait(active) {
    if (active.ghost) { active.ghost.tcp = 'timewait'; active.ghost.expires = this.now() + TIME_WAIT_MS; return; }
    if (active.closed || active.timeWaiting) return;
    // still held by its descriptor: the port stays reserved by a remnant, the descriptor keeps its names
    active.timeWaiting = true; active.tcp = 'closed'; active.rdShut = true; this.remove(active);   // the descriptor's socket is CLOSE now; the remnant keeps the port
    active.ghost = this.ghostOf(active, 'timewait', TIME_WAIT_MS); this.add(active.ghost);
  }
  // A socket is being closed (its last descriptor is gone).
  closing(sock) {
    if (sock.proto === TCP) {
      if (sock.tcp === 'listen') this.stopListening(sock);
      else if (sock.tcp === 'connecting') this.cancelConnect(sock);
      else if (sock.tcp === 'connected' && sock.peer && !sock.peer.closed) {
        const lingerReset = sock.linger && sock.linger[0] && sock.linger[1] === 0;
        if (sock.queuedBytes > 0 || lingerReset) this.reset(sock.peer);
        else {
          const wasPassive = sock.peer.finSent === true;
          this.sendFin(sock);
          if (!wasPassive && !sock.ghost) {   // the active closer lingers in FIN_WAIT2 until the peer's FIN or the linger timeout
            const linger2 = sock.opts.get(IPPROTO_TCP_LINGER2);
            if (linger2 === undefined || linger2 >= 0) { sock.ghost = this.ghostOf(sock, 'finwait2', (linger2 || 60) * 1000); this.add(sock.ghost); }
          }
        }
      } else if (sock.tcp === 'connected' && sock.peer?.closed && sock.peer.ghost && !sock.finSent) this.sendFin(sock);
    }
    this.remove(sock);
    sock.bound = false;
  }

  // ---- UDP
  // The socket a datagram from (srcIp, srcPort) to (dst, port) reaches.
  findReceiver(dst, port, srcIp, srcPort) {
    let best = [], score = -1;
    for (const r of this.holders(UDP, port)) {
      if (r.closed || !receives(r, dst)) continue;
      if (r.connected && (!sameIp(r.rip, srcIp) || r.rport !== srcPort)) continue;
      const s = (isWildcard(r.ip) ? 0 : 2) + (r.connected ? 1 : 0);
      if (s > score) { score = s; best = [r]; } else if (s === score) best.push(r);
    }
    if (!best.length) return null;
    return best.length > 1 && best.every(r => r.reuseport) ? best[(srcPort ^ srcIp[15]) % best.length] : best[best.length - 1];
  }
  connectUdp(sock, ip, port) {
    const dst = this.destination(sock, ip);
    if (typeof dst === 'number') return dst;
    const status = this.autobind(sock); if (status < 0) return status;
    sock.srcIp = this.sourceFor(sock, dst);
    if (!sock.connected) sock.rdShut = sock.writeClosed = false;   // a first connect starts afresh; a reconnect keeps the shutdown state
    sock.rip = dst; sock.rport = port; sock.connected = true;
    return 0;
  }
  disconnectUdp(sock) {
    sock.connected = false; sock.rip = null; sock.rport = 0; sock.srcIp = null;
    // a port that connect or sendto picked is given back; one named in bind(2) is kept
    if (sock.bound && !sock.portLocked) { this.remove(sock); sock.bound = false; sock.viaConnect = false; sock.ip = ZERO; sock.port = 0; }
  }
  // Send one datagram. `to` is {ip, port} from the call, or null for the connected destination.
  sendDatagram(sock, bytes, to, control = null) {
    if (sock.error) { const e = sock.error; sock.error = 0; return -e; }
    if (sock.writeClosed) return -32;
    let ip, port;
    if (to) { ip = to.ip; port = to.port; } else if (sock.connected) { ip = sock.rip; port = sock.rport; } else return -89;
    const dst = this.destination(sock, ip);
    if (typeof dst === 'number') return dst;
    if (port === 0) return -22;
    if (bytes.length > (sock.family === AF_INET ? UDP_MAX4 : UDP_MAX6)) return -90;
    const status = this.autobind(sock); if (status < 0) return status;
    const src = this.sourceFor(sock, dst);
    const receiver = this.findReceiver(dst, port, src, sock.port);
    if (!receiver) { if (sock.connected) { sock.error = 111; sock.source.change(8); } return bytes.length; }
    const name = encodeName(receiver.family, src, sock.port);
    // what a receiver may ask to see besides the data: TOS / traffic class, TTL / hop limit, the destination
    const v4packet = isMapped(dst);
    const tos = control?.tos ?? (v4packet ? sock.opts.get(IP_TOS) ?? 0 : sock.opts.get(IPV6_TCLASS) ?? 0);
    const ttl = control?.ttl ?? (v4packet ? sock.opts.get(IP_TTL) ?? 64 : sock.opts.get(IPV6_HOPS) ?? 64);
    name.meta = {v4: v4packet, tos, ttl, dst, port, stamp: this.wall()};
    // the receive buffer: a datagram is refused while the queue (data and per-datagram overhead) is above the limit plus this datagram's size
    const cost = bytes.length + DATAGRAM_OVERHEAD;
    if (receiver.queuedBytes + DATAGRAM_OVERHEAD * receiver.messageCount > cost + (receiver.rcvBuf || 212992)) return bytes.length;
    receiver.deliver(bytes, name);
    return bytes.length;
  }
}
