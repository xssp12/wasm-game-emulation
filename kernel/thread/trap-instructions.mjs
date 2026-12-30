// Trap-like instructions in user mode, answered by the kernel at the miss that
// starts with one (the compiler ends every block before them). After legacy prefixes (and one REX in 64-bit mode): INT3 (cc) and
// INT 3 (cd 03): #BP, SIGTRAP SI_KERNEL, si_addr 0, trap 3, the saved RIP after the instruction; INT1 / ICEBP (f1): #DB, SIGTRAP
// TRAP_BRKPT, si_addr = the RIP after it, trap 1, RIP after; HLT (f4), IN / OUT (e4-e7, ec-ef), INS / OUTS (6c-6f): #GP, SIGSEGV
// SI_KERNEL, si_addr 0, trap 13, err 0, RIP at it; INT n (cd n, n not 3): #GP, err (n << 3) | 2. INT 0x80 is the system call, never a
// trap. (Compared with a processor: tests/guest/trapx.c.)
const LEGACY = new Set([0x66, 0x67, 0xf0, 0xf2, 0xf3, 0x2e, 0x36, 0x3e, 0x26, 0x64, 0x65]);
export function trapInstruction(bytes, mode32) {
  let at = 0;
  while (at < bytes.length && at < 14 && LEGACY.has(bytes[at])) at++;
  if (!mode32 && at < bytes.length && (bytes[at] & 0xf0) === 0x40) at++;
  if (at >= bytes.length) return null;
  const op = bytes[at];
  if (op === 0xcc) return {kind: 'bp', length: at + 1, error: 0};
  if (op === 0xcd) {
    if (at + 1 >= bytes.length || bytes[at + 1] === 0x80) return null;
    return bytes[at + 1] === 3 ? {kind: 'bp', length: at + 2, error: 0} : {kind: 'gp', length: at + 2, error: (bytes[at + 1] << 3) | 2};
  }
  if (op === 0xf1) return {kind: 'db', length: at + 1, error: 0};
  if (op === 0xf4 || (op >= 0xec && op <= 0xef) || (op >= 0x6c && op <= 0x6f)) return {kind: 'gp', length: at + 1, error: 0};
  if (op >= 0xe4 && op <= 0xe7) return {kind: 'gp', length: at + 2, error: 0};
  return null;
}
// The memory-fault record of a trap at `rip` and the RIP the frame must hold (after a #BP / #DB, at a #GP).
export function trapFault(trap, rip) {
  const next = trap.kind === 'gp' ? rip : rip + trap.length, split = value => [value % 4294967296 >>> 0, Math.floor(value / 4294967296)];
  if (trap.kind === 'bp') return {next, record: Object.freeze({signal: 5, code: 128, addressLow: 0, addressHigh: 0, vector: 3, error: 0})};
  if (trap.kind === 'db') { const [lo, hi] = split(next); return {next, record: Object.freeze({signal: 5, code: 1, addressLow: lo, addressHigh: hi, vector: 1, error: 0})}; }
  return {next, record: Object.freeze({signal: 11, code: 128, addressLow: 0, addressHigh: 0, vector: 13, error: trap.error})};
}
