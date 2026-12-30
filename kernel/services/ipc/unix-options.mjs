// Socket options of AF_UNIX sockets (services/ipc/unix.mjs): pure functions of the socket and the option bytes, as sock_setsockopt / sock_getsockopt treat them
// for a socket that has no protocol options of its own: which SOL_SOCKET option exists, its default, its range, how a short buffer is read, and the errno of
// each refusal (EOPNOTSUPP for any other level, ENOPROTOOPT for an unknown or read-only name). Memory access stays in syscalls/ipc.mjs.
import {WMEM_MAX, RMEM_MAX, MIN_SNDBUF, MIN_RCVBUF, NO_CRED} from './unix.mjs';

const SOL_SOCKET = 1;
export const TIMEOUT_OPTIONS = {20: 'rcvTimeoNs', 21: 'sndTimeoNs', 66: 'rcvTimeoNs', 67: 'sndTimeoNs'};   // SO_RCVTIMEO / SO_SNDTIMEO (old and 64-bit names)
const BOOLEANS = new Set([2, 5, 6, 9, 10, 11, 34]);   // REUSEADDR DONTROUTE BROADCAST KEEPALIVE OOBINLINE NO_CHECK PASSSEC
const STAMPS = new Set([29, 35]);                      // TIMESTAMP TIMESTAMPNS (kept, the stamp itself is a message-layer matter)
const int32 = (bytes, at = 0) => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getInt32(0, true);
const uint32 = (bytes, at = 0) => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true);
const intBytes = value => { const out = new Uint8Array(4); new DataView(out.buffer).setInt32(0, value, true); return out; };

// struct timeval (16 bytes) -> nanoseconds as the socket stores them: 0 = wait forever, -1 = a negative timeout (never waits), otherwise rounded up to a millisecond
// (Linux counts in jiffies of 1 ms). -> the value, or a negative errno
export function timeoutFrom(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, 16);
  const seconds = Number(view.getBigInt64(0, true)), micros = Number(view.getBigInt64(8, true));
  if (micros < 0 || micros >= 1000000) return -33;
  if (seconds < 0) return -1;
  return seconds * 1e9 + Math.ceil(micros / 1000) * 1e6;
}
export function timeoutBytes(ns) {
  const out = new Uint8Array(16), view = new DataView(out.buffer), value = Math.max(0, ns ?? 0), seconds = Math.floor(value / 1e9);
  view.setBigInt64(0, BigInt(seconds), true); view.setBigInt64(8, BigInt(Math.floor((value - seconds * 1e9) / 1000)), true);
  return out;
}

// -> 0 or a negative errno. `bytes` holds at least `length` bytes (padded).
export function setOption(f, level, name, bytes, length) {
  if (level !== SOL_SOCKET) return -95;
  if (name === 13) {
    if (length < 8) return -22;
    f.linger = [int32(bytes) !== 0 ? 1 : 0, int32(bytes, 4)];
    return 0;
  }
  if (name in TIMEOUT_OPTIONS) {
    if (length < 16) return -22;
    const ns = timeoutFrom(bytes);
    if (ns === -33) return ns;
    f[TIMEOUT_OPTIONS[name]] = ns;
    return 0;
  }
  if (length < 4) return -22;
  const v = int32(bytes);
  if (BOOLEANS.has(name) || STAMPS.has(name)) { f.opts.set(name, v ? 1 : 0); return 0; }
  switch (name) {
    case 15: return v ? -95 : 0;              // SO_REUSEPORT is for inet sockets: asking for it is EOPNOTSUPP, switching it off is fine
    case 16: f.passcred = v !== 0; return 0;
    case 7: f.sndBuf = Math.max(Math.min(uint32(bytes), WMEM_MAX) * 2, MIN_SNDBUF); f.wake(); return 0;   // a larger send buffer lets a blocked sender go on
    case 8: f.rcvBuf = Math.max(Math.min(uint32(bytes), RMEM_MAX) * 2, MIN_RCVBUF); return 0;
    case 32: case 33: case 36: return -1;     // SO_SNDBUFFORCE / SO_RCVBUFFORCE / SO_MARK need CAP_NET_ADMIN
    case 12: if (v < 0 || v > 6) return -1; f.priority = v; return 0;
    case 18: f.lowat = v >= 2147483647 ? 2147483647 : v > 0 ? v : 1; return 0;
    case 46: if (v < 0) return -22; f.opts.set(name, v); return 0;
    case 42: return 0;                        // SO_PEEK_OFF
    default: return -92;
  }
}

// -> {bytes} (limited to `capacity`) or a negative errno. The caller writes the bytes and their count.
export function getOption(f, level, name, capacity) {
  if (level !== SOL_SOCKET) return -95;
  const cut = out => ({bytes: out.subarray(0, Math.max(0, Math.min(out.length, capacity)))});
  const int = value => cut(intBytes(value));
  if (BOOLEANS.has(name) || STAMPS.has(name)) return int(f.opts.get(name) ?? 0);
  switch (name) {
    case 3: return int(f.type);
    case 38: return int(0);
    case 39: return int(1);
    case 30: return int(f.state === 'listen' ? 1 : 0);
    case 4: { const e = f.error; f.error = 0; return int(e); }
    case 7: return int(f.sndBuf);
    case 8: return int(f.rcvBuf);
    case 15: return int(0);
    case 16: return int(+f.passcred);
    case 18: return int(f.lowat);
    case 19: return int(1);
    case 12: return int(f.priority);
    case 36: return int(0);
    case 42: return int(-1);
    case 46: return int(f.opts.get(name) ?? 0);
    case 13: { const out = new Uint8Array(8), view = new DataView(out.buffer); view.setInt32(0, f.linger[0], true); view.setInt32(4, f.linger[1], true); return cut(out); }
    case 17: {
      const out = new Uint8Array(12), view = new DataView(out.buffer), cred = f.peerCred ?? NO_CRED;
      view.setUint32(0, cred.pid >>> 0, true); view.setUint32(4, cred.uid >>> 0, true); view.setUint32(8, cred.gid >>> 0, true);
      return cut(out);
    }
    case 20: case 21: case 66: case 67: return cut(timeoutBytes(f[TIMEOUT_OPTIONS[name]]));
    default: return -92;
  }
}
