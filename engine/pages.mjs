// The page table that compiled code reads: one byte per 4 KiB page of the guest's 4 GiB, in the guest's own memory, shared by the kernel (which
// owns the rights) and the guest threads (which mark the pages they compiled code from). Every change is an atomic compare-exchange on one byte.
export const PAGE = Object.freeze({READ: 1, WRITE: 2, EXEC: 4, WATCHED: 8, READ_TWO: 16, WRITE_TWO: 32, HAS_CODE: 64, MAY_WRITE: 128});
// READ, WRITE: any access inside the page is allowed. READ_TWO, WRITE_TWO: the same for an access that ends in the next page.
// MAY_WRITE: the mapping allows stores; WRITE is off all the same when HAS_CODE (somebody compiled code from this page) or WATCHED (the kernel has
// to be told of every store: a file mapping that another process shares).
const RIGHTS = 7;

function update(bytes, at, change) {
  for (let old = Atomics.load(bytes, at); ;) {
    const next = change(old) & 255; if (next === old) return old;
    const seen = Atomics.compareExchange(bytes, at, old, next); if (seen === old) return next;
    old = seen;
  }
}
const pair = (a, b) => (a & b & PAGE.READ ? PAGE.READ_TWO : 0) | (a & b & PAGE.WRITE ? PAGE.WRITE_TWO : 0);
const base = byte => (byte & PAGE.MAY_WRITE && !(byte & (PAGE.HAS_CODE | PAGE.WATCHED)) ? byte | PAGE.WRITE : byte & ~PAGE.WRITE);

export class Pages {
  /// memory: the guest's; at: where the table starts
  constructor(memory, at) { this.memory = memory; this.at = at; this.refresh(); }
  /// A number that changes whenever any page loses a right. Compiled code checks a range once and then goes by it for as long as it runs, so a thread
  /// that sees another number has to leave its compiled code first.
  get lost() { return Atomics.load(this.#words(), this.at / 4 + LOST); }
  #lose() { Atomics.add(this.#words(), this.at / 4 + LOST, 1); }
  #words() { return this.words?.buffer === this.memory.buffer ? this.words : (this.words = new Int32Array(this.memory.buffer)); }
  refresh() { if (this.bytes?.buffer !== this.memory.buffer) this.bytes = new Uint8Array(this.memory.buffer); return this.bytes; }
  get(page) { return Atomics.load(this.refresh(), this.at + page); }
  #join(page) {   // the _TWO bits of `page` follow from its own byte and the next one's
    if (page < 0) return;
    const {bytes, at} = this;
    for (;;) {
      const next = page + 1 < 1048576 ? Atomics.load(bytes, at + page + 1) : 0;
      update(bytes, at + page, old => old & ~(PAGE.READ_TWO | PAGE.WRITE_TWO) | pair(old, next));
      if (page + 1 >= 1048576 || !((Atomics.load(bytes, at + page + 1) ^ next) & (PAGE.READ | PAGE.WRITE))) return;
    }
  }
  /// The kernel gives [from, to) its rights: rights(page) -> READ | WRITE | EXEC | WATCHED of the mapping.
  set(from, to, rights) {
    const {at} = this, bytes = this.refresh(); let changed = false, less = false;
    for (let p = from; p < to; p++) {
      const r = rights(p), want = r & (RIGHTS & ~PAGE.WRITE | PAGE.WATCHED) | (r & PAGE.WRITE ? PAGE.MAY_WRITE : 0), old = bytes[at + p];
      if ((old & (PAGE.READ | PAGE.EXEC | PAGE.WATCHED | PAGE.MAY_WRITE)) === want && base(old) === old) continue;
      const now = update(bytes, at + p, b => base(want | b & (PAGE.HAS_CODE | PAGE.READ_TWO | PAGE.WRITE_TWO))); changed = true; less ||= (old & ~now & (PAGE.READ | PAGE.WRITE)) !== 0;
    }
    if (changed) for (let p = from - 1; p < to; p++) this.#join(p);
    if (less) this.#lose();
  }
  /// A thread is about to compile code from this page. True: the page could be written until now.
  hasCode(page) {
    const {at} = this, bytes = this.refresh();
    if (Atomics.load(bytes, at + page) & PAGE.HAS_CODE) return false;
    let had = false; update(bytes, at + page, b => { had = (b & PAGE.WRITE) !== 0; return (b | PAGE.HAS_CODE) & ~(PAGE.WRITE | PAGE.WRITE_TWO); });
    if (page > 0) update(bytes, at + page - 1, b => b & ~PAGE.WRITE_TWO);
    if (had) this.#lose(); return had;
  }
  /// Nobody's compiled code comes from this page any more (the caller tells the threads). True when there was some.
  dropCode(page) {
    const {at} = this, bytes = this.refresh(); let had = false;
    update(bytes, at + page, b => { had = (b & PAGE.HAS_CODE) !== 0; return base(b & ~PAGE.HAS_CODE); });
    if (had) { this.#join(page - 1); this.#join(page); }
    return had;
  }
}

// Which code has changed, for every thread of the address space: a ring of ranges, and the list of threads to tell. Lives in the space block.
//   u32 count | u32 threads | ... at 64: 1024 x u32 thread block | at 8192: 2048 x {u32 from, u32 to, u32 number + 1, u32}
const RING = 2048, THREADS = 1024;
/// Cells just below the page table: where the graphics device's shared memory lies in this address space (0: nowhere), and its length.
export const PIECE = Object.freeze({at: -56, bytes: -52});
const LOST = -12;                        // and the number of Pages.lost, in words before the table

export class CodeChanges {
  constructor(memory, at, control) { this.memory = memory; this.at = at / 4; this.control = control / 4; this.words = new Int32Array(memory.buffer); }
  #view() { if (this.words.buffer !== this.memory.buffer) this.words = new Int32Array(this.memory.buffer); return this.words; }
  get count() { return Atomics.load(this.#view(), this.at); }
  /// Adds [from, to) and asks every thread but `except` (a thread block) to look.
  add(from, to, except, bit) {
    const w = this.#view(), n = Atomics.add(w, this.at, 1), slot = this.at + 2048 + (n % RING) * 4;
    Atomics.store(w, slot + 2, 0); Atomics.store(w, slot, from | 0); Atomics.store(w, slot + 1, to | 0); Atomics.store(w, slot + 2, n + 1);
    for (let k = 0, top = Atomics.load(w, this.at + 1); k < top; k++) {
      const tb = Atomics.load(w, this.at + 16 + k) >>> 0; if (tb === 0 || tb === except) continue;
      const cell = tb / 4 + this.control; Atomics.or(w, cell, bit); Atomics.notify(w, cell);
    }
    return n + 1;
  }
  /// Asks every thread but `except` to leave its compiled code once.
  wake(except, bit) { const w = this.#view(); for (let k = 0, top = Atomics.load(w, this.at + 1); k < top; k++) { const tb = Atomics.load(w, this.at + 16 + k) >>> 0; if (tb && tb !== except) { Atomics.or(w, tb / 4 + this.control, bit); Atomics.notify(w, tb / 4 + this.control); } } }
  /// The changes since `seen`: visit(from, to). Returns the new count.
  read(seen, visit) {
    const w = this.#view(), count = Atomics.load(w, this.at);
    if (count - seen >= RING) { visit(0, 4294967296); return count; }
    for (let n = seen; n < count; n++) {
      const slot = this.at + 2048 + (n % RING) * 4; let number;
      while ((number = Atomics.load(w, slot + 2)) < n + 1);        // the writer is between its two stores
      const from = Atomics.load(w, slot) >>> 0, to = Atomics.load(w, slot + 1) >>> 0;
      if (Atomics.load(w, slot + 2) !== n + 1) { visit(0, 4294967296); return Atomics.load(w, this.at); }
      visit(from, to === 0 ? 4294967296 : to);
    }
    return count;
  }
  join(tb) {
    const w = this.#view();
    for (let k = 0; k < THREADS; k++) if (Atomics.load(w, this.at + 16 + k) === 0) { Atomics.store(w, this.at + 16 + k, tb | 0); if (k >= Atomics.load(w, this.at + 1)) Atomics.store(w, this.at + 1, k + 1); return; }
    throw new RangeError('too many threads in one address space');
  }
  leave(tb) { const w = this.#view(); for (let k = 0, top = Atomics.load(w, this.at + 1); k < top; k++) if (Atomics.load(w, this.at + 16 + k) >>> 0 === tb) { Atomics.store(w, this.at + 16 + k, 0); return; } }
}
