// Looking at a shared word for a few microseconds before going to sleep on it. Whoever sleeps has to be woken: some ten microseconds, and in the kernel's
// Worker a turn of the browser's event loop on top; most answers and most next questions come sooner.
const pause = Atomics.pause ? () => Atomics.pause() : () => {};
/// True as soon as the word is no longer `seen`; false after about `ms` milliseconds (or a fixed number of looks, where clocks are coarse).
export function changed(words, cell, seen, ms) {
  const end = performance.now() + ms;
  for (let n = 0; n < 300; n++) { for (let k = 0; k < 16; k++) { if (Atomics.load(words, cell) !== seen) return true; pause(); } if (performance.now() >= end) return false; }
  return false;
}
/// The same, but only while it pays off: after misses it looks more and more seldom, after a hit always.
export class Looker {
  constructor(ms) { this.ms = ms; this.skip = 0; this.left = 0; this.hits = 0; this.misses = 0; }
  changed(words, cell, seen) {
    if (this.left > 0) { this.left--; return false; }
    if (changed(words, cell, seen, this.ms)) { this.skip = 0; this.hits++; return true; }
    this.misses++; this.left = this.skip = Math.min(16, 2 * this.skip + 1); return false;
  }
}
