// Cell transitions; assignment and stop belong to the kernel owner. No imports.
export const PHASE = Object.freeze({ FREE: 0, IDLE: 1, PENDING: 2, SERVING: 3, DONE: 4, PARKED: 5, STOPPED: 6, CLAIMED: 7 });
export const ALLOWED = Object.freeze({
  worker: Object.freeze([0x12, 0x41, 0x35, 0x17, 0x72]),
  kernel: Object.freeze([0x23, 0x34])
});
export function pack(gen, step) { return ((gen << 4) | step) | 0; }
export function generation(word) { return word >>> 4; }
export function phase(word) { return word & 15; }
export function transition(words, index, gen, from, to, actor, atomics = Atomics) {
  if (!ALLOWED[actor]?.includes((from << 4) | to)) return false;
  const expected = pack(gen, from);
  return atomics.compareExchange(words, index, expected, pack(gen, to)) === expected;
}
