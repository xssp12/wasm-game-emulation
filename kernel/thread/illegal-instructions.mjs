// SIGILL: the instructions that raise #UD on every x86-64 CPU, answered by the
// kernel at the miss that starts with one (the translator refuses a block that starts with them). UD2 (0f 0b), UD1 (0f b9) and UD0
// (0f ff) after legacy prefixes (and one REX in 64-bit mode); in 64-bit mode only, the one-byte opcodes that are invalid there. Linux
// delivers SIGILL, ILL_ILLOPN, si_addr = the instruction, trapno 6, err 0. CPU-dependent encodings (VEX, EVEX, 3DNow) are not matched.
const LEGACY = new Set([0x66, 0x67, 0xf0, 0xf2, 0xf3, 0x2e, 0x36, 0x3e, 0x26, 0x64, 0x65]);
const INVALID64 = new Set([0x06, 0x07, 0x0e, 0x16, 0x17, 0x1e, 0x1f, 0x27, 0x2f, 0x37, 0x3f, 0x60, 0x61, 0x82, 0x9a, 0xce, 0xd4, 0xd5, 0xd6, 0xea]);
export function isIllegalInstruction(bytes, mode32) {
  let at = 0;
  while (at < bytes.length && at < 14 && LEGACY.has(bytes[at])) at++;
  if (!mode32 && at < bytes.length && (bytes[at] & 0xf0) === 0x40) at++;
  if (at >= bytes.length) return false;
  if (!mode32 && INVALID64.has(bytes[at])) return true;
  return at + 1 < bytes.length && bytes[at] === 0x0f && (bytes[at + 1] === 0x0b || bytes[at + 1] === 0xb9 || bytes[at + 1] === 0xff);
}
// the fault record of the kernel's memory-fault delivery for a #UD at `rip`
export const illegalInstructionFault = rip => Object.freeze({signal: 4, code: 2, addressLow: rip % 4294967296 >>> 0, addressHigh: Math.floor(rip / 4294967296), vector: 6, error: 0});
