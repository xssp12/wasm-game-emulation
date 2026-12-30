// AF_INET / AF_INET6 socket calls, loopback only (services/ipc/inet.mjs). Each handler of syscalls/ipc.mjs is wrapped: a descriptor that is an
// InetSocket (or, for socket(2), an inet domain) takes the inet path here; every other descriptor reaches the unchanged AF_UNIX handler.
import {OPEN} from '../abi/consts.mjs';
import {setOption, getOption, TIMEOUT_OPTIONS} from '../services/ipc/inet-options.mjs';
import {InetStack, InetSocket, AF_INET, AF_INET6, TCP, UDP, PENDING, ZERO, mapped, decodeName, encodeName, isAny4} from '../services/ipc/inet.mjs';

const MSG_PEEK = 2, MSG_TRUNC = 32, MSG_DONTWAIT = 64, MSG_ERRQUEUE = 8192, MSG_WAITALL = 256;
const SOL_SOCKET = 1;

export function registerInet(k, put, {writeAddress}) {
 // one-shot callbacks on the kernel's timer heap (TCP_CORK's 200 ms)
 const TIMER_KIND = 9, callbacks = new Map();
 let nextCallback = 1;
 k.loop.timerKinds[TIMER_KIND] = id => { const fn = callbacks.get(id); if (fn) { callbacks.delete(id); fn(); } };
 const timers = {
  after(ms, fn) { const id = nextCallback++, handle = k.timers.add(Math.floor(k.clock.monotonicNs() + ms * 1e6), TIMER_KIND, id, 0); if (handle <= 0) return null; callbacks.set(id, fn); return {id, handle}; },
  cancel(entry) { callbacks.delete(entry.id); k.timers.cancel(entry.handle); }
 };
 const stack = k.inet = new InetStack(() => k.clock.monotonicNs() / 1e6, () => { const pair = [0, 0]; k.clock.realtime(pair); return pair; }, timers);
 // The description a call works on: a call that woke from a wait finds the one it pinned (the descriptor may be closed meanwhile).
 const descriptionOf = c => k.resuming === c.index && k.ioRequests.records[c.index] ? k.ioRequests.lookup(c) : c.task.process.fds.get(c.i32(0));
 const wrap = (number, inet) => {
  const previous = k.handlers.get(number);
  put(number, c => {
   const d = descriptionOf(c);
   return d && d.file instanceof InetSocket ? inet(c, d) : previous(c);
  });
 };
 const nonblocking = (d, flags = 0) => (d.flags & OPEN.NONBLOCK) !== 0 || (flags & MSG_DONTWAIT) !== 0;

 // -- addresses from the guest
 // -> {ip, port, unspec} or a negative errno. A UDP socket of AF_INET6 also takes a sockaddr_in (Linux converts it to the mapped address).
 const readName = (c, f, pointerIndex, lengthIndex, wide = false, connecting = false) => {
  const ptr = k.uapi.pointer(c, pointerIndex), length = c.i32(lengthIndex), mem = c.task.mem;
  if (length < 0 || length > 128) return -22;
  if (length && !mem.range(ptr, length)) return -14;
  const bytes = new Uint8Array(Math.max(length, 28));
  if (length) mem.copyTo(ptr, bytes, 0, length);
  if (connecting && length >= 2 && bytes[0] === 0 && bytes[1] === 0) return {ip: ZERO, port: 0, unspec: true};   // AF_UNSPEC needs only the family field
  if (f.family === AF_INET6 && wide && length >= 2 && bytes[0] === AF_INET) {
   if (f.v6only) return -97;
   if (length < 16) return -22;
   return {ip: mapped(bytes[4], bytes[5], bytes[6], bytes[7]), port: bytes[2] << 8 | bytes[3], unspec: false};
  }
  return decodeName(f.family, bytes, length);
 };

 // -- socket(2) / socketpair(2)
 const create = c => {
  const family = c.i32(0), raw = c.u32(1), kind = raw & 15, extra = raw & ~15, protocol = c.i32(2);
  if (extra & ~(OPEN.NONBLOCK | OPEN.CLOEXEC)) return -22;
  let proto;
  if (kind === 1) { if (protocol !== 0 && protocol !== TCP) return -93; proto = TCP; }
  else if (kind === 2) { if (protocol === 1 || protocol === 58) return -13; if (protocol !== 0 && protocol !== UDP) return -93; proto = UDP; }
  else if (kind === 3) return -1;
  else return -94;
  const socket = stack.create(kind, c.task.process.pid, family, proto);
  const fd = k.installFile(c.task, socket, 2 | (raw & OPEN.NONBLOCK), (raw & OPEN.CLOEXEC) !== 0);
  if (fd < 0) socket.release();
  return fd;
 };
 {
  const socket = k.handlers.get(41), pair = k.handlers.get(53);
  put(41, c => { const family = c.i32(0); return family === AF_INET || family === AF_INET6 ? create(c) : socket(c); });
  put(53, c => {
   const family = c.i32(0);
   if (family !== AF_INET && family !== AF_INET6) return pair(c);
   const kind = c.u32(1) & 15; return kind === 1 || kind === 2 ? -95 : -94;
  });
 }

 // -- bind, listen, connect, accept, shutdown, names
 wrap(49, (c, d) => {
  const f = d.file, name = readName(c, f, 1, 2);
  if (typeof name === 'number') return name;
  if (name.unspec && (f.family === AF_INET6 || !isAny4(name.ip))) return -97;   // AF_UNSPEC is accepted only as INADDR_ANY on an IPv4 socket
  return stack.bind(f, name.ip, name.port);
 });
 wrap(50, (c, d) => stack.listen(d.file, c.i32(1)));
 wrap(42, (c, d) => {
  const f = d.file, nb = nonblocking(d);
  if (f.connectWait) return connectResult(c, d, stack.connectTcp(f, null, 0, nb));
  const name = readName(c, f, 1, 2, f.proto === UDP, true);
  if (typeof name === 'number') return name;
  if (name.unspec) {   // AF_UNSPEC: dissolve the association
   if (f.proto === UDP) { stack.disconnectUdp(f); return 0; }
   stack.disconnectTcp(f); return 0;
  }
  if (f.proto === UDP) return stack.connectUdp(f, name.ip, name.port);
  return connectResult(c, d, stack.connectTcp(f, name.ip, name.port, nb));
 });
 const connectResult = (c, d, status) => status === PENDING ? k.socketPark(c, d, 4 | 8 | 16, true) : status;
 const accept = (c, d, flags) => {
  if (flags & ~(OPEN.NONBLOCK | OPEN.CLOEXEC)) return -22;
  const f = d.file, child = stack.accept(f);
  if (typeof child === 'number') return child === -11 && !nonblocking(d) ? k.socketPark(c, d, 1 | 16, false) : child;
  const error = writeAddress(c, 1, 2, child.remoteName());
  if (error < 0) { child.release(); return error; }
  const fd = k.installFile(c.task, child, 2 | (flags & OPEN.NONBLOCK), (flags & OPEN.CLOEXEC) !== 0);
  if (fd < 0) child.release();
  return fd;
 };
 wrap(43, (c, d) => accept(c, d, 0));
 wrap(288, (c, d) => accept(c, d, c.u32(3)));
 wrap(48, (c, d) => d.file.shutdown(c.i32(1)));
 wrap(51, (c, d) => writeAddress(c, 1, 2, d.file.localName()));
 wrap(52, (c, d) => d.file.hasPeerName() ? writeAddress(c, 1, 2, d.file.remoteName()) : -107);

 // -- data
 // A blocking stream send waits until everything is queued (progress is kept across the retries of one call); a datagram is never partial.
 const sendData = (c, d, data, flags, to, allowPark = true, control = null) => {
  const f = d.file, index = c.task.index;
  if (f.proto === UDP) return stack.sendDatagram(f, data, to, control);
  const progress = k.progress[index], status = f.send(data.subarray(progress));
  if (status === -11) return nonblocking(d, flags) ? progress || -11 : allowPark ? k.socketPark(c, d, 4 | 8, true) : -11;
  if (status < 0) { k.progress[index] = 0; return progress || status; }
  if (allowPark && !nonblocking(d, flags) && progress + status < data.length) { k.progress[index] = progress + status; return k.socketPark(c, d, 4 | 8, true); }
  k.progress[index] = 0;
  return progress + status;
 };

 // -- ancillary data
 // The control messages of a sendmsg(2) that matter on a loopback datagram: IP_TOS, IP_TTL, IPV6_TCLASS, IPV6_HOPLIMIT (others are ignored).
 // -> {tos, ttl} (each may be undefined) or a negative errno.
 const readControl = (c, ptr, length) => {
  const mem = c.task.mem, out = {};
  if (!mem.range(ptr, length)) return -14;
  const bytes = new Uint8Array(length); mem.copyTo(ptr, bytes, 0, length);
  const view = new DataView(bytes.buffer);
  for (let at = 0; at + 16 <= length;) {
   const size = Number(view.getBigUint64(at, true)), level = view.getInt32(at + 8, true), type = view.getInt32(at + 12, true);
   if (size < 16 || at + size > length) return -22;
   const data = size - 16;
   if (level === 0 && type === 1) { if (data !== 1) return -22; out.tos = bytes[at + 16]; }
   else if (level === 0 && type === 2) { if (data < 4) return -22; const v = view.getInt32(at + 16, true); if (v < 0 || v > 255) return -22; out.ttl = v; }
   else if (level === 41 && (type === 67 || type === 52)) {
    if (data < 4) return -22; const v = view.getInt32(at + 16, true); if (v < -1 || v > 255) return -22;
    if (type === 67) out.tos = v < 0 ? 0 : v; else out.ttl = v < 0 ? 64 : v;
   }
   at += Math.ceil(size / 8) * 8;
  }
  return out;
 };
 // The control messages a recvmsg(2) of a loopback datagram carries, as the receiver asked for them (IP_RECVTOS, IP_RECVTTL, IP_PKTINFO,
 // IP_RECVORIGDSTADDR and the IPv6 forms). Appended after what is in the buffer already (`ancillary.used`).
 k.inetControl = (c, header, ancillary, socket, meta) => {
  const o = socket.opts, on = (level, name) => o.get(level * 256 + name) === 1, list = [];
  if (!meta) meta = {tcp: true, stamp: stack.wall()};   // a stream: no per-segment record, the time is that of the read
  const group = (level, type, bytes) => list.push([level, type, bytes]);
  const int = v => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); return b; };
  const sockaddr = () => encodeName(socket.family, meta.dst, meta.port);
  if (on(1, 29)) { const b = new Uint8Array(16), v = new DataView(b.buffer); v.setBigInt64(0, BigInt(meta.stamp[0]), true); v.setBigInt64(8, BigInt(Math.floor(meta.stamp[1] / 1000)), true); group(1, 29, b); }   // SCM_TIMESTAMP
  if (on(1, 35)) { const b = new Uint8Array(16), v = new DataView(b.buffer); v.setBigInt64(0, BigInt(meta.stamp[0]), true); v.setBigInt64(8, BigInt(meta.stamp[1]), true); group(1, 35, b); }   // SCM_TIMESTAMPNS
  if (meta.tcp) { if (on(6, 36)) group(6, 36, int(socket.queuedBytes)); }   // TCP_CM_INQ: what is still queued
  else if (meta.v4) {
   if (on(0, 8)) { const b = new Uint8Array(12); b[0] = 1; b.set(meta.dst.subarray(12, 16), 4); b.set(meta.dst.subarray(12, 16), 8); group(0, 8, b); }
   if (on(0, 12)) group(0, 2, int(meta.ttl));
   if (on(0, 13)) group(0, 1, Uint8Array.of(meta.tos));
   if (on(0, 20)) group(0, 20, encodeName(AF_INET, meta.dst, meta.port));
  }
  if (!meta.tcp && socket.family === AF_INET6) {
   if (on(41, 49)) { const b = new Uint8Array(20); b.set(meta.dst, 0); b[16] = 1; group(41, 50, b); }
   if (!meta.v4) {
    if (on(41, 51)) group(41, 52, int(meta.ttl));
    if (on(41, 66)) group(41, 67, int(meta.tos));
    if (on(41, 74)) group(41, 74, sockaddr());
   }
  }
  if (!list.length) return ancillary;
  const mem = c.task.mem;
  let used = ancillary.used, flags = ancillary.flags;
  for (const [level, type, bytes] of list) {
   const size = 16 + bytes.length, space = Math.ceil(size / 8) * 8;
   if (used + size > header.capacity) { flags |= 8; break; }
   const item = new Uint8Array(space), view = new DataView(item.buffer);
   view.setBigUint64(0, BigInt(size), true); view.setInt32(8, level, true); view.setInt32(12, type, true); item.set(bytes, 16);
   const status = mem.copyFrom(header.control + used, item, 0, Math.min(space, header.capacity - used));
   if (status < 0) return status;
   used += Math.min(space, header.capacity - used);
  }
  return {flags, used};
 };

 wrap(44, (c, d) => {
  const f = d.file, mem = c.task.mem, ptr = k.uapi.pointer(c, 1), count = k.uapi.number(c, 2), flags = c.u32(3);
  if (!mem.range(ptr, count)) return -14;
  let to = null;
  if (f.proto === UDP && k.uapi.pointer(c, 4)) { to = readName(c, f, 4, 5, true); if (typeof to === 'number') return to; }
  return sendData(c, d, mem.window(ptr, count, 'read').bytes, flags, to);
 });
 // sendmsg(2) of an inet socket (syscalls/messages.mjs): `data` is the gathered message, the name is msg_name / msg_namelen.
 k.inetSendMessage = (c, d, data, flags, namePtr, nameLength, allowPark, controlPtr = 0, controlLength = 0) => {
  const f = d.file;
  let to = null, control = null;
  if (controlLength) { control = readControl(c, controlPtr, controlLength); if (typeof control === 'number') return control; }
  if (f.proto === UDP && namePtr && nameLength) {
   const mem = c.task.mem;
   if (nameLength > 128) return -22;
   if (!mem.range(namePtr, nameLength)) return -14;
   const bytes = new Uint8Array(Math.max(nameLength, 28)); mem.copyTo(namePtr, bytes, 0, nameLength);
   to = f.family === AF_INET6 && nameLength >= 16 && bytes[0] === AF_INET && !f.v6only ? {ip: mapped(bytes[4], bytes[5], bytes[6], bytes[7]), port: bytes[2] << 8 | bytes[3]} : decodeName(f.family, bytes, nameLength);
   if (typeof to === 'number') return to;
  }
  return sendData(c, d, data, flags, to, allowPark, control);
 };
 // recv / recvfrom / read of an inet socket; `named` is true when the call has a source-address output (recvfrom)
 const receiveInto = (c, d, flags, named) => {
  const f = d.file, mem = c.task.mem, ptr = k.uapi.pointer(c, 1), count = k.uapi.number(c, 2), index = c.task.index;
  if (flags & MSG_ERRQUEUE) return -11;   // the error queue is empty and this never blocks
  const progress = f.type === 1 && (flags & MSG_WAITALL) ? k.progress[index] : 0, want = count - progress;
  const actual = f.readableBytes(want);
  if (!mem.range(ptr + progress, actual)) return -14;
  const prepared = mem.prepareWrite(ptr + progress, actual); if (prepared < 0) return prepared;
  // MSG_TRUNC on a stream discards the bytes it counts: nothing reaches the buffer
  const discard = f.type === 1 && (flags & MSG_TRUNC) !== 0, window = discard ? {bytes: new Uint8Array(actual), commit() {}} : mem.window(ptr + progress, actual, 'write');
  const result = f.receive(window.bytes, (flags & MSG_PEEK) !== 0, false);
  if (result.count > 0 && !discard) { window.commit(result.count); mem.written(ptr + progress, result.count); }
  if (result.count === -11 && !nonblocking(d, flags)) { k.progress[index] = progress; return k.socketPark(c, d, 1 | 16, false, progress || -11); }
  if (result.count === 0 && result.shutdownEof && nonblocking(d, flags)) return -11;   // an empty queue after shutdown(SHUT_RD) is end of file only for a call that would wait
  if (result.count < 0) { k.progress[index] = 0; return progress || result.count; }
  if (named) { const error = writeAddress(c, 4, 5, f.type === 2 ? result.address ?? new Uint8Array(0) : new Uint8Array(0)); if (error < 0) return error; }
  if (f.type === 1 && (flags & MSG_WAITALL) && result.count > 0 && progress + result.count < count && !nonblocking(d, flags) && !(flags & MSG_PEEK)) {
   k.progress[index] = progress + result.count; return k.socketPark(c, d, 1 | 16, false, progress + result.count);   // a timeout reports what has arrived
  }
  k.progress[index] = 0;
  return f.type === 2 && (flags & MSG_TRUNC) ? result.packetBytes : progress + result.count;
 };
 wrap(45, (c, d) => receiveInto(c, d, c.u32(3), true));
 // read(2) / write(2) of an inet socket that has a receive / send timeout: the generic descriptor path would wait without a deadline
 for (const [number, writing] of [[0, false], [1, true]]) {
  const previous = k.handlers.get(number);
  put(number, c => {
   const d = descriptionOf(c), f = d?.file;
   if (!(f instanceof InetSocket) || !(writing ? f.sndTimeoNs : f.rcvTimeoNs) || (d.flags & (OPEN.PATH))) return previous(c);
   if (!writing) return receiveInto(c, d, 0, false);
   const mem = c.task.mem, ptr = k.uapi.pointer(c, 1), count = k.uapi.number(c, 2);
   return mem.range(ptr, count) ? sendData(c, d, mem.window(ptr, count, 'read').bytes, 0, null) : -14;
  });
 }

 // -- options (services/ipc/inet-options.mjs holds the rules; this is the memory side)
 const oldSet = k.handlers.get(54), oldGet = k.handlers.get(55);   // the AF_UNIX handlers keep the receive / send timeouts
 wrap(54, (c, d) => {
  const level = c.i32(1), name = c.i32(2), length = c.u32(4), mem = c.task.mem, ptr = k.uapi.pointer(c, 3);
  if (level === SOL_SOCKET && TIMEOUT_OPTIONS.has(name)) return oldSet(c);
  if (length > 65536) return -22;
  const bytes = new Uint8Array(Math.max(length, 8));
  if (length && !mem.range(ptr, length)) return -14;
  if (length) mem.copyTo(ptr, bytes, 0, length);
  return setOption(d.file, level, name, bytes, length);
 });
 wrap(55, (c, d) => {
  const level = c.i32(1), name = c.i32(2);
  if (level === SOL_SOCKET && TIMEOUT_OPTIONS.has(name)) return oldGet(c);
  const mem = c.task.mem, ptr = k.uapi.pointer(c, 3), lengthPtr = k.uapi.pointer(c, 4);
  if (!mem.range(lengthPtr, 4)) return -14;
  const capacity = mem.i32(lengthPtr);
  if (capacity < 0) return -22;
  const got = getOption(d.file, level, name, capacity);
  if (typeof got === 'number') return got;
  const n = got.bytes.length;
  if (n && !mem.range(ptr, n)) return -14;
  if (n) mem.copyFrom(ptr, got.bytes, 0, n);
  return mem.putU32(lengthPtr, n);
 });
}
