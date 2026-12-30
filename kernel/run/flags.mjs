// RFLAGS in the CPU block as the compiled code keeps them: what was computed last (kind and size), its two operands, and the direction flag.
const OP = 1008, DF = 1012, A = 1016, B = 1024, KEPT = 3252;
const CF = 1, PF = 4, AF = 16, ZF = 64, SF = 128, OF = 2048, ALL = CF | PF | AF | ZF | SF | OF;
export function arithmeticFlags(op, a, b) {
  const size = 1 << (op & 3), bits = BigInt(8 * size), mask = (1n << bits) - 1n, top = bits - 1n;
  const zsp = r => { r &= mask; let p = Number(r & 255n); p ^= p >> 4; p ^= p >> 2; p ^= p >> 1; return (r ? 0 : ZF) | (r >> top & 1n ? SF : 0) | (p & 1 ? 0 : PF); };
  switch (op & ~3) {
    case 0: return Number(a & 0xffffffffn) & ALL;
    case 32: return 0;           // not handed over; only a signal's frame asks here
    case 4: { const r = (a + b) & mask; return zsp(r) | (r < (a & mask) ? CF : 0) | Number((a ^ b ^ r) & 16n) | (((a ^ r) & (b ^ r)) >> top & 1n ? OF : 0); }
    case 8: { const r = (a - b) & mask; return zsp(r) | ((a & mask) < (b & mask) ? CF : 0) | Number((a ^ b ^ r) & 16n) | (((a ^ b) & (a ^ r)) >> top & 1n ? OF : 0); }
    case 12: return zsp(a);
    case 16: return zsp(a) | Number(b & 1n) | ((a & 15n) === 0n ? AF : 0) | ((a & mask) === 1n << top ? OF : 0);
    case 20: return zsp(a) | Number(b & 1n) | ((a & 15n) === 15n ? AF : 0) | ((a & mask) === (1n << top) - 1n ? OF : 0);
    case 24: return zsp(a) | Number(b & BigInt(CF | AF | OF));
    default: { const v = new DataView(new ArrayBuffer(16)); v.setBigUint64(0, a); v.setBigUint64(8, b); const x = v.getFloat64(0), y = v.getFloat64(8); return x !== x || y !== y ? ZF | PF | CF : x < y ? CF : x === y ? ZF : 0; }
  }
}
export const engineFlagPort = Object.freeze({
  rflagsOf(cpu) { const v = cpu.mem.view, at = cpu.base; return arithmeticFlags(v.getInt32(at + OP, true), v.getBigUint64(at + A, true), v.getBigUint64(at + B, true)) | v.getInt32(at + KEPT, true) | (v.getInt32(at + DF, true) & 1) << 10 | 0x202; },
  setRflags(cpu, value) {
    const status = cpu.mem.prepareWrite(cpu.base, cpu.cfg.size); if (status < 0) return status;
    const v = cpu.mem.view, at = cpu.base;
    v.setInt32(at + OP, 0, true); v.setBigUint64(at + A, BigInt(value & ALL), true); v.setBigUint64(at + B, 0n, true); v.setInt32(at + DF, value >> 10 & 1, true); v.setInt32(at + KEPT, value & 0x244000, true);
    cpu.mem.written(cpu.base, cpu.cfg.size); return 0;
  }
});
