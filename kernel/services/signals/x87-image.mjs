// the x87 part of an FXSAVE-format image (bytes 0..4 and 32..159) from and to the chain's CPU
// state, the same bytes the engine's FXSAVE writes and its FXRSTOR reads.
// The engine runs x87 in double precision, not in 80 bits: each register is a double in the low 8 bytes of its 16-byte slot (cpuState.x87), slot
// order is physical (ST(i) is slot (TOP + i) & 7). The status word is kept as separate flag bytes after RFLAGS (cpuState.flags + 32..47):
// only IE, C0..C3 and TOP; the other exception flags are not kept, and FOP, FIP and FDP are not kept at all (the image holds zeros there).
// FCW is the 16-bit cell cpuState.fcw, the abridged tag byte the cell cpuState.ftw.
export const TOP_AT = 24, SW_AT = 28;   // after the lazy flags: the register that is ST(0); the status word without TOP
export const X87_IE = 32, X87_C0 = 40, X87_C1 = 41, X87_C2 = 42, X87_TOP = 43, X87_C3 = 46, INITIAL_FCW = 0x037f;
const MASK64 = (1n << 64n) - 1n;

export function x87LayoutAt(cfg) {
  const ok = (at, size) => Number.isSafeInteger(at) && at >= 0 && at + size <= cfg.size;
  if (!ok(cfg.x87, 128) || !ok(cfg.fcw, 2) || !ok(cfg.ftw, 1) || !ok(cfg.flags, 48)) throw new TypeError('UNBOUND_X87_LAYOUT: the CPU state declares no x87 registers, control word, tag byte or flag bytes');
  return cfg;
}
const leadingZeros = value => { let count = 0; for (let bit = 1n << 63n; !(value & bit); bit >>= 1n) count++; return count; };   // value != 0, below 2^64
// Rounds away the `count` low bits of `value` to nearest even.
const rounded = (value, count) => {
  const c = BigInt(count), kept = value >> c, dropped = value & ((1n << c) - 1n), half = 1n << (c - 1n);
  return kept + (dropped > half || (dropped === half && (kept & 1n)) ? 1n : 0n);
};
// A double's 80-bit image, exact: [significand with its integer bit explicit, sign and biased exponent]. Denormal doubles are normalised;
// a NaN is made quiet.
export function extendedFromDouble(bits) {
  const sign = Number(bits >> 63n) << 15, exponent = Number((bits >> 52n) & 0x7ffn), fraction = bits & ((1n << 52n) - 1n);
  if (exponent === 0x7ff) return [(1n << 63n) | (fraction ? 1n << 62n : 0n) | (fraction << 11n), sign | 0x7fff];
  if (exponent !== 0) return [(1n << 63n) | (fraction << 11n), sign | (exponent + 15360)];
  if (!fraction) return [0n, sign];
  const shift = leadingZeros(fraction);
  return [fraction << BigInt(shift), sign | (15372 - shift)];
}
// An 80-bit image as a double, rounded to nearest even once, into the denormal range as well; an all-ones exponent is infinity when the
// fraction (the integer bit ignored) is zero, else a quiet NaN with the high payload bits.
export function doubleFromExtended(significand, signExponent) {
  const sign = BigInt(signExponent >> 15) << 63n, biased = signExponent & 0x7fff, infinity = sign | 0x7ff0000000000000n;
  if (biased === 0x7fff) { const fraction = (significand << 1n) & MASK64; return fraction ? sign | 0x7ff8000000000000n | (fraction >> 12n) : infinity; }
  if (!significand) return sign;
  const shift = leadingZeros(significand), value = (significand << BigInt(shift)) & MASK64, exponent = Math.max(biased, 1) - 16383 - shift;
  if (exponent > 1023) return infinity;
  if (exponent >= -1022) return sign | ((BigInt(exponent + 1022) << 52n) + rounded(value, 11));
  return sign | rounded(value, -1011 - exponent);
}

// FCW, FSW, the abridged tag byte and the eight registers (ST(0) first) into the image at `fp`; the bytes after each register's 10 are zero.
export function saveX87(mem, base, cfg, fp, frame = mem) {   // `frame` holds the image (a translated space's frame handle)
  const view = mem.view, fview = frame.view, top = view.getUint32(base + cfg.flags + TOP_AT, true) & 7;
  fview.setUint16(fp, view.getUint16(base + cfg.fcw, true), true);
  fview.setUint16(fp + 2, top << 11 | view.getUint32(base + cfg.flags + SW_AT, true) & 0x47ff, true);
  frame.bytes[fp + 4] = mem.bytes[base + cfg.ftw];
  for (let i = 0; i < 8; i++) {
    const [significand, signExponent] = extendedFromDouble(view.getBigUint64(base + cfg.x87 + ((top + i) & 7) * 16, true)), at = fp + 32 + 16 * i;
    fview.setBigUint64(at, significand, true); fview.setUint16(at + 8, signExponent, true); frame.bytes.fill(0, at + 10, at + 16);
  }
}
// The image at `fp` into the CPU state (FXRSTOR's x87 part): FCW; TOP, C0..C3 and IE from FSW; the tag byte; each register converted to a
// double in its slot's low 8 bytes (the high 8 bytes are left as they are).
export function loadX87(mem, base, cfg, fp, frame = mem) {   // as saveX87
  const view = mem.view, fview = frame.view, fsw = fview.getUint16(fp + 2, true), top = (fsw >> 11) & 7, flags = base + cfg.flags;
  view.setUint16(base + cfg.fcw, fview.getUint16(fp, true), true);
  view.setUint32(flags + TOP_AT, top, true); view.setUint32(flags + SW_AT, fsw & 0x47ff, true);
  mem.bytes[base + cfg.ftw] = frame.bytes[fp + 4];
  for (let i = 0; i < 8; i++) {
    const at = fp + 32 + 16 * i;
    view.setBigUint64(base + cfg.x87 + ((top + i) & 7) * 16, doubleFromExtended(fview.getBigUint64(at, true), fview.getUint16(at + 8, true)), true);
  }
}
// The initial x87 state (FNINIT, and every register zero: XRSTOR's initial configuration, what Linux gives a signal handler).
export function initX87(mem, base, cfg) {
  const flags = base + cfg.flags;
  mem.view.setUint16(base + cfg.fcw, INITIAL_FCW, true); mem.bytes[base + cfg.ftw] = 0;
  mem.view.setUint32(flags + TOP_AT, 0, true); mem.view.setUint32(flags + SW_AT, 0, true);
  mem.bytes.fill(0, base + cfg.x87, base + cfg.x87 + 128);
}
// The engine keeps one rounding mode for x87 and SSE (the rounding cell: MXCSR bits 13..15 after LDMXCSR, FCW bits 10..11 after
// FLDCW). When the two control words agree, or one of them rounds to nearest, the cell takes the other's mode (MXCSR's flush-to-zero bit
// kept); when both are set and differ, MXCSR's mode (as before s27). Native x86 keeps two modes; that case stays a KNOWN-GAP.
export function roundingCell(mxcsr, fcw) {
  const sse = (mxcsr >>> 13) & 7, x87 = (fcw >>> 10) & 3;
  return (sse & 3) === 0 ? x87 | (sse & 4) : sse;
}
