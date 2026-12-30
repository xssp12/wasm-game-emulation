// the in-thread-block control provider. With a version-2 descriptor the control block of a chain-mode thread is the `chainControl` window of its thread block:
// eight Int32 cells at `task.tb + offset` on the space's SHARED memory. At registration the kernel gets a ChainControl over that window, zeroed by atomic stores and marked in the
// space's zero map (the cells are written through the shared memory behind UserMem's back, so the zero map must be told, as for the CAS lock). The Worker needs no other carriage:
// it has the memory and its thread block base and builds its own view at base + offset. The window is outside the copy-on-clone ranges and inside the clear-on-fork ranges (the
// descriptor step checks that), so a clone starts with a fresh block and a fork child does not inherit the parent's posted bits.
// Seen with Node 26: the buffer object of a shared WebAssembly.Memory is not a stable identity (the same memory answered with another SharedArrayBuffer object after a
// kernel boot), so nothing here compares buffers; a view made on an older buffer of a grown shared memory stays valid on the same bytes.
import {ChainControl, CONTROL_CELLS} from '../../wire/chain-control.mjs';
import {isChainRegionsV2} from '../../abi/chain-descriptor.mjs';

export class ControlPlacementError extends Error {
  constructor(message, detail = {}) {
    super('control placement: ' + message);
    this.name = 'ControlPlacementError';
    this.code = 'CONTROL_PLACEMENT';
    this.scope = 'HOST_WIRE_ONLY';
    Object.assign(this, detail);
  }
}
const refuse = (message, detail) => {throw new ControlPlacementError(message, detail);};

// regions: the record of chainRegionsV2 (a version-2 kernel descriptor). Returns controls(task, space), the provider enterChainMode installs by itself.
export function threadBlockControls(regions) {
  if (!isChainRegionsV2(regions)) refuse('the regions must come from chainRegionsV2');
  const {offset, bytes, cells, align} = regions.control;
  if (cells !== CONTROL_CELLS || bytes !== 4 * CONTROL_CELLS) refuse('the descriptor\'s control block is not the chain loop\'s eight cells');
  return (task, space) => {
    const tb = task?.tb;
    if (!Number.isSafeInteger(tb) || tb < 0) refuse('the thread has no thread block', {tb});
    const memory = space?.memory;
    if (!(memory instanceof WebAssembly.Memory)) refuse('the space has no WebAssembly memory');
    const buffer = memory.buffer;
    if (!(buffer instanceof SharedArrayBuffer)) refuse('the space memory is not shared');
    const at = tb + offset;
    if (at % align !== 0 || at + bytes > buffer.byteLength) refuse('the control window is unaligned or outside the memory', {at, bytes, memoryBytes: buffer.byteLength});
    if (typeof space.zero?.mark !== 'function') refuse('the space has no zero map');
    const marked = space.zero.mark(at, at + bytes);
    if (!(marked >= 0)) refuse('the zero map refused the window', {at, status: marked});
    const words = new Int32Array(buffer, at, cells);
    for (let cell = 0; cell < cells; ++cell) Atomics.store(words, cell, 0);
    return new ChainControl(words);
  };
}
