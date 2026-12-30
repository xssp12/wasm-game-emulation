// the x87 control state a process starts with is Linux's: FCW 0x037F, FSW 0, abridged FTW 0 (all eight registers empty; the FXSAVE tag byte). MXCSR 0x1F80 is placed by the kernel beside it (host-kernel.mjs).
// The two cells are named by the descriptor (cpuState.offsets.fcw / .ftw, 16 bits each); the chain-mode assembly (entry/chain-assembly.mjs) REQUIRES both and places the values in every FRESH thread block: the initial process and every execve
// (createThread with no existing block). A fork child inherits its parent's block; a cloned thread copies its parent's CPU state. This module holds the constants, the geometry check and the placement; it imports nothing. It is NOT part of
// the older per-unit entries' closures (those do not reach it), which is why the placement lives here and in the chain assembly, not in host-kernel.mjs or chain-descriptor-v2.mjs.
// FSW is not a descriptor cell: the translator keeps it in cells next to the canonical flag bytes (the exception byte and the C0 / C1 / C2 / TOP / C3 bytes), which start at zero with the thread block (zeroOnCreate). The accepted FNOP, FST ST(0) and FWAIT
// leave them at zero and the translator refuses every other x87 writer.
export const INITIAL_FCW = 0x037f;
export const INITIAL_FTW = 0;
export class InitialX87Error extends Error {
  constructor(message) { super('initial x87 state: ' + message); this.name = 'InitialX87Error'; this.code = 'INITIAL_X87_DESCRIPTOR'; this.scope = 'HOST_WIRE_ONLY'; }
}
const natural = value => Number.isSafeInteger(value) && value >= 0;
const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];
const NEIGHBOURS = Object.freeze({gregs: 128, rip: 8, xmm: 256, mxcsr: 4, fsBase: 8, gsBase: 8, x87: 128, mm: 128});
// `descriptor` is a CONSUMED descriptor (consumeDescriptor's output: the offsets are on cpuState). -> null when no cell is named, else {fcw, ftw} (even offsets inside the CPU state, not overlapping each other or a named neighbour); InitialX87Error otherwise.
export function initialX87Cells(descriptor) {
  const cpu = descriptor?.cpuState;
  if (cpu === null || typeof cpu !== 'object' || Array.isArray(cpu)) throw new InitialX87Error('cpuState');
  if (cpu.fcw === undefined && cpu.ftw === undefined) return null;
  const spans = [];
  for (const key of ['fcw', 'ftw']) {
    const at = cpu[key];
    if (!natural(at) || at % 2 !== 0 || at + 2 > cpu.size) throw new InitialX87Error(key + ' is not a 16-bit cell inside the CPU state');
    spans.push([at, at + 2]);
  }
  if (overlaps(spans[0], spans[1])) throw new InitialX87Error('fcw and ftw overlap');
  for (const [key, width] of Object.entries(NEIGHBOURS)) {
    if (cpu[key] === undefined) continue;
    if (!natural(cpu[key])) throw new InitialX87Error(key + ' is not a cell offset');
    if (spans.some(span => overlaps(span, [cpu[key], cpu[key] + width]))) throw new InitialX87Error('an x87 control cell overlaps ' + key);
  }
  return Object.freeze({fcw: cpu.fcw, ftw: cpu.ftw});
}
// `mem` is the process's UserMem, `base` the CPU state's address in it. Writes FCW and FTW as two little-endian 16-bit cells; a descriptor that names no cell places nothing. A write that fails is an error, never a silent FCW 0.
export function placeInitialX87(mem, base, descriptor) {
  const cells = initialX87Cells(descriptor);
  if (cells === null) return;
  for (const [cell, value] of [[cells.fcw, INITIAL_FCW], [cells.ftw, INITIAL_FTW]]) {
    const status = mem.copyFrom(base + cell, Uint8Array.of(value & 255, value >> 8));
    if (status < 0) throw new Error('initial x87 control state not placed (' + status + ')');
  }
}
