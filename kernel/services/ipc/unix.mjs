// AF_UNIX sockets: names, connections, shutdown and close, readiness, and the send-buffer accounting of af_unix.c.
// UnixSocket extends LocalSocket (services/ipc/socket.mjs: the byte ring, the message slots, the WatchSource). UnixNet is the kernel-global registry of
// bound names: abstract names (one table per socket type, as the kernel hashes the type in) and filesystem names (the VFS node of a bind() holds the socket).
// Host-side, memory-free: the syscall layer (syscalls/ipc.mjs) reads and writes guest memory and calls these classes.
import {LocalSocket} from './socket.mjs';

const EMPTY = Object.freeze([]);
export const STREAM = 1, DGRAM = 2, SEQPACKET = 5;
export const WMEM_MAX = 4194304, RMEM_MAX = 4194304;      // net.core.wmem_max / rmem_max (setsockopt(SO_SNDBUF, INT_MAX) reads back twice this)
export const MIN_SNDBUF = 4608, MIN_RCVBUF = 2304, DEFAULT_BUF = 212992;
export const SOMAXCONN = 4096;
export const NO_CRED = Object.freeze({pid: 0, uid: 4294967295, gid: 4294967295});
const IN = 1, OUT = 4, ERR = 8, HUP = 16, RDNORM = 64, WRNORM = 256, WRBAND = 512, RDHUP = 8192, WAKE = 0xffff;
const SKB = 256, HEAD = 320, STREAM_SKB_MAX = 36544, DGRAM_LINEAR_MAX = 16064, PAGE = 4096;
export const PENDING = Object.freeze({pending: true});   // a connect that has to wait for room in a listener's queue

// The memory a socket buffer holds against its sender's SO_SNDBUF: sizeof(sk_buff) plus the kmalloc bucket of the linear part (data + skb_shared_info,
// next power of two) plus the page-aligned fragments. Compared with Linux 7: 278 one-byte sends, 44 sends of 4096 (stream), 26 (datagram), 4 of 53248.
const bucket = n => n <= 8 ? 8 : 2 ** Math.ceil(Math.log2(n));
export const chargeStream = size => {
  const frag = size > 3776 ? Math.ceil((size - 3776) / PAGE) * PAGE : 0;
  return SKB + bucket(size - frag + HEAD) + frag;
};
export const chargeDgram = len => {
  const frag = len > DGRAM_LINEAR_MAX ? Math.ceil((len - DGRAM_LINEAR_MAX) / PAGE) * PAGE : 0;
  return SKB + bucket(len - frag + HEAD) + frag;
};

// sockaddr_un from guest bytes -> {abstract, bytes (the name as getsockname reports it), path (filesystem names), key (abstract names)} or a negative errno.
// bytes: the `length` bytes the guest passed. A filesystem name is cut at its first NUL and reported as family + path + NUL; an abstract name keeps its length.
const decoder = new TextDecoder();
export function parseName(raw) {
  const length = raw.length;
  if (length <= 2 || length > 110) return -22;
  if ((raw[0] | raw[1] << 8) !== 1) return -22;
  if (raw[2] === 0) return {abstract: true, bytes: raw.slice(), path: null, key: String.fromCharCode.apply(null, raw.subarray(2))};
  let n = 2;
  while (n < length && raw[n] !== 0) n++;
  const bytes = new Uint8Array(n + 1);
  bytes.set(raw.subarray(0, n));
  return {abstract: false, bytes, path: decoder.decode(raw.slice(2, n)), key: null};
}

export class UnixSocket extends LocalSocket {
  constructor(net, type, cred, capacity = 65536) {
    super(type, cred.pid, capacity);
    this.unix = true; this.net = net; this.cred = cred; this.peerCred = null;
    this.state = 'close';            // sk_state: close (unconnected or closed) | listen | established
    this.embryo = false;             // the server end of a connection nobody has accepted yet
    this.key = null; this.node = null;   // where the registry holds this socket
    this.wmem = 0; this.sndBuf = DEFAULT_BUF; this.rcvBuf = DEFAULT_BUF;
    this.error = 0;                  // pending asynchronous error (a positive errno), reported once
    this.backlogMax = 0;
    this.passcred = false;
    this.opts = new Map();           // options that need only storage, keyed by SOL_SOCKET name
    this.linger = [0, 0]; this.lowat = 1; this.priority = 0;
    this.mode = 0o777;               // the socket inode's permissions: a filesystem bind creates its node with these less the umask
  }
  chmod(mode) { this.mode = mode & 0o7777; return 0; }
  wake() { this.source.change(WAKE); }
  writable() { return (this.wmem + 1) * 4 <= this.sndBuf; }
  get peerNameNow() { return this.peer?.name ?? null; }

  // -- readiness: unix_poll (stream), unix_dgram_poll (datagram and seqpacket)
  pollMask() {
    let mask = 0;
    const read = this.readClosed, write = this.writeClosed;
    if (this.error) mask |= ERR;
    if (read && write) mask |= HUP;
    if (read) mask |= RDHUP | IN | RDNORM;
    if (this.state === 'listen' ? this.backlog.length : this.messageCount) mask |= IN | RDNORM;
    if (this.type !== DGRAM && this.state === 'close') mask |= HUP;
    if (this.state !== 'listen' && this.writable()) {
      const peer = this.type === DGRAM ? this.peer : null;
      if (!(peer && peer.peer !== this && !peer.closed && peer.messageFree === 0)) mask |= OUT | WRNORM | WRBAND;
    }
    return mask;
  }

  // -- sending. -> bytes accepted, or a negative errno (-11: nothing could be queued now)
  send(bytes, rights = EMPTY) {
    if (this.type === STREAM) return this.sendStream(bytes, rights);
    if (!this.peer) return this.state === 'close' ? -107 : -32;
    return this.sendPacket(this.peer, bytes, rights);
  }
  // a datagram to a named socket (sendto / sendmsg with a name); the socket's own peer is not consulted
  sendTo(target, bytes, rights = EMPTY) {
    if (this.type !== DGRAM) return this.send(bytes, rights);
    return this.sendPacket(target, bytes, rights);
  }
  retain(rights) {
    let held = 0;
    for (; held < rights.length; held++) {
      const status = rights[held].retain();
      if (status < 0) { for (let n = 0; n < held; n++) rights[n].release(); return status; }
    }
    return 0;
  }
  sendPacket(target, bytes, rights) {
    if (this.writeClosed) return -32;
    if (bytes.length > this.sndBuf - 32) return -90;
    if (target.closed) { if (this.peer === target) { this.peer = null; this.state = 'close'; } return -111; }
    if (target.readClosed) return -32;
    if (this.type === DGRAM && target.peer && target.peer !== this) return -1;   // unix_may_send: the receiver is connected to someone else
    if (this.wmem >= this.sndBuf || !target.messageFree) return -11;
    if (!target.ring(target.queuedBytes + bytes.length)) return -11;
    const status = this.retain(rights); if (status < 0) return status;
    target.put(bytes, rights, this.name, this, chargeDgram(bytes.length));
    return bytes.length;
  }
  sendStream(bytes, rights) {
    const peer = this.peer;
    if (!peer) return this.state === 'close' ? -107 : -32;
    if (!bytes.length) return 0;   // Linux looks at the shutdown bits only when there is something to send
    if (this.writeClosed || peer.closed || peer.readClosed) return -32;
    let sent = 0;
    while (sent < bytes.length) {
      if (this.wmem >= this.sndBuf || !peer.messageFree) break;
      const size = Math.min(bytes.length - sent, STREAM_SKB_MAX, Math.max(1, (this.sndBuf >> 1) - 64));
      if (!peer.ring(peer.queuedBytes + size)) break;
      const carried = sent === 0 ? rights : EMPTY;
      if (carried.length) { const status = this.retain(carried); if (status < 0) return status; }
      peer.put(bytes.subarray(sent, sent + size), carried, this.name, this, chargeStream(size));
      sent += size;
    }
    return sent || -11;
  }
  // make room for `need` queued bytes in THIS socket's ring; false when the ring is at its limit
  ring(need) { return need <= this.cap || this.grow(need); }
  // append one message to THIS socket's receive queue (room checked by the caller)
  put(bytes, rights, address, sender, charge) {
    const count = bytes.length;
    const slot = this.freeSlots[--this.messageFree], message = this.record(slot);
    message.length = count; message.rights = rights.length ? rights.slice() : EMPTY; message.address = address; message.sender = sender; message.charge = charge;
    sender.wmem += charge;
    const first = Math.min(count, this.cap - this.byteTail);
    this.byteStorage.set(bytes.subarray(0, first), this.byteTail);
    if (count > first) this.byteStorage.set(bytes.subarray(first, count), 0);
    this.byteTail = (this.byteTail + count) & this.mask; this.queuedBytes += count;
    this.messageSlots[this.messageTail] = slot; this.messageTail = (this.messageTail + 1) & 4095; this.messageCount++;
    this.source.change(IN | RDNORM | RDHUP);
  }

  // -- receiving. An empty queue means: an error once (ECONNRESET), end of file, would block, or a state refusal
  receive(into, peek = false, passRights = false) {
    if (!this.messageCount || this.state === 'listen') {
      const result = this.result;
      result.count = 0; result.packetBytes = 0; result.rights = EMPTY; result.flags = 0; result.address = null;
      if (this.type === DGRAM) { result.count = -11; return result; }
      if (this.state !== 'established') { result.count = this.type === STREAM ? -22 : -107; return result; }
      if (this.error) { result.count = -this.error; this.error = 0; this.wake(); return result; }
      result.count = this.readClosed ? 0 : -11;
      return result;
    }
    return super.receive(into, peek, passRights);
  }

  // -- shutdown (unix_shutdown): the bits are kept, the queue is not touched; a stream or seqpacket peer sees the other direction
  shutdown(how) {
    if (how < 0 || how > 2) return -22;
    const mode = how + 1;
    if (mode & 1) this.readClosed = true;
    if (mode & 2) this.writeClosed = true;
    this.wake();
    const other = this.peer;
    if (other && this.type !== DGRAM) {
      let peerMode = 0;
      if (mode & 1) peerMode |= 2;
      if (mode & 2) peerMode |= 1;
      if (peerMode & 1) other.readClosed = true;
      if (peerMode & 2) other.writeClosed = true;
      other.wake();
    }
    return 0;
  }

  // -- ioctls: the bytes waiting (FIONREAD / SIOCINQ, refused on a listener) and the bytes sent that nobody has read (TIOCOUTQ / SIOCOUTQ)
  ioctl(op, ptr, mem, call) {
    if (op === 0x541b && this.state === 'listen') return -22;
    if (op === 0x5411) return mem.putU32(ptr, this.wmem);
    return super.ioctl(op, ptr, mem, call);
  }

  // -- close (unix_release_sock)
  release() {
    if (this.closed) return;
    const unread = this.messageCount > 0 || this.embryo;
    this.closed = true;
    const wasListening = this.state === 'listen';
    this.state = 'close';
    this.net.forget(this);
    const peer = this.peer;
    if (peer && this.type !== DGRAM) {
      peer.readClosed = peer.writeClosed = true;
      if (unread) peer.error = 104;
      peer.wake();
    }
    if (wasListening) { for (const embryo of this.backlog) embryo.release(); }
    this.backlog.length = 0;
    this.clear();
    this.wake();
    this.onClose?.();
  }
}

export class UnixNet {
  constructor() { this.abstract = new Map(); this.nodes = new Map(); this.counter = 0; }
  key(type, name) { return type + ':' + name.key; }
  pair(type, cred) {
    const a = new UnixSocket(this, type, cred), b = new UnixSocket(this, type, cred);
    a.peer = b; b.peer = a; a.state = b.state = 'established'; a.peerCred = b.peerCred = cred;
    return [a, b];
  }
  forget(socket) {
    if (socket.key !== null && this.abstract.get(socket.key) === socket) this.abstract.delete(socket.key);
    if (socket.node && this.nodes.get(socket.node) === socket) this.nodes.delete(socket.node);
  }
  // -- binding. A socket that has a name refuses a second one (EINVAL); a name that is taken is EADDRINUSE
  bindAbstract(socket, name) {
    if (socket.name) return -22;
    const key = this.key(socket.type, name);
    if (this.abstract.has(key)) return -98;
    this.abstract.set(key, socket); socket.key = key; socket.name = name.bytes;
    return 0;
  }
  bindNode(socket, node, name) {
    socket.node = node; this.nodes.set(node, socket); socket.name = name.bytes;
    return 0;
  }
  // bind with the address length of sa_family_t alone: the kernel picks "\0" and five hex digits, and succeeds at once for a socket that has a name
  autobind(socket) {
    if (socket.name) return 0;
    for (let tries = 0; tries < 0x100000; tries++) {
      this.counter = (this.counter + 1) & 0xfffff;
      const digits = this.counter.toString(16).padStart(5, '0');
      const bytes = new Uint8Array(8); bytes[0] = 1; bytes[2] = 0; for (let n = 0; n < 5; n++) bytes[3 + n] = digits.charCodeAt(n);
      const key = this.key(socket.type, {key: String.fromCharCode.apply(null, bytes.subarray(2))});
      if (this.abstract.has(key)) continue;
      this.abstract.set(key, socket); socket.key = key; socket.name = bytes;
      return 0;
    }
    return -98;
  }
  // -- lookup of a name by a connecting or sending socket of `type`. -> the socket, or a negative errno
  find(name, type, tree, cwd) {
    if (name.abstract) { const socket = this.abstract.get(this.key(type, name)); return socket && !socket.closed ? socket : -111; }
    const node = tree.resolve(name.path, cwd);
    if (typeof node === 'number') return node;
    if (node.kind !== 'socket') return -111;
    const socket = this.nodes.get(node);
    if (!socket || socket.closed) return -111;
    return socket.type === type ? socket : -91;
  }
  // -- connections
  // stream / seqpacket connect to a listener found by name. -> 0 | -errno | PENDING (wait on `other.source` for room, then call again)
  connect(socket, other, nonblock) {
    if (other.state !== 'listen' || other.readClosed) return -111;
    if (other.backlog.length > other.backlogMax) return nonblock ? -11 : PENDING;
    if (socket.state === 'established') return -106;
    if (socket.state === 'listen') return -22;
    const server = new UnixSocket(this, socket.type, other.cred);
    server.embryo = true; server.state = 'established'; server.name = other.name; server.passcred = other.passcred;
    server.peer = socket; socket.peer = server; socket.state = 'established';
    server.peerCred = socket.cred; socket.peerCred = other.listenCred ?? other.cred;
    other.backlog.push(server);
    other.source.change(IN | RDNORM);
    return 0;
  }
  accept(listener) {
    const server = listener.backlog.shift();
    if (!server) return -11;
    server.embryo = false;
    listener.wake();   // a connector that waited for room goes on
    return server;
  }
  listen(socket, backlog) {
    if (socket.type === DGRAM) return -95;
    if (socket.state !== 'close' && socket.state !== 'listen') return -22;
    if (!socket.name) return -22;
    const limit = backlog < 0 || backlog > SOMAXCONN ? SOMAXCONN : backlog;
    socket.backlogMax = limit;
    if (socket.state === 'close') { socket.state = 'listen'; socket.listenCred = socket.peerCred = socket.cred; }   // init_peercred: a listener reports its own credentials
    socket.wake();
    return 0;
  }
  // datagram connect to a socket of the same type found by name; AF_UNSPEC dissolves the association
  connectDgram(socket, other) {
    if (other.peer && other.peer !== socket) return -1;
    socket.peer = other; socket.state = 'established'; socket.peerCred = other.cred;
    return 0;
  }
  disconnect(socket) { socket.peer = null; socket.state = 'close'; return 0; }
}
