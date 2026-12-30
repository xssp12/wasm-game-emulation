// Shared control storage and declarative word names. Dependencies: none.
export const OFFSETS = Object.freeze({ header: 0, submission: 256, page: 8448, cells: 10496, total: 141568 });
export const H = Object.freeze({ doorbell: 0, magic: 1, revision: 2, features: 3,
  cellCount: 4, capacity: 5, ringTail: 6, ringHead: 8, pageTail: 9, pageHead: 10, stopAll: 12, lifecycle: 13 });
export const C = Object.freeze({ state: 0, flags: 1, number: 2, hint: 3, args: 4,
  result: 16, waitAddress: 18, drop: 19, dropLo: 20, dropHi: 21, stamp: 24,
  lastNumber: 26, callCount: 27, tid: 28, serial: 29, claimTicket: 30, claimGeneration: 31 });
export const CELL_WORDS = 32;
export const FEATURES = Object.freeze({ STAMPS: 1, PARKING: 2, CLOCK_PAGE: 4, NTSYNC_TABLE: 8 });
export function hidden(view) { return Atomics.load(view.words, H.lifecycle) !== 0; }
export function visibility(view, visible) {
  Atomics.store(view.words, H.lifecycle, visible ? 0 : 1);
  Atomics.notify(view.words, H.lifecycle, Infinity);
  if(!visible)for(let cell=0;cell<1024;cell++)Atomics.notify(view.words,OFFSETS.cells/4+cell*CELL_WORDS,Infinity);
  Atomics.add(view.words, H.doorbell, 1); Atomics.notify(view.words, H.doorbell, Infinity);
}
export function createControl(buffer = new SharedArrayBuffer(OFFSETS.total)) {
  const words = buffer instanceof Int32Array ? buffer : buffer instanceof SharedArrayBuffer ? new Int32Array(buffer) : null;
  if (!words || !(words.buffer instanceof SharedArrayBuffer) || words.byteLength !== OFFSETS.total) {
    throw new TypeError('control storage size');
  }
  if (Atomics.load(words, H.magic) === 0) {
    Atomics.store(words, H.revision, 2); Atomics.store(words, H.cellCount, 1024);
    Atomics.store(words, H.capacity, 2048); Atomics.store(words, H.magic, 0x4243324b);
  }
  if (Atomics.load(words, H.magic) !== 0x4243324b || Atomics.load(words, H.revision) !== 2) {
    throw new TypeError('control protocol mismatch');
  }
  return { buffer: words.buffer, words };
}
