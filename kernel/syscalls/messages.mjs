// Message headers use ABI fields; receive copy units and passed descriptions keep distinct ownership.
import {USER_TOP} from '../services/mm/va-layer.mjs';   // syscalls on VAs
import {TABLES} from '../abi/layout.mjs';
import {OPEN} from '../abi/consts.mjs';
import {CONTROL} from '../wire/control.mjs';
import {NOBODY, installCredentialStamps, withCredentials, credentialsOf, sameCredentials, gluedBytes} from '../services/ipc/ancillary.mjs';
const NO_RIGHTS = Object.freeze([]);
const MSG_PEEK = 2, MSG_TRUNC = 32, MSG_DONTWAIT = 64, MSG_CTRUNC = 8, MSG_CMSG_CLOEXEC = 0x40000000, MSG_WAITFORONE = 0x10000;
const MAX_PACKET = 16777216;   // the receive ring of a unix socket grows to 16 MiB (services/ipc/unix.mjs)
const SOL_SOCKET = 1, SCM_RIGHTS = 1, SCM_CREDENTIALS = 2;

// The description a call works on: a call that woke from a wait finds the one it pinned (the descriptor may be closed or reused meanwhile);
// sendmmsg is not among the calls that pin one, so it looks the descriptor up again.
function descriptionOf(k, c) {
  return k.resuming === c.index && k.ioRequests.records[c.index] ? k.ioRequests.lookup(c) : c.task.process.fds.get(c.i32(0));
}

function readHeader(k, c, fields, receiving = false, pointer = k.uapi.pointer(c, 1)) {
  const ptr = pointer, mem = c.task.mem;
  if (!mem.range(ptr, 56)) return -14;
  const get = name => {
    mem.pair(ptr + fields[name], k.uapi.pair);
    return k.uapi.pair[1] * 4294967296 + k.uapi.pair[0];
  };
  const iov = get('msg_iov'), count = get('msg_iovlen');
  const control = get('msg_control'), capacity = get('msg_controllen');
  if (count > 1024) return -22;
  if (receiving) {
    // output faults belong to copying, after packet queue admission.
    if (count && !mem.range(iov, count * 16)) return -14;
  } else {
    const valid = mem.vectors(iov, count);
    if (valid < 0) return valid;
    if (capacity && !mem.range(control, capacity)) return -14;
  }
  let bytes = 0, validData = true;
  for (let index = 0; index < count; index++) {
    const status = receiving ? mem.vectorShape(iov, index, count, mem.scratch) :
      mem.vector(iov, index, count, mem.scratch);
    if (status < 0) return status;
    if (!mem.range(mem.scratch[0], mem.scratch[1], receiving ? 'write' : 'read')) validData = false;
    bytes += mem.scratch[1];
  }
  // Linux has no size limit of its own on a message header (a stream send of any size works; a datagram is limited by the socket, not here);
  // only a total that no call can report is refused. The staging buffer limits one copy, not the header.
  if (bytes > 0x7ffff000) return -22;
  return {ptr, iov, count, control, capacity, bytes, copied: 0, validData};
}

function scatterData(mem, header, data, count) {
  for (let index = 0; index < header.count && header.copied < count; index++) {
    const status = mem.vectorShape(header.iov, index, header.count, mem.scratch);
    if (status < 0) return status;
    const address = mem.scratch[0], length = Math.min(mem.scratch[1], count - header.copied);
    const accessible = mem.admitted(address, length, 'write');
    if (accessible) {
      const copied = mem.copyFrom(address, data, header.copied, accessible);
      if (copied < 0) return copied;
      header.copied += accessible;
    }
    // A fault may follow visible prefix bytes without making that copy unit consumable.
    if (accessible < length) return -14;
  }
  return 0;
}

// Copy bytes [from, from + count) of the message's iovec into `out` (a part of the staging buffer).
function gatherData(mem, header, from, count, out) {
  let seen = 0, at = 0;
  for (let index = 0; index < header.count && at < count; index++) {
    mem.vector(header.iov, index, header.count, mem.scratch);
    const base = mem.scratch[0], length = mem.scratch[1];
    if (seen + length > from) {
      const start = Math.max(0, from - seen), take = Math.min(length - start, count - at);
      if (take > 0) { mem.copyTo(base + start, out, at, take); at += take; }
    }
    seen += length;
  }
}

// One control message into the user's msg_control, as Linux's put_cmsg: nothing but MSG_CTRUNC when there is no room for a header; a message that does not
// fit is cut to the room that is left (header and as much payload as fits), and the position moves by the aligned size, clipped to the room.
// `control` = {offset, flags}: bytes of msg_control used so far, and the flags to report.
function putControl(c, header, control, level, type, data) {
  const remaining = header.capacity - control.offset;
  if (remaining < 16) { control.flags |= MSG_CTRUNC; return 0; }
  let length = 16 + data.length;
  if (remaining < length) { control.flags |= MSG_CTRUNC; length = remaining; }
  const bytes = new Uint8Array(length), view = new DataView(bytes.buffer);
  view.setUint32(0, length, true); view.setInt32(8, level, true); view.setInt32(12, type, true);
  bytes.set(data.subarray(0, length - 16), 16);
  const status = c.task.mem.copyFrom(header.control + control.offset, bytes, 0, length);
  if (status < 0) return status;
  control.offset += Math.min(Math.ceil((16 + data.length) / 8) * 8, remaining);
  return 0;
}

function credentialBytes(creds) {
  const bytes = new Uint8Array(12), view = new DataView(bytes.buffer);
  view.setUint32(0, creds.pid, true); view.setUint32(4, creds.uid, true); view.setUint32(8, creds.gid, true);
  return bytes;
}

function receiveRights(k, c, header, rights, control, cloexec) {
  if (!rights.length) return 0;
  const mem = c.task.mem, table = c.task.process.fds;
  const remaining = header.capacity - control.offset, base = header.control + control.offset;
  const declared = Math.max(0, Math.floor((remaining - 16) / 4));
  const available = Math.max(0, (mem.va ? USER_TOP : mem.byteLimit) - base);   // syscalls on VAs (the VA limit, not the box size)
  const accessible = Math.max(0, Math.floor((available - 16) / 4));
  const fit = Math.min(rights.length, declared, accessible), fds = [];
  if (fit < rights.length) control.flags |= MSG_CTRUNC;
  if (!fit) return 0;
  const prepared = mem.prepareWrite(base, 16 + fit * 4);
  if (prepared < 0) return prepared;
  for (let index = 0; index < fit; index++) {
    const fd = table.install(rights[index], 0, cloexec);
    if (fd < 0) { control.flags |= MSG_CTRUNC; break; }
    const status = mem.putU32(base + 16 + index * 4, fd);
    if (status < 0) { table.close(fd); control.flags |= MSG_CTRUNC; break; }
    fds.push(fd);
  }
  if (fds.length) {
    const needed = 16 + fds.length * 4;
    const statuses = [k.uapi.writeScalar(mem, base, needed),
      mem.putU32(base + 8, SOL_SOCKET), mem.putU32(base + 12, SCM_RIGHTS)];
    const refused = statuses.find(status => status < 0);
    if (refused !== undefined) {
      for (const fd of fds) table.close(fd);
      return refused;
    }
    // Native alignment can advance controllen over inaccessible, untouched padding.
    control.offset += Math.min(remaining, Math.ceil(needed / 8) * 8);
  }
  return 0;
}

function receiveMessage(k, c, fields, pointer = k.uapi.pointer(c, 1), flags = c.u32(2)) {
  const description = descriptionOf(k, c);
  if (!description) return -9;
  const socket = description.file;
  if (!socket.receive) return -88;
  const header = readHeader(k, c, fields, true, pointer);
  if (typeof header === 'number') return header;
  if (socket.inet && (flags & 8192)) return -11;   // MSG_ERRQUEUE of a loopback inet socket: the error queue is empty, and the call never blocks
  const unix = !socket.inet, mem = c.task.mem;
  if (unix && !header.control) header.capacity = 0;   // a NULL msg_control has no room, whatever msg_controllen says: control data is reported as MSG_CTRUNC
  const peek = (flags & MSG_PEEK) !== 0, packet = socket.type !== 1;
  // The staging buffer limits one copy; a larger iovec is filled as far as the buffer goes (a short read on a stream, a datagram is smaller anyway).
  let data = mem.staging.subarray(0, Math.min(header.bytes, mem.staging.length));
  if (unix && packet && header.bytes > mem.staging.length && socket.messageCount > 0 && socket.message(0).length > mem.staging.length) {
    data = new Uint8Array(Math.min(header.bytes, socket.message(0).length));   // a datagram larger than the staging buffer: a buffer of its own
  }
  // SO_PASSCRED: the credentials of the first message to read; a stream read does not take messages whose credentials differ.
  const passcred = unix && socket.passcred === true && socket.messageCount > 0;
  const firstCreds = passcred ? credentialsOf(socket, 0) : null, creds = passcred ? firstCreds ?? NOBODY : null;
  if (passcred && !packet && socket.messageCount > 1) data = data.subarray(0, gluedBytes(socket, data.length));
  // Streams preview a possibly failing copy; packets dequeue before their data copy.
  const preview = !packet && !peek && !header.validData;
  let result;
  if (unix && !packet && data.length === 0 && socket.messageCount > 0 && socket.message(0).rights.length) {
    // A zero-length stream read still takes the descriptors that wait at the head of the queue and leaves the data.
    const head = socket.message(0);
    result = {count: 0, packetBytes: 0, rights: head.rights, flags: 0, address: head.address};
    if (!peek) head.rights = NO_RIGHTS;
  } else {
    result = socket.receive(data, peek || preview, true);
    if (socket.inet && result.count === 0 && result.shutdownEof && ((description.flags & OPEN.NONBLOCK) || (flags & MSG_DONTWAIT))) return -11;   // see syscalls/inet.mjs
    if (result.count < 0) {
      return result.count === -11 && !(description.flags & OPEN.NONBLOCK) && !(flags & MSG_DONTWAIT) ?
        k.socketPark(c, description, 1 | 16, false) : result.count;   // SO_RCVTIMEO
    }
    if (unix && !packet && !peek && !preview && result.count > 0 && result.count < data.length && !result.rights.length && socket.messageCount > 0 &&
      socket.message(0).rights.length && (!passcred || sameCredentials(firstCreds, credentialsOf(socket, 0)))) {
      // A stream read goes on into a later message that carries descriptors (and ends there): the descriptors arrive with the bytes that were sent with them.
      const before = result.count, more = socket.receive(data.subarray(before), false, true);
      if (more.count > 0) more.count += before; else more.count = before;
      result = more;
    }
    const copied = scatterData(mem, header, data, result.count);
    if (copied < 0) {
      if (!peek && !preview) for (const desc of result.rights) desc.release();
      if (!preview || copied !== -14) return copied;
      // Reuse the socket's existing copy-unit rule for fully copied stream messages.
      const consumed = socket.readFault(data.subarray(0, header.copied), result.count);
      if (consumed < 0) return consumed;
      result.count = consumed;
    } else if (preview) result = socket.receive(data, false, true);
  }
  const rights = result.rights, control = {offset: 0, flags: 0};
  let status = 0;
  try {
    if (creds) status = putControl(c, header, control, SOL_SOCKET, SCM_CREDENTIALS, credentialBytes(creds));
    if (status === 0) status = receiveRights(k, c, header, rights, control, (flags & MSG_CMSG_CLOEXEC) !== 0);
  } finally {
    // PEEK allocates receiver descriptors independently while the queue keeps its references.
    if (!peek) for (const desc of rights) desc.release();
  }
  if (status < 0) return status;
  let ancillary = {flags: control.flags, used: control.offset};
  if (socket.inet && (result.address?.meta || socket.proto === 6)) {   // the control messages of a loopback datagram or stream (syscalls/inet.mjs)
    ancillary = k.inetControl(c, header, ancillary, socket, result.address?.meta ?? null);
    if (typeof ancillary === 'number') return ancillary;
  }
  const messageFlags = result.flags | ancillary.flags | (flags & MSG_CMSG_CLOEXEC);
  k.uapi.writeScalar(mem, header.ptr + fields.msg_controllen, ancillary.used);
  mem.putU32(header.ptr + fields.msg_flags, messageFlags);
  // (unix datagrams): the sender of the message received, when the caller gave room for it
  { const sender = socket.type === 2 ? result.address : null; mem.pair(header.ptr + fields.msg_name, k.uapi.pair);
    const namePtr = k.uapi.pair[1] * 4294967296 + k.uapi.pair[0], room = mem.u32(header.ptr + fields.msg_namelen);
    if (sender && namePtr && room > 0) { const n = Math.min(room, sender.length); if (!mem.range(namePtr, n)) return -14; mem.copyFrom(namePtr, sender, 0, n); }
    mem.putU32(header.ptr + fields.msg_namelen, sender && namePtr ? sender.length : 0); }
  return (flags & MSG_TRUNC) && packet ? result.packetBytes : result.count;
}

// SCM_CREDENTIALS of a send, checked as Linux's scm_check_creds does for a process without capabilities: the pid, uid and gid must be the caller's own.
function checkedCredentials(k, c, at, length) {
  const mem = c.task.mem;
  if (length !== 16 + 12) return -22;
  const pid = mem.i32(at + 16), uid = mem.u32(at + 20), gid = mem.u32(at + 24);
  if (uid === 0xffffffff || gid === 0xffffffff) return -22;
  if (pid !== c.task.process.pid || uid !== k.uid || gid !== k.gid) return -1;
  return {pid, uid, gid};
}

function sendMessage(k, c, fields, pointer = k.uapi.pointer(c, 1), flags = c.u32(2),
  allowPark = true, prepared = null) {
  const description = descriptionOf(k, c);
  if (!description) return -9;
  const socket = description.file;
  if (!socket.send) return -88;
  const header = prepared ?? readHeader(k, c, fields, false, pointer);
  if (typeof header === 'number') return header;
  const mem = c.task.mem, rights = [];
  let creds = null;
  for (let at = header.control; at < header.control + header.capacity;) {
    if (at + 16 > header.control + header.capacity) return -22;
    mem.pair(at, k.uapi.pair);
    const length = k.uapi.pair[1] * 4294967296 + k.uapi.pair[0];
    if (length < 16 || at + length > header.control + header.capacity) return -22;
    if (mem.i32(at + 8) === SOL_SOCKET) {
      const type = mem.i32(at + 12);
      if (type === SCM_RIGHTS) {
        for (let word = at + 16; word + 4 <= at + length; word += 4) {
          const desc = c.task.process.fds.get(mem.i32(word));
          if (!desc) return -9;
          rights.push(desc);
        }
      } else if (type === SCM_CREDENTIALS && !socket.inet) {
        creds = checkedCredentials(k, c, at, length);
        if (typeof creds === 'number') return creds;
      }
    }
    at += Math.ceil(length / 8) * 8;
  }
  const nonblocking = (description.flags & OPEN.NONBLOCK) !== 0 || (flags & MSG_DONTWAIT) !== 0;
  if (socket.type !== 1 && socket.inet && header.bytes > mem.staging.length) return -90;   // a loopback datagram is far smaller than the staging buffer
  if (socket.type !== 1 && header.bytes > MAX_PACKET) return -90;   // a unix datagram is queued whole; the socket's send buffer decides below that
  if (socket.inet) {   // a loopback inet socket: msg_name is the destination of a datagram (syscalls/inet.mjs)
    const data = mem.staging.subarray(0, Math.min(header.bytes, mem.staging.length));
    gatherData(mem, header, 0, data.length, data);
    mem.pair(pointer + fields.msg_name, k.uapi.pair);
    const namePtr = k.uapi.pair[1] * 4294967296 + k.uapi.pair[0];
    return k.inetSendMessage(c, description, data, flags, namePtr, mem.u32(pointer + fields.msg_namelen), allowPark, header.control, header.capacity);
  }
  const index = c.task.index;
  if (socket.type === 1) {
    // A stream send takes as much as fits; a blocking one goes on until everything is queued (the bytes sent so far are kept in k.progress across the
    // waits of one call). The staging buffer holds one chunk of up to 1 MiB; descriptors and credentials travel with the first.
    const total = header.bytes;
    let done = allowPark ? k.progress[index] : 0;
    const chunk = Math.min(total - done, mem.staging.length), data = mem.staging.subarray(0, chunk);
    gatherData(mem, header, done, chunk, data);
    const first = done === 0 ? rights : NO_RIGHTS, result = creds ? withCredentials(creds, () => socket.send(data, first)) : socket.send(data, first);
    if (result === -11) {
      if (nonblocking || !allowPark) { k.progress[index] = 0; return done || -11; }
      return k.socketPark(c, description, 4 | 8, true, done || -11);   // SO_SNDTIMEO (a timeout reports what has been sent)
    }
    if (result < 0) { k.progress[index] = 0; return done || result; }
    done += result;
    if (done < total && allowPark && !nonblocking) {
      k.progress[index] = done;
      return k.socketPark(c, description, 4 | 8, true, done);
    }
    if (allowPark) k.progress[index] = 0;
    return done;
  }
  // A datagram or sequenced packet is queued whole or not at all; the socket's queue limit decides what is too large.
  // a message larger than the staging buffer gets a buffer of its own for this call
  const data = header.bytes > mem.staging.length ? new Uint8Array(header.bytes) : mem.staging.subarray(0, header.bytes);
  gatherData(mem, header, 0, header.bytes, data);
  // (unix datagrams): msg_name names the destination of a datagram
  let target = null;
  if (socket.type === 2) {
    mem.pair(pointer + fields.msg_name, k.uapi.pair);
    const namePtr = k.uapi.pair[1] * 4294967296 + k.uapi.pair[0], nameLength = mem.u32(pointer + fields.msg_namelen);
    if (namePtr && nameLength) {
      const name = k.socketAddressAt(c, namePtr, nameLength); if (typeof name === 'number') return name;
      target = k.datagramTarget(name); if (typeof target === 'number') return target;
    }
  }
  const result = creds ? withCredentials(creds, () => target ? socket.sendTo(target, data, rights) : socket.send(data, rights)) :
    target ? socket.sendTo(target, data, rights) : socket.send(data, rights);
  return result === -11 && allowPark && !nonblocking ? k.socketPark(c, description, 4 | 8, true) : result;   // SO_SNDTIMEO
}

// sendmmsg(2) on a loopback inet socket, as syscalls/inet.mjs needs it.
function sendBatchInet(k, c, fields, refuse, count, pointer, flags) {
  const mem = c.task.mem;
  if (flags & ~(64 | 16384)) return refuse('sendmmsg.flags');
  let completed = 0;
  for (let index = 0; index < count; index++) {
    const at = pointer + index * 64;
    const header = readHeader(k, c, fields, false, at);
    if (typeof header === 'number') return completed || header;
    if (header.capacity) {
      const status = refuse('sendmmsg.ancillary');
      return completed || status;
    }
    // Reuse the privately parsed header; do not rewrite syscall arguments or re-read it.
    const result = sendMessage(k, c, fields, at, flags, false, header);
    if (result < 0) return completed || result;
    // Sending commits before the user length copy; a refused copy retains that packet.
    const stored = mem.putU32(at + 56, result);
    if (stored < 0) return completed || stored;
    completed++;
  }
  return completed;
}

// sendmmsg(2): sendMessage for each entry of the vector, in order. A blocking call waits for every entry (the entries already sent are counted in
// `batchDone` across the retries of one call); an error after at least one entry reports the count.
function sendBatch(k, c, fields, refuse, batchDone) {
  // Descriptor admission precedes even the zero-count return.
  const description = descriptionOf(k, c);
  if (!description) return -9;
  const socket = description.file;
  if (typeof socket.send !== 'function') return -88;
  const count = Math.min(c.u32(2), 1024);
  if (!count) return 0;
  const pointer = k.uapi.pointer(c, 1), flags = c.u32(3), mem = c.task.mem;
  if (pointer <= 0 || !mem.range(pointer, 56)) return -14;
  if (socket.inet === true) return sendBatchInet(k, c, fields, refuse, count, pointer, flags);   // loopback inet sockets (syscalls/inet.mjs) take addressed, blocking sends and need no peer
  const index = c.task.index;
  let done = k.resuming === index ? batchDone[index] : 0;
  for (; done < count; done++) {
    const at = pointer + done * 64;
    const header = readHeader(k, c, fields, false, at);
    if (typeof header === 'number') return done || header;
    // Reuse the privately parsed header; do not rewrite syscall arguments or re-read it.
    const result = sendMessage(k, c, fields, at, flags, true, header);
    if (result === CONTROL.PARKED) { batchDone[index] = done; return result; }
    if (result < 0) return done || result;
    // Sending commits before the user length copy; a refused copy retains that packet.
    const stored = mem.putU32(at + 56, result);
    if (stored < 0) return done || stored;
  }
  return done;
}

// recvmmsg(2): receiveMessage for each entry of the vector. A blocking call waits for every entry (MSG_WAITFORONE: only for the first); the
// entries already filled are counted in k.progress across the retries of one call. A timeout is looked at after each entry that arrived, as Linux does
// (a wait for an entry that is not there does not end by it).
function receiveBatch(k, c, fields, deadlines) {
  const description = descriptionOf(k, c);
  if (!description) return -9;
  const socket = description.file;
  if (typeof socket.receive !== 'function') return -88;
  const mem = c.task.mem, pointer = k.uapi.pointer(c, 1), count = Math.min(c.u32(2), 1024), flags = c.u32(3), stampPtr = k.uapi.pointer(c, 4);
  let span = -1;
  if (stampPtr) {
    if (!mem.range(stampPtr, 16)) return -14;
    mem.pair(stampPtr, k.uapi.pair); const sec = k.uapi.pair[1] * 4294967296 + k.uapi.pair[0], negative = k.uapi.pair[1] >= 0x80000000;
    mem.pair(stampPtr + 8, k.uapi.pair); const nsec = k.uapi.pair[1] * 4294967296 + k.uapi.pair[0], badNsec = k.uapi.pair[1] >= 0x80000000;
    if (negative || badNsec || nsec >= 1000000000) return -22;
    span = sec * 1e9 + nsec;
  }
  if (!count) return 0;
  if (pointer <= 0 || !mem.range(pointer, count * 64)) return -14;
  const index = c.task.index;
  let done = k.progress[index];
  if (span >= 0 && k.resuming !== index) deadlines[index] = k.clock.monotonicNs() + span;
  for (; done < count; done++) {
    const at = pointer + done * 64;
    const entryFlags = (done > 0 && (flags & MSG_WAITFORONE)) ? flags | MSG_DONTWAIT : flags;
    k.progress[index] = done;
    const result = receiveMessage(k, c, fields, at, entryFlags & ~MSG_WAITFORONE);
    if (result === CONTROL.PARKED) return result;
    if (result < 0) { k.progress[index] = 0; return done || result; }
    const stored = mem.putU32(at + 56, result);
    if (stored < 0) { k.progress[index] = 0; return done || stored; }
    if (span >= 0 && k.clock.monotonicNs() >= deadlines[index]) { done++; break; }
  }
  k.progress[index] = 0;
  if (span >= 0 && done > 0) {   // the time that is left, never negative, goes back to the caller's timespec
    const left = Math.max(0, deadlines[index] - k.clock.monotonicNs());
    k.uapi.writeScalar(mem, stampPtr, Math.floor(left / 1e9)); k.uapi.writeScalar(mem, stampPtr + 8, Math.floor(left % 1e9));
  }
  return done;
}

export function registerMessages(k, put) {
  const fields = Object.fromEntries(TABLES.msghdr.fields.map(field => [field[0], field[1]]));
  installCredentialStamps(() => k.tree.caller?.process ?? null, {uid: k.uid, gid: k.gid});
  const batchDone = new Int32Array(1024), batchEnd = new Float64Array(1024);
  put(46, call => sendMessage(k, call, fields));
  put(47, call => receiveMessage(k, call, fields));
  const reported = new Set();
  const refuse = feature => {
    if (!reported.has(feature)) {
      reported.add(feature);
      k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', feature});
      k.ports.events?.log?.('warning', feature + ' is unimplemented');
    }
    return -38;
  };
  put(307, call => sendBatch(k, call, fields, refuse, batchDone));
  put(299, call => receiveBatch(k, call, fields, batchEnd));
}
