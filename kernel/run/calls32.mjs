// The system calls of 32-bit programs (int 0x80), brought into the form of the 64-bit ones, which is what the kernel serves. The guest's own
// thread does this: structures with other sizes are rewritten in a small area of guest memory that each thread maps for itself on first use.
// EAX is the number, EBX ECX EDX ESI EDI EBP the arguments. A call that is not here answers ENOSYS.
import {PAGE} from '../../engine/pages.mjs';
const EFAULT = -14, EINVAL = -22, ENOSYS = -38, HIGH = 4294967296;
export const SCRATCH_BYTES = 65536;
const LIST = 4096;                       // in the scratch area: structures below, lists (iovec, argv) from here on

// i386 number: [64-bit number, how each argument is taken]. u: unsigned; s: signed; p: a page number (mmap2)
const PLAIN = {
  3: [0, 'suu'], 4: [1, 'suu'], 5: [2, 'uuu'], 6: [3, 's'], 8: [85, 'uu'], 9: [86, 'uu'], 10: [87, 'u'], 12: [80, 'u'], 15: [90, 'uu'], 19: [8, 'ssu'], 20: [39, ''],
  27: [37, 'u'], 29: [34, ''], 33: [21, 'uu'], 37: [62, 'ss'], 38: [82, 'uu'], 39: [83, 'uu'], 40: [84, 'u'], 41: [32, 's'], 42: [22, 'u'], 45: [12, 'u'], 57: [109, 'ss'],
  60: [95, 'u'], 63: [33, 'ss'], 64: [110, ''], 65: [111, ''], 66: [112, ''], 83: [88, 'uu'], 85: [89, 'uuu'], 91: [11, 'uu'], 94: [91, 'su'], 96: [140, 'us'], 97: [141, 'uss'],
  118: [74, 's'], 122: [63, 'u'], 125: [10, 'uuu'], 132: [121, 's'], 133: [81, 's'], 136: [135, 'u'], 143: [73, 'su'], 144: [26, 'uuu'], 147: [124, 's'], 148: [75, 's'],
  150: [149, 'uu'], 151: [150, 'uu'], 152: [151, 'u'], 153: [152, ''], 154: [142, 'su'], 155: [143, 'su'], 156: [144, 'ssu'], 157: [145, 's'], 158: [24, ''], 159: [146, 's'], 160: [147, 's'],
  163: [25, 'uuuuu'], 168: [7, 'uus'], 172: [157, 'suuuu'], 175: [14, 'suuu'], 176: [127, 'uu'], 179: [130, 'uu'], 183: [79, 'uu'], 192: [9, 'uuuusp'], 198: [94, 'uuu'],
  199: [102, ''], 200: [104, ''], 201: [107, ''], 202: [108, ''], 203: [113, 'ss'], 204: [114, 'ss'], 205: [115, 'su'], 206: [116, 'su'], 207: [93, 'sss'], 208: [117, 'sss'], 209: [118, 'uuu'],
  210: [119, 'sss'], 211: [120, 'uuu'], 212: [92, 'uss'], 213: [105, 's'], 214: [106, 's'], 215: [122, 's'], 216: [123, 's'], 218: [27, 'uuu'], 219: [28, 'uuu'], 220: [217, 'suu'], 224: [186, ''],
  226: [188, 'uuuuu'], 227: [189, 'uuuuu'], 228: [190, 'suuuu'], 229: [191, 'uuuu'], 230: [192, 'uuuu'], 231: [193, 'suuu'], 232: [194, 'uuu'], 233: [195, 'uuu'], 234: [196, 'suu'],
  235: [197, 'uu'], 236: [198, 'uu'], 237: [199, 'su'], 238: [200, 'ss'], 239: [40, 'ssuu'], 241: [203, 'suu'], 242: [204, 'suu'], 252: [231, 's'], 254: [213, 's'], 255: [233, 'sssu'],
  256: [232, 'suss'], 258: [218, 'u'], 270: [234, 'sss'], 291: [253, ''], 292: [254, 'suu'], 293: [255, 'ss'], 295: [257, 'suuu'], 296: [258, 'suu'], 298: [260, 'susss'], 301: [263, 'suu'],
  302: [264, 'susu'], 303: [265, 'susuu'], 304: [266, 'usu'], 305: [267, 'suuu'], 306: [268, 'suu'], 307: [269, 'suu'], 318: [309, 'uuu'], 319: [281, 'sussuu'], 322: [283, 'su'], 323: [284, 'u'],
  328: [290, 'uu'], 329: [291, 'u'], 330: [292, 'ssu'], 331: [293, 'uu'], 332: [294, 'u'], 340: [302, 'suuu'], 353: [316, 'susuu'], 355: [318, 'uuu'], 356: [319, 'uu'], 359: [41, 'sss'],
  360: [53, 'sssu'], 361: [49, 'suu'], 362: [42, 'suu'], 363: [50, 'ss'], 364: [288, 'suuu'], 365: [55, 'sssuu'], 366: [54, 'sssuu'], 367: [51, 'suu'], 368: [52, 'suu'], 369: [44, 'suuuuu'],
  371: [45, 'suuuuu'], 373: [48, 'ss'], 375: [324, 'su'], 377: [326, 'susuuu'], 383: [332, 'suuuu'],
  // the calls with 64-bit times: the same structures as in the 64-bit calls
  403: [228, 'su'], 406: [229, 'su'], 407: [230, 'suuu'], 410: [287, 'su'], 411: [286, 'suuu'], 412: [280, 'suuu'], 414: [271, 'uuuuu'], 421: [128, 'uuuu'], 422: [202, 'uuuuuu'],
  424: [424, 'ssuu'], 434: [434, 'su'], 436: [436, 'uuu'], 438: [438, 'ssu'], 439: [439, 'suuu'],
};
const SOCKET = [null, 359, 361, 362, 363, 364, 367, 368, 360, 369, 371, 369, 371, 373, 366, 365, 370, 372, 364];   // socketcall's numbers

export class Calls32 {
  /// host: {submit(number, arguments) -> result, or null when the call left no result (the thread ended, or a signal handler starts), view, pages, stored(from, to), ended}
  constructor(host) { this.host = host; this.scratch = 0; }
  // ---- guest memory ----
  #room(at, bytes, bit) {
    if (at < 4096 || at + bytes > HIGH) return false;
    for (let p = Math.floor(at / 4096); p <= Math.floor((at + bytes - 1) / 4096); p++) if (!(this.host.pages.get(p) & bit)) return false;
    return true;
  }
  readable(at, bytes) { return this.#room(at, bytes, PAGE.READ); }
  writable(at, bytes) { return this.#room(at, bytes, PAGE.MAY_WRITE); }
  /// Fills `bytes` of guest memory by fill(view, at) and passes on that they changed.
  put(at, bytes, fill) { if (!this.writable(at, bytes)) return EFAULT; fill(this.host.view, at); this.host.stored(at, at + bytes); return 0; }
  area() {
    if (!this.scratch) { const at = this.host.submit(9, [0, SCRATCH_BYTES, 3, 0x22, -1, 0]); if (at === null || at < 0) return at; this.scratch = at; }
    return this.scratch;
  }
  /// The thread or the program is about to be replaced: the area goes back.
  drop() { if (this.scratch) { const at = this.scratch; this.scratch = 0; this.host.submit(11, [at, SCRATCH_BYTES]); } }

  run(number, a) {
    const plain = PLAIN[number], {host} = this;
    if (plain) return host.submit(plain[0], [...plain[1]].map((how, n) => how === 'u' ? a[n] : how === 's' ? a[n] | 0 : a[n] * 4096));
    const special = this['c' + number]; return special ? special.call(this, a) : ENOSYS;
  }
  // ---- times ----
  #time32(from, to) { const v = this.host.view; v.setBigInt64(to, BigInt(v.getInt32(from, true)), true); v.setBigInt64(to + 8, BigInt(v.getInt32(from + 4, true)), true); }
  #back32(from, to) { const v = this.host.view; return this.put(to, 8, () => { v.setInt32(to, v.getInt32(from, true), true); v.setInt32(to + 4, v.getInt32(from + 8, true), true); }); }
  /// A call with a time to read (argument `input`) and one to write (`output`) in the old 32-bit form.
  #timed(number, args, input, output, count = 1) {
    const area = this.area(); if (area === null || area < 0) return area; const to = args[output];
    if (input >= 0 && args[input]) { if (!this.readable(args[input], 8 * count)) return EFAULT; for (let n = 0; n < count; n++) this.#time32(args[input] + 8 * n, area + 16 * n); args[input] = area; }
    if (output >= 0 && to) args[output] = area + 64;
    const r = this.host.submit(number, args);
    if (output >= 0 && to && r !== null && (r === 0 || r === -4)) for (let n = 0; n < (number === 38 || number === 36 ? 2 : 1); n++) { const s = this.#back32(area + 64 + 16 * n, to + 8 * n); if (s < 0) return s; }
    return r;
  }
  c13([to]) { const t = this.host.submit(201, [0]); if (t === null || !to) return t; return this.put(to, 4, v => v.setUint32(to, t, true)) || t; }
  c78([to, zone]) { const area = this.area(); if (area < 0 || area === null) return area; if (zone) this.put(zone, 8, v => { v.setUint32(zone, 0, true); v.setUint32(zone + 4, 0, true); }); if (!to) return 0; const r = this.host.submit(96, [area, 0]); return r === 0 ? this.#back32(area, to) : r; }
  c104(a) { return this.#timed(38, [a[0] | 0, a[1], a[2]], 1, 2, 2); }
  c105(a) { return this.#timed(36, [a[0] | 0, a[1]], -1, 1); }
  c162(a) { return this.#timed(35, [a[0], a[1]], 0, 1); }
  c240(a) { const op = a[1] & 127; return op === 0 || op === 9 || op === 6 || op === 11 || op === 13 ? this.#timed(202, a.slice(), 3, -1) : this.host.submit(202, a); }
  c265(a) { return this.#timed(228, [a[0] | 0, a[1]], -1, 1); }
  c266(a) { return this.#timed(229, [a[0] | 0, a[1]], -1, 1); }
  c267(a) { return this.#timed(230, [a[0] | 0, a[1], a[2], a[3]], 2, 3); }
  c271(a) { return this.#timed(235, [a[0], a[1]], 1, -1, 2); }
  c320(a) { return this.#timed(280, [a[0] | 0, a[1], a[2], a[3]], 2, -1, 2); }
  c309(a) { return this.#timed(271, a.slice(0, 5), 2, 2); }
  c325(a) { return this.#timed(286, [a[0] | 0, a[1], a[2], a[3]], 2, 3, 2); }
  #select(a, time64) {
    const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view, args = [a[0] | 0, a[1], a[2], a[3], a[4], 0];
    if (a[4] && !time64) { if (!this.readable(a[4], 8)) return EFAULT; this.#time32(a[4], area); args[4] = area; }
    if (a[5]) { if (!this.readable(a[5], 8)) return EFAULT; v.setBigUint64(area + 32, BigInt(v.getUint32(a[5], true)), true); v.setBigUint64(area + 40, BigInt(v.getUint32(a[5] + 4, true)), true); args[5] = area + 32; }
    return this.host.submit(270, args);
  }
  c308(a) { return this.#select(a, false); }
  c413(a) { return this.#select(a, true); }
  c142(a) { const area = this.area(); if (area === null || area < 0) return area; if (a[4]) { if (!this.readable(a[4], 8)) return EFAULT; this.#time32(a[4], area); } return this.host.submit(23, [a[0] | 0, a[1], a[2], a[3], a[4] ? area : 0]); }
  // ---- files ----
  #stat(number, args, to, place) {
    const area = this.area(); if (area === null || area < 0) return area;
    const r = this.host.submit(number, args.toSpliced(place, 0, area)); if (r !== 0) return r;
    return this.put(to, 96, v => {
      const big = at => v.getBigUint64(area + at, true), low = at => v.getUint32(area + at, true);
      const [dev, ino, nlink, mode, uid, gid, rdev, size, unit, blocks] = [big(0), big(8), low(16), low(24), low(28), low(32), big(40), big(48), low(56), big(64)], times = [72, 80, 88, 96, 104, 112].map(low);
      new Uint8Array(v.buffer, to, 96).fill(0);
      v.setBigUint64(to, dev, true); v.setUint32(to + 12, Number(ino & 0xffffffffn), true); [mode, nlink, uid, gid].forEach((x, n) => v.setUint32(to + 16 + 4 * n, x, true));
      v.setBigUint64(to + 32, rdev, true); v.setBigUint64(to + 44, size, true); v.setUint32(to + 52, unit, true); v.setBigUint64(to + 56, blocks, true);
      times.forEach((x, n) => v.setUint32(to + 64 + 4 * n, x, true)); v.setBigUint64(to + 88, ino, true);
    });
  }
  c195(a) { return this.#stat(4, [a[0]], a[1], 1); }
  c196(a) { return this.#stat(6, [a[0]], a[1], 1); }
  c197(a) { return this.#stat(5, [a[0] | 0], a[1], 1); }
  c300(a) { return this.#stat(262, [a[0] | 0, a[1], a[3]], a[2], 2); }
  #statfs(number, file, to, wide) {
    const area = this.area(); if (area === null || area < 0) return area; const r = this.host.submit(number, [file, area]); if (r !== 0) return r;
    return this.put(to, wide ? 84 : 64, v => {      // type bsize blocks bfree bavail files ffree fsid[2] namelen frsize flags spare[4]
      const read = n => v.getBigUint64(area + 8 * n, true); new Uint8Array(v.buffer, to, wide ? 84 : 64).fill(0); let at = to;
      const word = x => { v.setUint32(at, Number(x & 0xffffffffn), true); at += 4; }, count = x => { if (wide) { v.setBigUint64(at, x, true); at += 8; } else word(x > 0xffffffffn ? 0xffffffffn : x); };
      word(read(0)); word(read(1)); for (let n = 2; n < 7; n++) count(read(n)); v.setBigUint64(at, read(7), true); at += 8; word(read(8)); word(read(9)); word(read(10));
    });
  }
  c99(a) { return this.#statfs(137, a[0], a[1], false); }
  c100(a) { return this.#statfs(138, a[0] | 0, a[1], false); }
  c268(a) { return a[1] !== 84 ? EINVAL : this.#statfs(137, a[0], a[2], true); }
  c269(a) { return a[1] !== 84 ? EINVAL : this.#statfs(138, a[0] | 0, a[2], true); }
  #wide(low, high) { return (high | 0) * HIGH + low; }
  c140(a) { const r = this.host.submit(8, [a[0] | 0, this.#wide(a[2], a[1]), a[4]]); if (r === null || r < 0) return r; return this.put(a[3], 8, v => v.setBigInt64(a[3], BigInt(r), true)); }
  c180(a) { return this.host.submit(17, [a[0] | 0, a[1], a[2], this.#wide(a[3], a[4])]); }
  c181(a) { return this.host.submit(18, [a[0] | 0, a[1], a[2], this.#wide(a[3], a[4])]); }
  c193(a) { return this.host.submit(76, [a[0], this.#wide(a[1], a[2])]); }
  c194(a) { return this.host.submit(77, [a[0] | 0, this.#wide(a[1], a[2])]); }
  c92(a) { return this.host.submit(76, [a[0], a[1] | 0]); }
  c93(a) { return this.host.submit(77, [a[0] | 0, a[1] | 0]); }
  c225(a) { return this.host.submit(187, [a[0] | 0, this.#wide(a[1], a[2]), a[3]]); }
  c250(a) { return this.host.submit(221, [a[0] | 0, this.#wide(a[1], a[2]), a[3], a[4]]); }
  c272(a) { return this.host.submit(221, [a[0] | 0, this.#wide(a[1], a[2]), this.#wide(a[3], a[4]), a[5]]); }
  c324(a) { return this.host.submit(285, [a[0] | 0, a[1], this.#wide(a[2], a[3]), this.#wide(a[4], a[5])]); }
  c187(a) { return a[2] ? ENOSYS : this.host.submit(40, [a[0] | 0, a[1] | 0, 0, a[3]]); }
  c54(a) { return this.host.submit(16, [a[0] | 0, a[1], a[2]]); }
  c55(a) { return this.c221(a); }
  c221(a) {
    const command = a[1], wide = command >= 12 && command <= 14 || command >= 36 && command <= 38, narrow = command >= 5 && command <= 7;
    if (!wide && !narrow) return this.host.submit(72, [a[0] | 0, command, a[2]]);
    const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view, at = a[2]; if (!this.readable(at, wide ? 24 : 16)) return EFAULT;
    v.setUint32(area, v.getUint32(at, true), true); v.setUint32(area + 4, 0, true);
    v.setBigInt64(area + 8, wide ? v.getBigInt64(at + 4, true) : BigInt(v.getInt32(at + 4, true)), true); v.setBigInt64(area + 16, wide ? v.getBigInt64(at + 12, true) : BigInt(v.getInt32(at + 8, true)), true);
    v.setInt32(area + 24, v.getInt32(at + (wide ? 20 : 12), true), true);
    const r = this.host.submit(72, [a[0] | 0, command >= 12 && command <= 14 ? command - 7 : command, area]); if (r !== 0 || command !== 12 && command !== 5 && command !== 36) return r;
    return this.put(at, wide ? 24 : 16, () => {
      v.setUint32(at, v.getUint32(area, true), true);
      if (wide) { v.setBigInt64(at + 4, v.getBigInt64(area + 8, true), true); v.setBigInt64(at + 12, v.getBigInt64(area + 16, true), true); } else { v.setInt32(at + 4, v.getInt32(area + 8, true), true); v.setInt32(at + 8, v.getInt32(area + 16, true), true); }
      v.setInt32(at + (wide ? 20 : 12), v.getInt32(area + 24, true), true);
    });
  }
  // ---- lists ----
  #iov(from, count) {
    if (count > 1024) return EINVAL; if (count && !this.readable(from, 8 * count)) return EFAULT; const v = this.host.view, to = this.scratch + LIST;
    for (let n = 0; n < count; n++) { v.setBigUint64(to + 16 * n, BigInt(v.getUint32(from + 8 * n, true)), true); v.setBigUint64(to + 16 * n + 8, BigInt(v.getUint32(from + 8 * n + 4, true)), true); }
    return to;
  }
  #vector(number, a, rest = []) { const area = this.area(); if (area === null || area < 0) return area; const list = this.#iov(a[1], a[2]); return list < 0 ? list : this.host.submit(number, [a[0] | 0, list, a[2], ...rest]); }
  c145(a) { return this.#vector(19, a); }
  c146(a) { return this.#vector(20, a); }
  c333(a) { return this.#vector(295, a, [a[3], a[4]]); }
  c334(a) { return this.#vector(296, a, [a[3], a[4]]); }
  // msghdr: name, namelen, iov, iovlen, control, controllen, flags. Control messages have a header of 12 bytes here and of 16 there.
  #message(number, a, receive) {
    const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view, from = a[1]; if (!this.readable(from, 28)) return EFAULT;
    const [name, length, iov, count, control, room] = [0, 4, 8, 12, 16, 20].map(n => v.getUint32(from + n, true)), list = this.#iov(iov, count), chunk = this.scratch + 32768, limit = 16384; if (list < 0) return list;
    const word = (n, x) => v.setBigUint64(area + 8 * n, BigInt(x), true); let used = 0;
    if (control && !receive) for (let at = 0; at + 12 <= room;) {
      if (!this.readable(control + at, 12)) return EFAULT; const size = v.getUint32(control + at, true); if (size < 12 || at + size > room || used + size + 4 > limit || !this.readable(control + at, size)) return EINVAL;
      v.setBigUint64(chunk + used, BigInt(size + 4), true); v.setBigUint64(chunk + used + 8, v.getBigUint64(control + at + 4, true), true);
      new Uint8Array(v.buffer).copyWithin(chunk + used + 16, control + at + 12, control + at + size); used += size + 4 + 7 & ~7; at += size + 3 & ~3;
    }
    if (receive && control) used = Math.min(limit, room * 2 + 16);
    word(0, name); word(1, length); word(2, list); word(3, count); word(4, control ? chunk : 0); word(5, control ? used : 0); word(6, 0);
    const r = this.host.submit(number, [a[0] | 0, area, a[2]]); if (r === null || r < 0 || !receive) return r;
    let out = 0, flags = v.getUint32(area + 48, true);
    if (control) for (let at = 0, end = v.getUint32(area + 40, true); at + 16 <= end;) {
      const size = v.getUint32(chunk + at, true), small = size - 4; if (size < 16) break; if (out + small > room) { flags |= 8; break; }
      const s = this.put(control + out, small, () => { v.setUint32(control + out, small, true); v.setBigUint64(control + out + 4, v.getBigUint64(chunk + at + 8, true), true); new Uint8Array(v.buffer).copyWithin(control + out + 12, chunk + at + 16, chunk + at + size); }); if (s < 0) return s;
      out += small + 3 & ~3; at += size + 7 & ~7;
    }
    return this.put(from, 28, () => { v.setUint32(from + 4, v.getUint32(area + 8, true), true); v.setUint32(from + 20, out, true); v.setUint32(from + 24, flags, true); }) || r;
  }
  c370(a) { return this.#message(46, a, false); }
  c372(a) { return this.#message(47, a, true); }
  c102([which, from]) { const to = SOCKET[which]; if (!to) return EINVAL; const n = [0, 3, 3, 3, 2, 3, 3, 3, 4, 4, 4, 6, 6, 2, 5, 5, 3, 3, 4][which]; if (!this.readable(from, 4 * n)) return EFAULT;
    const a = [0, 0, 0, 0, 0, 0]; for (let k = 0; k < n; k++) a[k] = this.host.view.getUint32(from + 4 * k, true); return this.run(to, a); }
  c11(a) {
    const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view; let to = area + LIST; const lists = [];
    for (const from of [a[1], a[2]]) {
      lists.push(from ? to : 0); if (!from) continue;
      for (let n = 0; ; n++) { if (!this.readable(from + 4 * n, 4)) return EFAULT; if (to + 16 > area + SCRATCH_BYTES) return -7; const p = v.getUint32(from + 4 * n, true); v.setBigUint64(to, BigInt(p), true); to += 8; if (!p) break; }
    }
    return this.host.submit(59, [a[0], ...lists]);
  }
  // ---- limits and counts ----
  c76([which, to]) { return this.c191([which, to]); }
  c191([which, to]) { const area = this.area(); if (area === null || area < 0) return area; const r = this.host.submit(97, [which, area]); if (r !== 0) return r;
    return this.put(to, 8, v => { for (let n = 0; n < 2; n++) { const x = v.getBigUint64(area + 8 * n, true); v.setUint32(to + 4 * n, x > 0xffffffffn ? 0xffffffff : Number(x), true); } }); }
  c75([which, from]) { const area = this.area(); if (area === null || area < 0) return area; if (!this.readable(from, 8)) return EFAULT; const v = this.host.view;
    for (let n = 0; n < 2; n++) { const x = v.getUint32(from + 4 * n, true); v.setBigUint64(area + 8 * n, x === 0xffffffff ? 0xffffffffffffffffn : BigInt(x), true); } return this.host.submit(160, [which, area]); }
  #usage(from, to) { return this.put(to, 72, v => { for (let n = 0; n < 18; n++) v.setUint32(to + 4 * n, v.getUint32(from + 8 * n, true), true); }); }
  c77([who, to]) { const area = this.area(); if (area === null || area < 0) return area; const r = this.host.submit(98, [who | 0, area]); return r !== 0 ? r : this.#usage(area, to); }
  c114(a) { const area = this.area(); if (area === null || area < 0) return area; const r = this.host.submit(61, [a[0] | 0, a[1], a[2], a[3] ? area : 0]); return r === null || r <= 0 || !a[3] ? r : this.#usage(area, a[3]) || r; }
  c7(a) { return this.host.submit(61, [a[0] | 0, a[1], a[2], 0]); }
  c43([to]) { const area = this.area(); if (area === null || area < 0) return area; const r = this.host.submit(100, [area]); return r === null || r < 0 || !to ? r : this.put(to, 16, v => { for (let n = 0; n < 4; n++) v.setUint32(to + 4 * n, v.getUint32(area + 8 * n, true), true); }) || r; }
  c116([to]) {        // sysinfo: the same fields, narrower; amounts of memory in units that fit
    const area = this.area(); if (area === null || area < 0) return area; const r = this.host.submit(99, [area]); if (r !== 0) return r;
    return this.put(to, 64, v => {
      const f = Array.from({length: 10}, (_, n) => v.getBigUint64(area + 8 * n, true)), count = v.getUint16(area + 80, true); let high = [v.getBigUint64(area + 88, true), v.getBigUint64(area + 96, true)], unit = BigInt(v.getUint32(area + 104, true) || 1), shift = 0n;
      if ([...f.slice(4), ...high].some(x => x > 0xffffffffn)) while (unit < 4096n) { unit <<= 1n; shift++; }
      new Uint8Array(v.buffer, to, 64).fill(0); f.forEach((x, n) => v.setUint32(to + 4 * n, Number((n >= 4 ? x >> shift : x) & 0xffffffffn), true)); v.setUint16(to + 40, count, true);
      v.setUint32(to + 44, Number(high[0] >> shift & 0xffffffffn), true); v.setUint32(to + 48, Number(high[1] >> shift & 0xffffffffn), true); v.setUint32(to + 52, Number(unit), true);
    });
  }
  // ---- threads ----
  c1([code]) { this.drop(); return this.host.submit(60, [code | 0]); }
  c2() { return this.host.submit(57, []); }
  c190() { return this.host.submit(58, []); }
  c120(a) {           // the pointer to a user_desc takes the place of the 64-bit call's base address
    let base = 0; if (a[0] & 0x80000) { const r = this.#descriptor(a[3], false); if (typeof r === 'number') return r; base = r.base; }
    return this.host.submit(56, [a[0], a[1], a[2], a[4], base]);
  }
  c311() { return 0; }        // robust mutexes: taken, but a thread that dies while it holds one wakes nobody
  c243([at]) {
    const r = this.#descriptor(at, true); if (typeof r === 'number') return r; let {entry} = r;
    if (entry === -1) { entry = [12, 13, 14].find(n => !this.host.tls(n)); if (entry === undefined) return -3; const s = this.put(at, 4, v => v.setInt32(at, entry, true)); if (s < 0) return s; }
    this.host.setTls(entry, r.base); return 0;
  }
  c244([at]) {
    if (!this.readable(at, 16)) return EFAULT; const entry = this.host.view.getInt32(at, true); if (entry < 12 || entry > 14) return EINVAL; const base = this.host.tls(entry);
    return this.put(at, 16, v => { v.setUint32(at + 4, base, true); v.setUint32(at + 8, base ? 0xfffff : 0, true); v.setUint32(at + 12, base ? 0x51 : 0x28, true); });
  }
  #descriptor(at, any) { if (!this.readable(at, 16)) return EFAULT; const v = this.host.view, entry = v.getInt32(at, true); return entry >= 12 && entry <= 14 || any && entry === -1 ? {entry, base: v.getUint32(at + 4, true)} : EINVAL; }
  // ---- signals ----
  c174(a) {
    if (a[3] !== 8) return EINVAL; const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view;
    if (a[1]) { if (!this.readable(a[1], 20)) return EFAULT; for (let n = 0; n < 3; n++) v.setBigUint64(area + 8 * n, BigInt(v.getUint32(a[1] + 4 * n, true)), true); v.setBigUint64(area + 24, v.getBigUint64(a[1] + 12, true), true); }
    const r = this.host.submit(13, [a[0] | 0, a[1] ? area : 0, a[2] ? area + 64 : 0, 8]); if (r !== 0 || !a[2]) return r;
    return this.put(a[2], 20, () => { for (let n = 0; n < 3; n++) v.setUint32(a[2] + 4 * n, v.getUint32(area + 64 + 8 * n, true), true); v.setBigUint64(a[2] + 12, v.getBigUint64(area + 88, true), true); });
  }
  c67(a) {            // the old form: handler, mask (32 signals), flags, restorer
    const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view, order = [0, 2, 3];
    if (a[1]) { if (!this.readable(a[1], 16)) return EFAULT; order.forEach((from, n) => v.setBigUint64(area + 8 * n, BigInt(v.getUint32(a[1] + 4 * from, true)), true)); v.setBigUint64(area + 24, BigInt(v.getUint32(a[1] + 4, true)), true); }
    const r = this.host.submit(13, [a[0] | 0, a[1] ? area : 0, a[2] ? area + 64 : 0, 8]); if (r !== 0 || !a[2]) return r;
    return this.put(a[2], 16, () => { order.forEach((to, n) => v.setUint32(a[2] + 4 * to, v.getUint32(area + 64 + 8 * n, true), true)); v.setUint32(a[2] + 4, v.getUint32(area + 88, true), true); });
  }
  c186([next, old]) {
    const area = this.area(); if (area === null || area < 0) return area; const v = this.host.view;
    if (next) { if (!this.readable(next, 12)) return EFAULT; v.setBigUint64(area, BigInt(v.getUint32(next, true)), true); v.setBigUint64(area + 8, BigInt(v.getUint32(next + 4, true)), true); v.setBigUint64(area + 16, BigInt(v.getUint32(next + 8, true)), true); }
    const r = this.host.submit(131, [next ? area : 0, old ? area + 32 : 0]); if (r !== 0 || !old) return r;
    return this.put(old, 12, () => { v.setUint32(old, v.getUint32(area + 32, true), true); v.setUint32(old + 4, v.getUint32(area + 40, true), true); v.setUint32(old + 8, v.getUint32(area + 48, true), true); });
  }
  c119() { return this.host.submit(15, []); }
  c173() { return this.host.submit(15, []); }
}
