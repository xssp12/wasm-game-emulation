// /dev/wge: one piece of shared memory between a guest program and the page (its layout: docs/protocol.md). The guest library
// writes drawing calls into it, a player in the page draws them; answers, input and sound go through the same piece.
// The piece lies in the memory of the process that maps it, so both sides touch the same bytes. One process can have it at a time.
//   init(buffer, offset)                      fills in the head page
//   onMapped({memory, address, pid})          the page may start its player
import {WatchSource} from '../../core/watch-index.mjs';
import {PIECE} from '../../../engine/pages.mjs';
import {chainRegionsV2} from '../../abi/chain-descriptor.mjs';
export const PIECE_BYTES = 0x2100000;
const PATH = '/dev/wge', EINVAL = -22, EBUSY = -16, ENOTTY = -25;

export class GraphicsDevice {
  #piece = null;
  constructor(kernel, {init, onMapped, path = PATH}) {
    this.init = init; this.onMapped = onMapped; this.path = path; this.pagesAt = chainRegionsV2(kernel.descriptor).accessTable.offset;
    const node = kernel.tree.create(path, 'char', 0o666, kernel.tree.root, null, true);
    if (typeof node === 'number') throw new Error('graphics device: ' + path + ' could not be made (' + node + ')');
    node.rdev = 10 << 8 | 200; kernel.charServers.set(node, () => this.#open());
  }
  get piece() { return this.#piece; }
  #open() {
    const device = this;
    return {kind: 'char', source: new WatchSource(), seekable: false, statusFlags: 2, procPath: this.path, mmapSource: this, read: () => EINVAL, write: () => EINVAL, ioctl: () => ENOTTY, pollMask: () => 5,
      stat: () => ({mode: 0o20666, size: 0, nlink: 1, ino: 0, dev: 2049, rdev: 10 << 8 | 200, mtime: [0, 0]}), release() {},
      place: (process, space, image, length) => device.#place(process, space, image, length)};
  }
  // A short mapping is a copy of the head page: a program that asks how large the piece is. The whole length is the piece itself.
  #place(process, space, image, length) {
    if (length > PIECE_BYTES) return EINVAL;
    const at = space.map(image, 0, length, 3, 0x22, this.path); if (at < 0) return at;
    if (length < PIECE_BYTES) { const head = new SharedArrayBuffer(PIECE_BYTES); this.init(head, 0); new Uint8Array(space.memory.buffer).set(new Uint8Array(head, 0, length), at); return at; }
    const old = this.#piece; if (old && !old.process.zombie && old.process !== process) { space.unmap(image, at, length); return EBUSY; }
    this.init(space.memory.buffer, at);
    const cells = new Int32Array(space.memory.buffer), pages = space.spaceBlock + this.pagesAt;
    Atomics.store(cells, (pages + PIECE.at) / 4, at | 0); Atomics.store(cells, (pages + PIECE.bytes) / 4, length);
    this.#piece = {process, memory: space.memory, address: at}; this.onMapped({memory: space.memory, address: at, pid: process.pid});
    return at;
  }
}
