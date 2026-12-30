// Asks the browser to collect garbage: dropped modules with their machine code, and the small objects of every system call. No browser offers that to
// a page; each collects when a program has asked for enough new memory, measured against what it holds.
//   In general: ask for memory that nobody touches.
//   WebKit counts a shared memory in full for every view onto it, so the heap of a guest thread looks tens of gigabytes large and is hardly ever
//   collected: dropped code stays until the browser's room for machine code is full, and then all new code runs many times slower, for good. But
//   one more handle to the SAME shared memory counts just as much, although nothing is copied and nothing is touched.
/// WebKit disposes of dead modules, and of their machine code, only when new ones are made or the thread returns to its event loop, which a guest
/// thread never does. So after a collection as many tiny ones are made as were dropped, a few at a time.
const TINY = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
export function tidy(count) { for (let n = 0; n < count; n++) new WebAssembly.Instance(new WebAssembly.Module(TINY)); }
export function collect(buffer = null, handles = 0) {
  if (handles && buffer instanceof SharedArrayBuffer) for (let n = 0; n < handles; n++) structuredClone(buffer);
  else for (let n = 0; n < 10; n++) new ArrayBuffer(8 << 20);
}
