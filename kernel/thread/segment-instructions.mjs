// the instructions that change a segment register, run by the kernel at the miss that starts with one
// (the compiler ends every block before them and never starts one with them; `isSegmentInstruction` is its byte rule). The kernel then
// knows each thread's code segment, so the mode of the next unit, at every switch.
// Forms: far RET (cb, ca iw), IRET (cf), far JMP / CALL through memory (ff /5, ff /3) or direct (ea, 9a; 32-bit mode only), MOV to ES SS DS
// FS GS (8e /0 /2 /3 /4 /5), POP ES SS DS (07 17 1f; 32-bit mode only), POP FS GS (0f a1, 0f a9).
// The descriptor table is Linux's user GDT: 0x23 (index 4) 32-bit code, 0x2b (index 5) data, 0x33 (index 6) 64-bit code, all with base 0;
// no LDT. A selector Linux rejects raises #GP (SIGSEGV, SI_KERNEL, the error code the selector without its RPL); one Linux could accept
// that this kernel does not model (the TLS entries 12..14 of set_thread_area, the per-CPU entry 15, a null FS or GS in 64-bit mode, 16-bit
// addressing) is a typed refusal, never a guess. Everything is read and checked before anything changes, so a fault leaves the thread at
// the instruction. A far RET reads the CS slot first (tests/guest/farfault.c, on an Intel processor: an unmapped stack faults at RSP + width).
// The thread's selectors: es_idx cs_idx ss_idx ds_idx gs_idx fs_idx at 960..971 of the CPU state, the cached bases at 976..991
// (u32) and gs 992, fs 1000 (u64, the descriptor's gsBase and fsBase).
export const SELECTOR_AT = Object.freeze({es: 960, cs: 962, ss: 964, ds: 966, gs: 968, fs: 970});
const BASE_AT = Object.freeze({es: 976, cs: 980, ss: 984, ds: 988, gs: 992, fs: 1000});
// The three descriptors that set_thread_area fills (GDT entries 12, 13, 14): their base addresses, in the CPU block; 0 = empty.
export const TLS_AT = 3256;
const tlsBase = (cpu, selector) => { const n = (selector >> 3) - 12; return selector & 4 || n < 0 || n > 2 ? 0 : cpu.view.getUint32(cpu.base + TLS_AT + 4 * n, true); };
export const CS32 = 0x23, CS64 = 0x33, USER_DS = 0x2b;
const SEGMENT_OF_REG = ['es', null, 'ss', 'ds', 'fs', 'gs'];
const LEGACY = new Set([0x66, 0x67, 0xf0, 0xf2, 0xf3, 0x2e, 0x36, 0x3e, 0x26, 0x64, 0x65]);
const PREFIX_SEGMENT = new Map([[0x26, 'es'], [0x2e, 'cs'], [0x36, 'ss'], [0x3e, 'ds'], [0x64, 'fs'], [0x65, 'gs']]);
const M64 = (1n << 64n) - 1n, M32 = 0xffffffffn;

export class SegmentInstructionRefusal extends Error {
  constructor(code, message, detail = {}) { super(message); this.name = 'SegmentInstructionRefusal'; this.code = code; Object.assign(this, detail); }
}
const refuse = (code, message, detail) => { throw new SegmentInstructionRefusal(code, message, detail); };

export const selectorOf = (cpu, segment) => cpu.view.getUint16(cpu.base + SELECTOR_AT[segment], true);
export function setSelector(cpu, segment, value) {
  cpu.view.setUint16(cpu.base + SELECTOR_AT[segment], value, true);
  if (segment === 'fs' || segment === 'gs') cpu.view.setBigUint64(cpu.base + BASE_AT[segment], BigInt(tlsBase(cpu, value)), true);
  else cpu.view.setUint32(cpu.base + BASE_AT[segment], 0, true);
}
// A new 32-bit thread has its parent's three descriptors; the one its GS names gets the base that clone was given.
export function inheritTls(parent, child, base) {
  for (let n = 0; n < 3; n++) child.view.setUint32(child.base + TLS_AT + 4 * n, parent.view.getUint32(parent.base + TLS_AT + 4 * n, true), true);
  if (base === null) return;
  const gs = selectorOf(child, 'gs'), n = (gs >> 3) - 12; child.view.setUint32(child.base + TLS_AT + 4 * (n >= 0 && n < 3 ? n : 0), base, true);
  setSelector(child, 'gs', gs);
}
// The thread's mode: 32 while its code segment is 0x23, 64 otherwise.
export const threadMode = cpu => (selectorOf(cpu, 'cs') === CS32 ? 32 : 64);
// The selectors of a new thread of a 64-bit (Linux: CS 0x33, SS 0x2b, the others null) or a 32-bit image (CS 0x23, DS ES SS 0x2b).
export function placeInitialSelectors(cpu, mode32) {
  for (const segment of ['es', 'ds', 'fs', 'gs']) setSelector(cpu, segment, mode32 && (segment === 'es' || segment === 'ds') ? USER_DS : 0);
  cpu.view.setUint16(cpu.base + SELECTOR_AT.cs, mode32 ? CS32 : CS64, true); cpu.view.setUint32(cpu.base + BASE_AT.cs, 0, true);
  cpu.view.setUint16(cpu.base + SELECTOR_AT.ss, USER_DS, true); cpu.view.setUint32(cpu.base + BASE_AT.ss, 0, true);
}

// The prefixes, REX and opcode position of one instruction's bytes.
function prefixes(bytes, mode32) {
  let at = 0, operand = false, address = false, segment = null, rex = 0;
  while (at < bytes.length && LEGACY.has(bytes[at])) {
    if (bytes[at] === 0x66) operand = true; else if (bytes[at] === 0x67) address = true; else if (PREFIX_SEGMENT.has(bytes[at])) segment = PREFIX_SEGMENT.get(bytes[at]);
    at++;
  }
  if (!mode32 && at < bytes.length && (bytes[at] & 0xf0) === 0x40) rex = bytes[at++];
  return {at, operand, address, segment, rex};
}
// The compiler's rule, on the same bytes.
export function isSegmentInstruction(bytes, mode32) {
  const {at} = prefixes(bytes, mode32);
  if (at >= bytes.length) return false;
  const op = bytes[at], modrm = at + 1 < bytes.length ? bytes[at + 1] : -1, reg = modrm < 0 ? 8 : (modrm >> 3) & 7, mod = modrm < 0 ? 4 : modrm >> 6;
  if (op === 0xcb || op === 0xca || op === 0xcf) return true;
  if (mode32 && [0xea, 0x9a, 0x07, 0x17, 0x1f].includes(op)) return true;
  if (op === 0xff) return mod !== 3 && mod !== 4 && (reg === 3 || reg === 5);
  if (op === 0x8e) return reg === 0 || (reg >= 2 && reg <= 5);
  if (op === 0x0f && modrm >= 0) return modrm === 0xa1 || modrm === 0xa9;
  return false;
}

const regValue = (cpu, index) => { const pair = [0, 0]; cpu.reg(index, pair); return BigInt(pair[1] >>> 0) << 32n | BigInt(pair[0] >>> 0); };
const setRegValue = (cpu, index, value) => cpu.setReg(index, Number(value & M32), Number(value >> 32n & M32));
const ripValue = cpu => { const pair = [0, 0]; cpu.rip(pair); return BigInt(pair[1] >>> 0) << 32n | BigInt(pair[0] >>> 0); };
const littleEndian = (bytes, at, width) => { let value = 0n; for (let n = width - 1; n >= 0; n--) value = value << 8n | BigInt(bytes[at + n]); return value; };
const canonical = value => (value >> 47n) === 0n || (value >> 47n) === (M64 >> 47n);
const gp = selector => ({fault: Object.freeze({signal: 11, code: 128, addressLow: 0, addressHigh: 0, vector: 13, error: selector & 0xfffc})});

// The descriptor of `selector` in Linux's user GDT: 'code32', 'code64', 'data', null (no such entry: #GP), or a typed refusal.
function descriptorOf(selector, cpu = null) {
  if (selector & 4) return null;                                         // the LDT: Linux gives a process none
  const index = selector >> 3;
  if (index === 4) return 'code32';
  if (index === 5) return 'data';
  if (index === 6) return 'code64';
  if (index >= 12 && index <= 14 && cpu) return tlsBase(cpu, selector) ? 'data' : null;
  if (index >= 12 && index <= 15) refuse('SEGMENT_SELECTOR_UNMODELLED', 'selector ' + selector + ': a TLS or per-CPU GDT entry this kernel does not model', {selector});
  return null;
}
// A code segment for CS: null if allowed, else the #GP outcome. `ret`: a far RET or IRET (RPL must equal CPL 3); a far JMP or CALL takes any RPL.
function checkCode(selector, ret) {
  if ((selector & 0xfffc) === 0) return gp(0);
  const kind = descriptorOf(selector);
  if (kind !== 'code32' && kind !== 'code64') return gp(selector);
  if (ret && (selector & 3) !== 3) return gp(selector);
  return null;
}
function checkData(segment, selector, mode32, cpu) {
  if ((selector & 0xfffc) === 0) {
    if (segment === 'ss') return gp(0);
    if (!mode32 && (segment === 'fs' || segment === 'gs')) refuse('SEGMENT_NULL_FS_GS_64', 'a null FS or GS load in 64-bit mode (its effect on the base differs between processors)', {selector});
    return null;
  }
  const kind = descriptorOf(selector, cpu);
  if (kind === null) return gp(selector);
  if (segment === 'ss' && (kind !== 'data' || (selector & 3) !== 3)) return gp(selector);
  return null;
}

// Runs the instruction at the thread's RIP. `memory`: {check(address, length, kind) -> fault record | null, read(address, length) -> bytes,
// write(address, bytes)} over guest memory (addresses are BigInts). -> {mode} (the thread's mode after it) or {fault} (nothing changed).
export function runSegmentInstruction(cpu, bytes, memory) {
  const mode32 = threadMode(cpu) === 32;
  if (!isSegmentInstruction(bytes, mode32)) refuse('SEGMENT_NOT_AN_INSTRUCTION', 'the bytes at the RIP are not a segment instruction');
  const {at, operand, address, segment: prefix, rex} = prefixes(bytes, mode32), op = bytes[at], rip = ripValue(cpu);
  const width = rex & 8 ? 8 : operand ? 2 : 4;                         // far RET / IRET / far JMP and CALL operand size
  const stackWidth = mode32 ? (operand ? 2 : 4) : (operand ? 2 : 8);    // a POP of a segment register
  const stackMask = mode32 ? M32 : M64, rsp = regValue(cpu, 4) & stackMask;
  if (operand && op !== 0x8e) refuse('SEGMENT_16_BIT', 'a 16-bit far transfer or segment POP (an IP below 64 KiB)', {op});
  const read = (offset, length) => {
    const where = (rsp + BigInt(offset)) & stackMask, fault = memory.check(where, length, 'read');
    return fault ? {fault} : {value: littleEndian(memory.read(where, length), 0, length)};
  };
  // the ModRM operand: its effective address (BigInt) or a register number, and the instruction's length
  const operandOf = start => {
    const modrm = bytes[start], mod = modrm >> 6, rm = modrm & 7;
    if (mod === 3) return {register: rm | (rex & 1 ? 8 : 0), length: start + 1};
    const size32 = mode32 ? !address : address;
    if (mode32 && address) refuse('SEGMENT_16_BIT_ADDRESS', '16-bit addressing');
    const mask = size32 ? M32 : M64;
    let next = start + 1, sum = 0n, ripRelative = false;
    if (rm === 4) {
      const sib = bytes[next++], scale = BigInt(sib >> 6), index = (sib >> 3 & 7) | (rex & 2 ? 8 : 0), base = (sib & 7) | (rex & 1 ? 8 : 0);
      if (index !== 4) sum += regValue(cpu, index) << scale;
      if ((sib & 7) === 5 && mod === 0) { sum += BigInt.asIntN(32, littleEndian(bytes, next, 4)); next += 4; }
      else sum += regValue(cpu, base);
    } else if (rm === 5 && mod === 0) {
      sum += BigInt.asIntN(32, littleEndian(bytes, next, 4)); next += 4; ripRelative = !mode32;
    } else sum += regValue(cpu, rm | (rex & 1 ? 8 : 0));
    if (mod === 1) { sum += BigInt.asIntN(8, BigInt(bytes[next])); next += 1; }
    if (mod === 2) { sum += BigInt.asIntN(32, littleEndian(bytes, next, 4)); next += 4; }
    return {sum, ripRelative, mask, length: next};
  };
  const effective = (decoded, length) => {
    let value = decoded.sum + (decoded.ripRelative ? rip + BigInt(length) : 0n);
    value &= decoded.mask;
    const segment = prefix && (mode32 || prefix === 'fs' || prefix === 'gs') ? prefix : null;
    if (segment) value += segment === 'fs' || segment === 'gs' ? cpu.view.getBigUint64(cpu.base + BASE_AT[segment], true) : BigInt(cpu.view.getUint32(cpu.base + BASE_AT[segment], true));
    return value & (mode32 ? M32 : M64);
  };
  const readAt = (where, length) => { const fault = memory.check(where, length, 'read'); return fault ? {fault} : {value: littleEndian(memory.read(where, length), 0, length)}; };
  // the far target's checks: the selector, then the offset (a 32-bit target below 4 GiB, a 64-bit one canonical)
  const target = (selector, offset, ret) => {
    const bad = checkCode(selector, ret);
    if (bad) return bad;
    const into32 = selector >> 3 === 4;
    if (into32 ? offset > M32 : !canonical(offset)) return gp(0);
    return {cs: (selector & 0xfff8) | 3, offset, into32};
  };
  const commit = (to, newRsp) => {
    cpu.view.setUint16(cpu.base + SELECTOR_AT.cs, to.cs, true); cpu.view.setUint32(cpu.base + BASE_AT.cs, 0, true);
    if (newRsp !== undefined) setRegValue(cpu, 4, to.into32 ? newRsp & M32 : newRsp);
    cpu.setRip(Number(to.offset & M32), Number(to.offset >> 32n));
    return {mode: to.into32 ? 32 : 64};
  };

  if (op === 0xcb || op === 0xca) {                                     // far RET [imm16]: the CS slot is read first
    const cs = read(width, width); if (cs.fault) return cs;
    const ip = read(0, width); if (ip.fault) return ip;
    const to = target(Number(cs.value & 0xffffn), ip.value, true); if (to.fault) return to;
    const release = op === 0xca ? BigInt(bytes[at + 1] | bytes[at + 2] << 8) : 0n;
    return commit(to, (rsp + BigInt(2 * width) + release) & stackMask);
  }
  if (op === 0xcf) {                                                    // IRET: CS, then RIP, RFLAGS, and in 64-bit mode RSP and SS (the order is assumed)
    const cs = read(width, width); if (cs.fault) return cs;
    const ip = read(0, width); if (ip.fault) return ip;
    const flags = read(2 * width, width); if (flags.fault) return flags;
    let ss = null, sp = null;
    if (!mode32) { sp = read(3 * width, width); if (sp.fault) return sp; ss = read(4 * width, width); if (ss.fault) return ss; }
    const to = target(Number(cs.value & 0xffffn), ip.value, true); if (to.fault) return to;
    if (ss) { const bad = checkData('ss', Number(ss.value & 0xffffn), mode32); if (bad) return bad; }
    const outcome = commit(to, sp ? sp.value : (rsp + BigInt(3 * width)) & stackMask);
    if (ss) setSelector(cpu, 'ss', Number(ss.value & 0xffffn));
    cpu.setRflags(Number(flags.value & 0xffffffffn));
    return outcome;
  }
  if (op === 0xea || op === 0x9a) {                                     // direct far JMP / CALL (32-bit mode): ptr16:32
    const offset = littleEndian(bytes, at + 1, 4), selector = Number(littleEndian(bytes, at + 5, 2)), length = at + 7;
    const to = target(selector, offset, false); if (to.fault) return to;
    if (op === 0xea) return commit(to);
    return call(to, rip + BigInt(length));
  }
  if (op === 0xff) {                                                    // far JMP / CALL through m16:width
    const decoded = operandOf(at + 1), where = effective(decoded, decoded.length);
    const offset = readAt(where, width); if (offset.fault) return offset;
    const selector = readAt((where + BigInt(width)) & (mode32 ? M32 : M64), 2); if (selector.fault) return selector;
    const to = target(Number(selector.value), offset.value, false); if (to.fault) return to;
    if ((bytes[at + 1] >> 3 & 7) === 5) return commit(to);
    return call(to, rip + BigInt(decoded.length));
  }
  // a segment register load: MOV Sreg, r/m16 or POP Sreg
  let segment, value, length, newRsp;
  if (op === 0x8e) {
    segment = SEGMENT_OF_REG[bytes[at + 1] >> 3 & 7];
    const decoded = operandOf(at + 1);
    length = decoded.length;
    if (decoded.register !== undefined) value = Number(regValue(cpu, decoded.register) & 0xffffn);
    else { const got = readAt(effective(decoded, length), 2); if (got.fault) return got; value = Number(got.value); }
  } else {
    segment = op === 0x07 ? 'es' : op === 0x17 ? 'ss' : op === 0x1f ? 'ds' : bytes[at + 1] === 0xa1 ? 'fs' : 'gs';
    length = op === 0x0f ? at + 2 : at + 1;
    const got = read(0, stackWidth); if (got.fault) return got;
    value = Number(got.value & 0xffffn); newRsp = (rsp + BigInt(stackWidth)) & stackMask;
  }
  const bad = checkData(segment, value, mode32, cpu); if (bad) return bad;
  setSelector(cpu, segment, value);
  if (newRsp !== undefined) setRegValue(cpu, 4, newRsp);
  const next = rip + BigInt(length);
  cpu.setRip(Number(next & M32), Number(next >> 32n & M32));
  return {mode: mode32 ? 32 : 64};

  // a far CALL: the current CS, then the return address, pushed at the operand size (both slots checked before either is written)
  function call(to, back) {
    const csAt = (rsp - BigInt(width)) & stackMask, ipAt = (rsp - BigInt(2 * width)) & stackMask;
    for (const where of [csAt, ipAt]) { const fault = memory.check(where, width, 'write'); if (fault) return {fault}; }
    const put = (where, value) => { const out = new Uint8Array(width); for (let n = 0; n < width; n++) out[n] = Number(value >> BigInt(8 * n) & 0xffn); memory.write(where, out); };
    put(csAt, BigInt(selectorOf(cpu, 'cs'))); put(ipAt, back & (mode32 ? M32 : M64));
    return commit(to, ipAt);
  }
}
