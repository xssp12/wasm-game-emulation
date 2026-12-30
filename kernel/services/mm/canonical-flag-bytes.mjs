// the canonical CPU-image flag cells. Kernel-owned DATA, a writer and a refusal check; the kernel has no runtime dependency on a peer package.
// The encoding the compiled code and the signal frames depend on:
//   offset  1018  direction byte: exactly 0x01 (DF = 0) or 0xFF (DF = 1), a signed step multiplier; readers take DF from bit 7
//   offset  1017  interrupt-enable byte: 0x00 or 0x01
//   offset  1009  reserved byte: always 0x01
//   offsets 16, 20, 1032  parity word, adjust word, NZCV word: lazy flag representations. Their decoded flags are compared semantically; the cells themselves are free-form and are NOT checked here.
// Any other value in the three byte cells is non-canonical: a string instruction once stepped by -128
// instead of -1 on such an image. A reader that tests bit 7 cannot see the difference, which is why the refusal is a separate check on the bytes.
// Existing entries are unchanged: only the `...CanonicalFlagsV1` reservation entries and the kernel-owned flag port call this module.
export const FLAG_CELLS_V1 = Object.freeze({parity: 16, adjust: 20, reserved: 1009, interruptEnable: 1017, direction: 1018, nzcv: 1032});
export const DIRECTION_CLEAR_V1 = 0x01, DIRECTION_SET_V1 = 0xff, RESERVED_V1 = 0x01;
export const CPU_IMAGE_BYTES_V1 = 1472;
export const NONCANONICAL_FLAG_BYTES = 'NONCANONICAL_FLAG_BYTES';

function fail(code, detail) {
  const error = new Error('Canonical flag bytes ' + code + (detail ? ' ' + detail : ''));
  error.code = code;
  throw error;
}
const hex = value => '0x' + value.toString(16).padStart(2, '0');

// Returns null for a canonical image, otherwise the first violation {offset, value, allowed}. `image` is a Uint8Array of at least 1472 bytes (a CPU image or the larger thread-block copy).
export function canonicalFlagByteViolationV1(image) {
  if (!(image instanceof Uint8Array) || image.length < CPU_IMAGE_BYTES_V1) fail('FLAG_IMAGE_DOMAIN', 'image of at least ' + CPU_IMAGE_BYTES_V1 + ' bytes required');
  const cells = [
    [FLAG_CELLS_V1.reserved, [RESERVED_V1]],
    [FLAG_CELLS_V1.interruptEnable, [0x00, 0x01]],
    [FLAG_CELLS_V1.direction, [DIRECTION_CLEAR_V1, DIRECTION_SET_V1]]];
  for (const [offset, allowed] of cells) if (!allowed.includes(image[offset])) return Object.freeze({offset, value: image[offset], allowed: Object.freeze(allowed.slice())});
  return null;
}
// Throws the typed refusal NONCANONICAL_FLAG_BYTES (with offset, value and the allowed values) for a non-canonical image.
export function assertCanonicalFlagBytesV1(image) {
  const violation = canonicalFlagByteViolationV1(image);
  if (violation === null) return;
  const error = new Error('Canonical flag bytes ' + NONCANONICAL_FLAG_BYTES + ' offset ' + violation.offset + ' value ' + hex(violation.value) + ' allowed ' + violation.allowed.map(hex).join('/'));
  error.code = NONCANONICAL_FLAG_BYTES;
  error.offset = violation.offset;
  error.value = violation.value;
  throw error;
}

// The kernel-owned writer: byte for byte what the published writer writes for the same RFLAGS word (tested over all 256 flag combinations and random words against the published file).
export function writeCanonicalFlagCellsV1(view, base, value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) fail('RFLAGS_DOMAIN', 'RFLAGS must be a uint32');
  const packed = ((((value >>> 7) & 1) << 31) | (((value >>> 6) & 1) << 30) | (((value & 1) ^ 1) << 29) | (((value >>> 11) & 1) << 28)) >>> 0;
  view.setUint32(base + FLAG_CELLS_V1.nzcv, packed, true);
  view.setUint32(base + FLAG_CELLS_V1.parity, (value & 4) ? 0 : 1, true);
  view.setUint32(base + FLAG_CELLS_V1.adjust, value & 16, true);
  view.setUint8(base + FLAG_CELLS_V1.direction, (value & 1024) ? DIRECTION_SET_V1 : DIRECTION_CLEAR_V1);
  view.setUint8(base + FLAG_CELLS_V1.interruptEnable, (value & 512) ? 1 : 0);
  view.setUint8(base + FLAG_CELLS_V1.reserved, RESERVED_V1);
}
// The RFLAGS word the cells encode (the published reader's rule: DF from bit 7 of the direction byte, IF from bit 0 of the IF byte, PF and AF from the lazy words).
export function canonicalFlagsWordV1(view, base) {
  const packed = view.getUint32(base + FLAG_CELLS_V1.nzcv, true);
  let result = 2;
  result |= ((packed >>> 31) & 1) << 7;
  result |= ((packed >>> 30) & 1) << 6;
  result |= ((packed >>> 29) & 1) ^ 1;
  result |= ((packed >>> 28) & 1) << 11;
  const rawParity = view.getUint32(base + FLAG_CELLS_V1.parity, true) & 255;
  let parity = 1;
  for (let remaining = rawParity; remaining; remaining >>>= 1) parity ^= remaining & 1;
  result |= parity << 2;
  result |= (view.getUint32(base + FLAG_CELLS_V1.adjust, true) ^ rawParity) & 16;
  if (view.getUint8(base + FLAG_CELLS_V1.direction) & 128) result |= 1024;
  if (view.getUint8(base + FLAG_CELLS_V1.interruptEnable) & 1) result |= 512;
  return result;
}
// The flag port a host passes to HostKernel to make every flag write of the kernel's own image builders canonical: process creation (exec: RFLAGS 0x202), signal-frame entry (DF cleared) and sigreturn
// (the saved RFLAGS restored). The kernel's syscall return writes no flag cell (it writes RAX and RIP; R11 is read from the port). Same write protocol as the browser-prepared port: the CPU block is
// made writable first and the write is announced.
export const canonicalFlagPortV1 = Object.freeze({
  rflagsOf: cpu => canonicalFlagsWordV1(cpu.mem.view, cpu.base),
  setRflags(cpu, value) {
    const status = cpu.mem.prepareWrite(cpu.base, cpu.cfg.size);
    if (status < 0) return status;
    writeCanonicalFlagCellsV1(cpu.mem.view, cpu.base, value);
    cpu.mem.written(cpu.base, cpu.cfg.size);
    return 0;
  }
});
