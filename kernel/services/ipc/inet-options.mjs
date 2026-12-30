// Socket options of the loopback inet sockets (services/ipc/inet.mjs). Pure functions of the socket and the option bytes, as the kernel's
// sock_setsockopt / ip_setsockopt / ipv6_setsockopt / tcp_setsockopt / their getsockopt twins treat them: which option exists for which
// socket, its default, its range, how a short or an over-long buffer is read. Memory access stays in syscalls/inet.mjs.
import {AF_INET6, TCP, UDP} from './inet.mjs';

const SOL_SOCKET = 1, IPPROTO_IP = 0, IPPROTO_TCP = 6, IPPROTO_UDP = 17, IPPROTO_IPV6 = 41;
export const TIMEOUT_OPTIONS = new Set([20, 21, 66, 67]);   // SO_RCVTIMEO / SO_SNDTIMEO (old and 64-bit names): kept by the AF_UNIX handlers' storage
const RMEM_MAX = 212992, WMEM_MAX = 212992, MIN_RCVBUF = 2304, MIN_SNDBUF = 4608;
const key = (level, name) => level * 256 + name;
const int32 = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true);
const uint32 = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
const intBytes = value => { const out = new Uint8Array(4); new DataView(out.buffer).setInt32(0, value, true); return out; };

// Plain stored integers: [level, name] -> default. A boolean option reads back 0 or 1.
const BOOLEANS = new Map([
  [key(SOL_SOCKET, 5), 0], [key(SOL_SOCKET, 6), 0], [key(SOL_SOCKET, 9), 0], [key(SOL_SOCKET, 10), 0], [key(SOL_SOCKET, 11), 0], [key(SOL_SOCKET, 29), 0], [key(SOL_SOCKET, 35), 0],
  [key(IPPROTO_IP, 8), 0], [key(IPPROTO_IP, 11), 0], [key(IPPROTO_IP, 12), 0], [key(IPPROTO_IP, 13), 0], [key(IPPROTO_IP, 15), 0], [key(IPPROTO_IP, 20), 0], [key(IPPROTO_IP, 34), 1],
  [key(IPPROTO_IPV6, 19), 1], [key(IPPROTO_IPV6, 25), 0], [key(IPPROTO_IPV6, 49), 0], [key(IPPROTO_IPV6, 51), 0], [key(IPPROTO_IPV6, 66), 0], [key(IPPROTO_IPV6, 74), 0],
  [key(IPPROTO_TCP, 1), 0], [key(IPPROTO_TCP, 3), 0], [key(IPPROTO_TCP, 12), 1], [key(IPPROTO_TCP, 36), 0], [key(IPPROTO_UDP, 1), 0]
]);
// Bounded integers: [level, name] -> [default, minimum, maximum]; a value outside the range is EINVAL.
const RANGES = new Map([
  [key(IPPROTO_TCP, 4), [7200, 1, 32767]], [key(IPPROTO_TCP, 5), [75, 1, 32767]], [key(IPPROTO_TCP, 6), [9, 1, 127]], [key(IPPROTO_TCP, 7), [6, 1, 255]],
  [key(IPPROTO_TCP, 18), [0, 0, 2147483647]], [key(IPPROTO_TCP, 9), [0, 0, 2147483647]],
  [key(IPPROTO_IP, 10), [1, 0, 5]], [key(IPPROTO_IPV6, 23), [0, -1, 3]]
]);
const TCP_ONLY = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 18, 36]);

const reads = (bytes, length) => length >= 4 ? int32(bytes) : length >= 1 ? bytes[0] : 0;   // ip_setsockopt: an int, or a single byte

// -> 0 or a negative errno
export function setOption(f, level, name, bytes, length) {
  const k = key(level, name);
  if (level === SOL_SOCKET) {
    switch (name) {
      case 2: case 15: case 5: case 6: case 9: case 10: case 11: case 29: case 35: {
        if (length < 4) return -22;
        const on = int32(bytes) !== 0;
        if (name === 2) f.reuseaddr = on; else if (name === 15) f.reuseport = on; else f.opts.set(k, +on);
        return 0;
      }
      case 7: case 8: {
        if (length < 4) return -22;
        const v = Math.min(uint32(bytes), name === 7 ? WMEM_MAX : RMEM_MAX);
        if (name === 7) { f.sndBuf = Math.max(v * 2, MIN_SNDBUF); f.source.change(4); } else f.rcvBuf = Math.max(v * 2, MIN_RCVBUF);   // a larger send buffer lets a blocked sender go on
        return 0;
      }
      case 32: case 33: case 36: return -1;           // SO_SNDBUFFORCE / SO_RCVBUFFORCE / SO_MARK need CAP_NET_ADMIN
      case 12: { if (length < 4) return -22; const v = int32(bytes); if (v < 0 || v > 6) return -1; f.opts.set(k, v); return 0; }
      case 13: {
        if (length < 8) return -22;
        f.linger = [int32(bytes) !== 0 ? 1 : 0, int32(bytes.subarray(4))]; return 0;
      }
      case 16: return -95;                             // SO_PASSCRED is for AF_UNIX / netlink / bluetooth only
      case 18: { if (length < 4) return -22; const v = int32(bytes); f.opts.set(k, v <= 0 ? 1 : v); return 0; }
      case 25: return -1;                              // SO_BINDTODEVICE needs CAP_NET_RAW
      case 27: if (!f.filter) return -2; f.filter = false; return 0;   // SO_DETACH_FILTER
      case 26: {                                       // SO_ATTACH_FILTER: kept, not run; a TCP socket needs CAP_NET_ADMIN for it
        if (f.proto === TCP) return -1;
        if (length < 16) return -22;
        const count = bytes[0] | bytes[1] << 8; if (count === 0 || count > 4096) return -22;
        f.filter = true; return 0;
      }
      default: return -92;
    }
  }
  if (level === IPPROTO_IP) {
    switch (name) {
      case 1: f.opts.set(k, reads(bytes, length) & 255); return 0;
      case 2: { const v = reads(bytes, length); if (v === -1) { f.opts.delete(k); return 0; } if (v < 1 || v > 255) return -22; f.opts.set(k, v); return 0; }
      case 33: { const v = reads(bytes, length); if (v === -1) { f.opts.delete(k); return 0; } if (v < 0 || v > 255) return -22; f.opts.set(k, v); return 0; }
      case 34: f.opts.set(k, reads(bytes, length) ? 1 : 0); return 0;
      case 35: return length < 8 || bytes[0] < 224 || bytes[0] > 239 ? -22 : -99;   // IP_ADD_MEMBERSHIP: the group must be multicast; there is no multicast interface
      case 23: return -1;
      default: break;
    }
  }
  if (level === IPPROTO_IPV6) {
    if (f.family !== AF_INET6) return -92;
    switch (name) {
      case 26: if (length < 4) return -22; if (f.bound || f.proto === TCP && f.tcp !== 'closed') return -22; f.v6only = int32(bytes) !== 0; return 0;
      case 16: case 18: { if (length < 4) return -22; const v = int32(bytes); if (v < -1 || v > 255) return -22; if (v === -1) f.opts.delete(k); else f.opts.set(k, v); return 0; }
      case 67: { if (length < 4) return -22; const v = int32(bytes); if (v < -1 || v > 255) return -22; f.opts.set(k, v === -1 ? 0 : v); return 0; }
      default: break;
    }
  }
  if (level === IPPROTO_TCP) {
    if (f.proto !== TCP) return -92;
    switch (name) {
      case 2: { if (length < 4) return -22; const v = int32(bytes); if (v !== 0 && (v < 88 || v > 65535)) return -22; f.opts.set(k, v); return 0; }
      case 8: { if (length < 4) return -22; const v = int32(bytes); f.opts.set(k, v < 0 ? -1 : v > 120 ? 0 : v); return 0; }
      case 9: { if (length < 4) return -22; const v = int32(bytes); f.opts.set(k, v < 0 ? 0 : Math.min(v, 255)); return 0; }
      case 10: { if (length < 4) return -22; const v = int32(bytes); if (v < 0) return -22; if (v === 0) { if (f.tcp === 'connected') return -22; f.opts.set(k, 0); return 0; } f.opts.set(k, Math.max(v, 1152)); return 0; }
      case 13: {
        const text = new TextDecoder().decode(bytes.slice(0, Math.min(length, 16))).replace(/\0.*$/s, '');
        if (text !== 'reno' && text !== 'cubic') return -2;
        f.opts.set(k, text); return 0;
      }
      case 18: { if (length < 4) return -22; const v = int32(bytes); if (v < 0) return -22; f.opts.set(k, v); return 0; }
      case 3: { if (length < 4) return -22; const on = int32(bytes) !== 0; f.opts.set(k, on ? 1 : 0); if (!on && f.corked) f.flushCork(); return 0; }
      case 11: return -92;
      default: break;
    }
  }
  if (level === IPPROTO_UDP && f.proto !== UDP) return -92;
  if (BOOLEANS.has(k)) {
    if (level === IPPROTO_IPV6 && f.family !== AF_INET6) return -92;
    if (level === IPPROTO_IP || level === IPPROTO_IPV6) { f.opts.set(k, reads(bytes, length) ? 1 : 0); return 0; }
    if (level === IPPROTO_TCP && f.proto !== TCP) return -92;
    if (length < 4) return -22;
    f.opts.set(k, int32(bytes) !== 0 ? 1 : 0); return 0;
  }
  if (RANGES.has(k)) {
    if (length < 4) return -22;
    const [, low, high] = RANGES.get(k), v = int32(bytes);
    if (v < low || v > high) return -22;
    f.opts.set(k, v); return 0;
  }
  return -92;
}

// -> {bytes} (already limited to `capacity`) or a negative errno. The caller writes the bytes and their count.
export function getOption(f, level, name, capacity) {
  const k = key(level, name);
  // a level this socket does not speak is answered by ip_getsockopt with EOPNOTSUPP (setsockopt: ENOPROTOOPT); an unknown name of a known level is ENOPROTOOPT
  if (!(level === SOL_SOCKET || level === IPPROTO_IP || level === IPPROTO_TCP && f.proto === TCP || level === IPPROTO_UDP && f.proto === UDP || level === IPPROTO_IPV6 && f.family === AF_INET6)) return -95;
  const intOut = value => {
    if (capacity < 4 && capacity > 0 && level === IPPROTO_IP && value >= 0 && value <= 255) return {bytes: Uint8Array.of(value)};
    return {bytes: intBytes(value).subarray(0, Math.min(4, capacity))};
  };
  if (level === SOL_SOCKET) {
    switch (name) {
      case 2: return intOut(+f.reuseaddr);
      case 15: return intOut(+f.reuseport);
      case 3: return intOut(f.type);
      case 38: return intOut(f.proto);
      case 39: return intOut(f.family);
      case 30: return intOut(+(f.proto === TCP && f.tcp === 'listen'));
      case 4: { const e = f.error; f.error = 0; return intOut(e); }
      case 7: return intOut(f.sndBuf || (f.proto === TCP ? (f.tcp === 'connected' ? 262144 : 16384) : 212992));   // a connected TCP socket's buffer has grown (to what one connection can hold here)
      case 8: return intOut(f.rcvBuf || (f.proto === TCP ? 131072 : 212992));
      case 13: { const out = new Uint8Array(8), v = new DataView(out.buffer), [on, seconds] = f.linger ?? [0, 0]; v.setInt32(0, on, true); v.setInt32(4, seconds, true); return {bytes: out.subarray(0, Math.min(8, capacity))}; }
      case 16: return -95;
      case 18: return intOut(f.opts.get(k) ?? 1);
      case 19: return intOut(1);
      case 12: return intOut(f.opts.get(k) ?? 0);
      case 5: case 6: case 9: case 10: case 11: case 29: case 35: return intOut(f.opts.get(k) ?? 0);
      default: return -92;
    }
  }
  if (level === IPPROTO_IP) {
    switch (name) {
      case 1: return intOut(f.opts.get(k) ?? 0);
      case 2: return intOut(f.opts.get(k) ?? 64);
      case 33: return intOut(f.opts.get(k) ?? 1);
      default: break;
    }
  }
  if (level === IPPROTO_IPV6) {
    if (f.family !== AF_INET6) return -92;
    switch (name) {
      case 26: return intOut(+f.v6only);
      case 16: return intOut(f.opts.get(k) ?? 64);
      case 18: return intOut(f.opts.get(k) ?? 1);
      case 67: return intOut(f.opts.get(k) ?? 0);
      default: break;
    }
  }
  if (level === IPPROTO_TCP) {
    if (f.proto !== TCP) return -92;
    switch (name) {
      case 2: return intOut(f.tcp === 'connected' ? f.opts.get(k) || 65483 : 536);
      case 8: { const v = f.opts.get(k) ?? 0; return intOut(v < 0 ? -1 : v || 60); }
      case 10: return intOut(f.opts.get(k) ?? 0);
      case 13: { const out = new Uint8Array(16); out.set(new TextEncoder().encode(f.opts.get(k) ?? 'cubic')); return {bytes: out.subarray(0, Math.min(16, capacity))}; }
      case 11: {   // struct tcp_info (296 bytes in recent kernels): the state, the retransmission timer, the segment sizes and the congestion window
        const out = new Uint8Array(296), v = new DataView(out.buffer);
        out[0] = f.tcp === 'connected' ? (f.peerFin() ? 8 : 1) : f.tcp === 'listen' ? 10 : f.tcp === 'connecting' ? 2 : 7;
        v.setUint32(8, 200000, true); v.setUint32(12, 40000, true); v.setUint32(16, 65483, true); v.setUint32(20, 65483, true);
        v.setUint32(60, 65535, true); v.setUint32(64, 65535, true); v.setUint32(68, 50, true); v.setUint32(72, 25, true); v.setUint32(76, 2147483647, true);
        v.setUint32(80, 10, true); v.setUint32(84, 65483, true); v.setUint32(88, 3, true);
        return {bytes: out.subarray(0, Math.min(296, Math.max(capacity, 0)))};
      }
      default: break;
    }
  }
  if (BOOLEANS.has(k) || RANGES.has(k)) {
    if (level === IPPROTO_IPV6 && f.family !== AF_INET6) return -92;
    if (level === IPPROTO_TCP && f.proto !== TCP) return -92;
    if (level === IPPROTO_UDP && f.proto !== UDP) return -92;
    return intOut(f.opts.get(k) ?? (BOOLEANS.has(k) ? BOOLEANS.get(k) : RANGES.get(k)[0]));
  }
  return -92;
}
