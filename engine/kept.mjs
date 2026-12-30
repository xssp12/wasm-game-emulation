// Translations kept from one start to the next. A guest thread never returns to its event loop, so it asks through shared memory: one Worker (web/keeper.mjs)
// owns the browser's file store, sleeps on a bell, hands out entries and appends new ones. Everything here may fail; then the thread translates itself.
//
// An entry is one module of WebAssembly with all that has to be true when it is used again: which guest bytes it was made from (a sum over all of them), at
// which addresses, what was taken for granted about functions that it calls, and where in it numbers of table slots stand (another start numbers them otherwise).
//   entry, u32 words: MAGIC, words before the module, bytes of the module, bits | 256 when flags are handed over at pointer calls, address of the page table,
//     units, slot places | units | slot places | module
//   unit: number in the module, address, inside, instructions, 1 full + 2 loop + 4 gives its flags, first bytes, count of these, sum over its guest bytes,
//     second sum, and the lengths of what follows: ranges, functions it calls inside the module, functions that have to give back flags, functions it calls
//     without its flags because they do not read them
/// Part of the store's version: another number means that what is there is thrown away. To be changed with everything here and in engine.mjs that changes what an entry means.
export const FORMAT = 5;
const MAGIC = 0x4B545033, HEAD = 7, UNIT = 13;
/// Shared words: the bell; reading: lock, state (1 asked, 2 answered), number of the entry, its length or -1; writing: lock, bytes put in, bytes taken out;
/// rows of the index; 1: nothing is written any more, 1: write everything down now; how many did not fit in; bytes, entries, damaged ones for whom it interests; the number of the next entry
/// (given by the one who writes, so that whatever is still on its way has a lower number than what is written later); how many entries were used or written, whose
/// numbers stand behind the index in that order; facts: how many; how many ask, who asks, how many entries he would like to have at once, his thread's number; how many rows the last run's list has.
export const W = Object.freeze({BELL: 0, READ_LOCK: 1, STATE: 2, NUMBER: 3, LENGTH: 4, WRITE_LOCK: 5, PUT: 6, TAKEN: 7, ROWS: 8, CLOSED: 9, FLUSH: 10, LOST: 11, BYTES: 12, ENTRIES: 13, DAMAGED: 14, NEXT: 15, USED: 16, FACTS: 17, READERS: 18, READER: 19, SOME: 20, WHO: 21, PLAN: 22});
/// A row of the index: address, number of the entry, first guest bytes, row before under the same head + 1 | count of these bytes << 24. Heads: the newest row + 1 for
/// each hash of an address. Only the keeper writes it, a row before its head: all threads look things up in it without a table of their own.
export const ROW = 4, MOST_ROWS = 1 << 18, ROWS_AT = 64, ANSWER = 4 << 20, RING = 8 << 20;
const MOST_USED = 1 << 15, USED_AT = ROWS_AT + ROW * MOST_ROWS, HEADS = 1 << 16, HEADS_AT = USED_AT + 2 * MOST_USED,
  FACT = 4, MOST_FACTS = 1 << 15, FACTS_AT = HEADS_AT + HEADS, PLAN = 4, PLAN_AT = FACTS_AT + FACT * MOST_FACTS, ANSWER_AT = 4 * (PLAN_AT + PLAN * MOST_USED), RING_AT = ANSWER_AT + ANSWER;
const headOf = at => HEADS_AT + ((at ^ at >>> 16) * 0x9E3779B1 >>> 16 & HEADS - 1);
export const keptBuffer = () => new SharedArrayBuffer(RING_AT + RING);
/// Rows of what was used: entry, thread | 256 when it was only taken ahead. Rows of the last run's list: entry, thread, address and first bytes of its first unit.
// Whether one that was taken ahead was also needed nobody sees; so after eight to sixteen starts (not all in the same one) it has to be asked for again.
const AHEAD = 256, ages = number => 8 + number % 9;
export const NOTE_MS = 10000;      // so often the order in which entries were used is written down
/// What was learned about the program: kind, address, more (engine.mjs, #know), and the newest entry of that moment. OLD: the function at the address should be made
/// anew; entries up to that number are not used any more. The kind is written last.
export const OLD = 5;
const PATIENCE = 3000, TOGETHER = 1 << 20, SOME = 48, HELD = 2 << 20;      // an answer brings along what came after the wanted entry in the last run

/// Two sums over guest bytes, range after range.
export function guestSum(u8, ranges) {
  let a = 0x811c9dc5, b = 0;
  for (let n = 0; n < ranges.length; n += 2) { a = Math.imul(a ^ ranges[n + 1] - ranges[n], 0x9e3779b1); for (let at = ranges[n], end = ranges[n + 1]; at < end; at++) { a = Math.imul(a ^ u8[at], 0x01000193); b = b + a | 0; b ^= b << 7; } }
  return [a >>> 0, b >>> 0];
}
/// {bits, pages, hands, units: [{n, at, inside, instructions, full, loop, gives, ranges, calls, needs, silent}], slots, bytes} -> the entry's bytes
export function pack(m, u8) {
  const units = [];
  for (const u of m.units) {
    const r = u.ranges.findIndex((a, n) => n % 2 === 0 && a <= u.at && u.at < u.ranges[n + 1]), count = Math.min(4, u.ranges[r + 1] - u.at); let first = 0; for (let n = 0; n < count; n++) first |= u8[u.at + n] << 8 * n;
    units.push(u.n, u.at, u.inside, u.instructions, (u.full ? 1 : 0) | (u.loop ? 2 : 0) | (u.gives ? 4 : 0), first, count, ...guestSum(u8, u.ranges), u.ranges.length, u.calls.length, u.needs.length, u.silent.length, ...u.ranges, ...u.calls, ...u.needs, ...u.silent);
  }
  const words = HEAD + units.length + m.slots.length, out = new Uint8Array(4 * words + m.bytes.length), head = new Uint32Array(out.buffer, 0, words);
  head.set([MAGIC, words, m.bytes.length, m.bits | (m.hands ? 256 : 0), m.pages, m.units.length, m.slots.length]);
  let at = HEAD; for (const list of [units, m.slots]) { head.set(list, at); at += list.length; }
  out.set(m.bytes, 4 * words); for (let n = 0; n < m.slots.length; n += 2) out.set([128, 128, 0], 4 * words + (m.slots[n] & 0x7FFFFFFF)); return out;      // without this start's slot numbers the same code is the same entry
}
/// The other way round; `bytes` is a view. Null: it is no entry.
export function unpack(entry) {
  const w = new Uint32Array(entry.buffer, entry.byteOffset, entry.length >> 2); if (w[0] !== MAGIC || 4 * w[1] + w[2] !== entry.length) return null;
  const units = unitsOf(w), [, words, , kind, pages, , slots] = w;
  return {bits: kind & 255, hands: (kind & 256) !== 0, pages, units, slots: w.subarray(units.end, units.end + slots), bytes: entry.subarray(4 * words)};
}
/// Only the units, for the index: `w` has to hold the words before the module. Throws when they cannot be right: the index is made without looking at the sums.
export function unitsOf(w) {
  const units = []; let at = HEAD; if (w[5] > (w.length - HEAD) / UNIT) throw new RangeError('damaged');
  for (let n = 0; n < w[5]; n++) { if (at + UNIT > w.length) throw new RangeError('damaged'); const [k, address, inside, instructions, what, first, count, a, b, ranges, calls, needs, silent] = w.subarray(at, at + UNIT); at += UNIT; const take = n => [...w.subarray(at, at += n)]; units.push({n: k, at: address, inside, instructions, full: (what & 1) !== 0, loop: (what & 2) !== 0, gives: (what & 4) !== 0, first, count, sums: [a, b], ranges: take(ranges), calls: take(calls), needs: take(needs), silent: take(silent)}); }
  if (at > w.length) throw new RangeError('damaged'); units.end = at; return units;
}
export const headWords = w => w[0] === MAGIC ? w[1] : 0;
export const HEAD_WORDS = HEAD;

/// What a guest thread has of it.
export class Kept {
  constructor(shared, tid = 0) { this.who = tid & 255; this.known = new Set(); this.plan = null; this.rest = []; this.next = 0; this.words = new Int32Array(shared, 0, ANSWER_AT / 4); this.u8 = new Uint8Array(shared); this.ahead = new Map(); this.held = 0; this.broken = false; this.reader = Atomics.add(this.words, W.READERS, 1); this.some = 32; this.hits = 0; this.seen = 0; this.told = new Map(); this.olds = new Map(); }
  /// All addresses in the index.
  each(seen) { const all = Atomics.load(this.words, W.ROWS); for (let row = 0; row < all; row++) seen(this.words[ROWS_AT + ROW * row] >>> 0); }
  /// The number of the newest entry, also when it is still on its way.
  newest() { return Atomics.load(this.words, W.NEXT) - 1; }
  /// Something was learned; all threads and later starts shall know it.
  learned(kind, at, more = 0) {
    const {words} = this, number = this.newest(), key = kind * 4294967296 + at; if (this.broken || (kind === OLD ? number <= this.old(at) : this.told.get(key) === more)) return; this.told.set(key, more);
    const n = Atomics.add(words, W.FACTS, 1); if (n >= MOST_FACTS) return; const p = FACTS_AT + FACT * n; words[p + 1] = at; words[p + 2] = more; words[p + 3] = number; Atomics.store(words, p, kind);
  }
  #facts(from, seen) { const {words} = this, all = Math.min(Atomics.load(words, W.FACTS), MOST_FACTS); let n = from; for (; n < all; n++) { const p = FACTS_AT + FACT * n, kind = Atomics.load(words, p); if (kind === 0) break; seen(kind, words[p + 1] >>> 0, words[p + 2] >>> 0, words[p + 3]); } return n; }
  /// All that is known so far, except OLD. For the beginning, before there is any code that was made without it.
  facts(seen) { this.#facts(0, (kind, at, more) => { if (kind !== OLD) { this.told.set(kind * 4294967296 + at, more); seen(kind, at, more); } }); }
  /// Entries up to this number are out of date for the function at this address.
  old(at) { this.seen = this.#facts(this.seen, (kind, of, more, number) => { if (kind === OLD && number > (this.olds.get(of) ?? -1)) this.olds.set(of, number); }); return this.olds.get(at) ?? -1; }
  has(at) {
    const {words} = this; if (this.broken) return false;
    for (let row = Atomics.load(words, headOf(at)) - 1; row >= 0;) { const p = ROWS_AT + ROW * row; if (words[p] >>> 0 === at) return true; row = (words[p + 3] & 0xFFFFFF) - 1; }
    return false;
  }
  /// The entries with a unit that begins at this address, the newest first, if its first bytes are still the same.
  * entries(at, guest) {
    const {words} = this; if (this.broken) return;
    for (let row = Atomics.load(words, headOf(at)) - 1; row >= 0;) {
      const p = ROWS_AT + ROW * row; if (words[p] >>> 0 === at) { const count = words[p + 3] >>> 24; let first = 0; for (let n = 0; n < count; n++) first |= guest[at + n] << 8 * n; if (first === words[p + 2]) yield words[p + 1]; }
      row = (words[p + 3] & 0xFFFFFF) - 1;
    }
  }
  #lock(cell) { for (let n = 0; Atomics.compareExchange(this.words, cell, 0, 1) !== 0; n++) if (Atomics.wait(this.words, cell, 1, PATIENCE) === 'timed-out' || n > 1000) { this.broken = true; return false; } return true; }
  #unlock(cell) { Atomics.store(this.words, cell, 0); Atomics.notify(this.words, cell, 1); }
  #ring() { Atomics.add(this.words, W.BELL, 1); Atomics.notify(this.words, W.BELL); }
  /// A copy of the entry, or null. It stays here for a while, for the case that it does not fit now but later; done(number): it is not needed any more.
  read(number, only = false) {
    this.#used(number, only); const {ahead} = this; if (ahead.has(number)) this.hits++; else { const t = performance.now(); this.#fetch(number); this.fetches = (this.fetches ?? 0) + 1; this.fetchMs = (this.fetchMs ?? 0) + performance.now() - t; }
    return ahead.get(number) ?? null;
  }
  done(number) { const e = this.ahead.get(number); if (e) { this.held -= e.length; this.ahead.delete(number); } }
  #used(number, ahead = false) { if (this.known.has(number)) return; this.known.add(number); const n = Atomics.add(this.words, W.USED, 1), p = USED_AT + 2 * n; if (n < MOST_USED) { this.words[p + 1] = this.who | (ahead ? AHEAD : 0); Atomics.store(this.words, p, number + 1); } }
  /// The next entry that this thread used in the last run, but not yet in this one, and for which look(address, first bytes) says 1; 0: not now, 2: no more. -1: none
  /// at the moment. It goes round in the list, a piece each time.
  planned(look) {
    const {words} = this; if (this.broken) return -1; if (!this.plan) { this.plan = []; const all = Atomics.load(words, W.PLAN); for (let n = 0; n < all; n++) { const p = PLAN_AT + PLAN * n; if (words[p + 1] === this.who) this.plan.push(p); } }
    for (let n = 0; n < 128; n++) {
      if (this.next >= this.plan.length) { this.plan = this.rest; this.rest = []; this.next = 0; return -1; }
      const p = this.plan[this.next++], number = words[p]; if (this.known.has(number)) continue; const what = look(words[p + 2] >>> 0, words[p + 3]); if (what === 1) return number; if (what === 0) this.rest.push(p);
    }
    return -1;
  }
  #fetch(number) {
    const {words, u8, ahead} = this; if (this.broken || !this.#lock(W.READ_LOCK)) return;
    this.some = this.hits * 4 >= this.some ? Math.min(SOME, 2 * this.some) : Math.max(2, this.some >> 1); this.hits = 0;     // more ahead as long as it is of use
    words[W.READER] = this.reader; words[W.WHO] = this.who; words[W.SOME] = this.some; Atomics.store(words, W.NUMBER, number); Atomics.store(words, W.STATE, 1); this.#ring();
    while (Atomics.load(words, W.STATE) === 1) if (Atomics.wait(words, W.STATE, 1, PATIENCE) === 'timed-out') { this.broken = true; return; }      // the lock stays: nobody else shall wait as long
    const all = Atomics.load(words, W.LENGTH), view = new DataView(u8.buffer, ANSWER_AT);
    for (let at = 0; at < all;) { const n = view.getUint32(at, true), length = view.getUint32(at + 4, true); this.done(n); this.held += length; ahead.set(n, u8.slice(ANSWER_AT + at + 8, ANSWER_AT + at + 8 + length)); at += 8 + length + 7 & ~7; }
    Atomics.store(words, W.STATE, 0); this.#unlock(W.READ_LOCK); for (const n of ahead.keys()) { if (this.held <= HELD) break; if (n !== number) this.done(n); }
  }
  /// False: there is no room at the moment, or it is too big; then it is not kept.
  write(entry) {
    const {words, u8} = this, size = 8 + entry.length + 7 & ~7; if (this.broken || entry.length > ANSWER - 8 || Atomics.load(words, W.CLOSED) || !this.#lock(W.WRITE_LOCK)) return false;
    const put = Atomics.load(words, W.PUT), full = (put - Atomics.load(words, W.TAKEN) >>> 0) + size > RING; if (full) Atomics.add(words, W.LOST, 1);
    else { const from = (put >>> 0) % RING; const view = new DataView(u8.buffer); view.setUint32(RING_AT + from, entry.length, true); const number = Atomics.add(words, W.NEXT, 1); view.setUint32(RING_AT + from + 4, number, true); this.#used(number); const at = (from + 8) % RING, fits = Math.min(entry.length, RING - at); u8.set(entry.subarray(0, fits), RING_AT + at); u8.set(entry.subarray(fits), RING_AT); Atomics.store(words, W.PUT, put + size); }
    this.#unlock(W.WRITE_LOCK); if (!full) this.#ring(); return !full;
  }
}

/// The other side: answers and appends, one thing at a time; `store` as in web/store.mjs. Returns when nothing is to be done for a moment: `work` true: call again at once.
export class Keeper {
  constructor(shared, store, sum) { this.sum = sum; this.words = new Int32Array(shared, 0, ANSWER_AT / 4); this.u8 = new Uint8Array(shared); this.view = new DataView(shared); this.store = store; this.known = new Set(); this.order = []; this.lists = new Map(); this.place = new Map(); this.readers = new Map(); this.noted = 0; this.facts = 0; this.notedAt = 0; this.dirty = false; }
  /// The index of what is there. Reads only the beginning of each entry; the whole is looked at when it is used.
  open() {
    const {store} = this, numbers = [...store.entries.keys()].filter(k => /^m\d+$/.test(k)).map(k => Number(k.slice(1))).sort((a, b) => a - b); let few = new Uint8Array(65536);
    for (const n of numbers) {
      Atomics.store(this.words, W.NEXT, n + 1); const length = store.length('m' + n); let head = few.subarray(0, Math.min(length, 4096) & ~3); if (!store.peek('m' + n, head)) continue;
      const words = headWords(new Uint32Array(head.buffer, 0, head.length >> 2)); if (!words || 4 * words > length) continue; if (4 * words > head.length) { if (4 * words > few.length) few = new Uint8Array(8 * words); head = few.subarray(0, 4 * words); if (!store.peek('m' + n, head)) continue; }
      try { this.#index(n, unitsOf(new Uint32Array(head.buffer, 0, words))); } catch { /* damaged: it is never asked for */ }
    }
    for (const [key, e] of store.entries) if (key[0] === 'm') this.known.add(e.sums.join() + ',' + e.length);
    const length = store.length('order'), list = new Uint8Array(Math.max(length, 0)); if (length > 0 && store.read('order', list)) { const w = new Uint32Array(list.buffer); for (let n = 0; n + 3 <= w.length; n += 3) if (store.has('m' + w[n])) this.order.push([w[n], w[n + 1], w[n + 2]]); }
    this.#recall();
    this.#plan(); this.#tell();
  }
  /// The list of the runs before: for whoever asks for one entry (what comes behind it goes along), and in shared memory for `planned`.
  #plan() {
    const {words} = this, first = new Map(), rows = Atomics.load(words, W.ROWS); for (let row = rows - 1; row >= 0; row--) first.set(words[ROWS_AT + ROW * row + 1], ROWS_AT + ROW * row);
    let n = 0; for (const [number, who] of this.order) {
      let list = this.lists.get(who); if (!list) this.lists.set(who, list = []); this.place.set(who + ',' + number, list.length); list.push(number);
      const row = first.get(number); if (row === undefined || n >= MOST_USED) continue; words.set([number, who, words[row], words[row + 2]], PLAN_AT + PLAN * n++);
    }
    Atomics.store(words, W.PLAN, n);
  }
  /// In which order each thread used the entries in this run: [entry, thread, for how many starts nobody needed it]; behind them those of the runs before that were
  /// not touched now. Threads have the same numbers in each start of a program.
  note(now) {
    this.#remember(); const {words} = this, all = Math.min(Atomics.load(words, W.USED), MOST_USED); if (all === this.noted) return; this.noted = all; this.notedAt = now;
    const old = new Map(this.order.map(([number, who, age]) => [who + ',' + number, age])), seen = new Set(), out = [];
    for (let n = 0; n < all; n++) { const number = Atomics.load(words, USED_AT + 2 * n) - 1, what = words[USED_AT + 2 * n + 1], who = what & 255, key = who + ',' + number; if (number < 0) continue; seen.add(key); const age = what & AHEAD ? (old.get(key) ?? 0) + 1 : 0; if (age <= ages(number)) out.push(number, who, age); }
    for (const [number, who, age] of this.order) if (!seen.has(who + ',' + number) && age < ages(number)) out.push(number, who, age + 1);
    this.store.write('order', new Uint8Array(new Uint32Array(out).buffer)); this.dirty = true;
  }
  /// Facts of the starts before. OLD ones only as long as there is an entry that they are about.
  #recall() {
    const {words, store} = this, length = store.length('facts'), list = new Uint8Array(Math.max(length, 0)); if (length <= 0 || !store.read('facts', list)) return;
    const w = new Uint32Array(list.buffer), least = new Map(), rows = Atomics.load(words, W.ROWS); for (let row = 0; row < rows; row++) { const p = ROWS_AT + ROW * row, at = words[p] >>> 0; least.set(at, Math.min(least.get(at) ?? Infinity, words[p + 1])); }
    let n = 0; for (let k = 0; k + FACT <= w.length && n < MOST_FACTS >> 1; k += FACT) { if (w[k] === OLD && !(least.get(w[k + 1]) <= w[k + 3])) continue; words.set(w.subarray(k, k + FACT), FACTS_AT + FACT * n++); } this.facts = n; Atomics.store(words, W.FACTS, n);
  }
  #remember() {
    const {words} = this, all = Math.min(Atomics.load(words, W.FACTS), MOST_FACTS); if (all === this.facts) return; const kept = new Map(); this.facts = all;
    for (let n = 0; n < all; n++) { const p = FACTS_AT + FACT * n; if (Atomics.load(words, p) !== 0) kept.set(words[p] * 4294967296 + (words[p + 1] >>> 0), n); }      // a later one takes the place of an earlier one
    const out = new Uint32Array(FACT * kept.size); let k = 0; for (const n of kept.values()) out.set(words.subarray(FACTS_AT + FACT * n, FACTS_AT + FACT * n + FACT), FACT * k++); this.store.write('facts', new Uint8Array(out.buffer)); this.dirty = true;
  }
  #index(number, units) {
    const {words} = this;
    for (const u of units) { const row = Atomics.load(words, W.ROWS); if (row >= MOST_ROWS) return; const p = ROWS_AT + ROW * row; words[p] = u.at; words[p + 1] = number; words[p + 2] = u.first; const head = headOf(u.at); words[p + 3] = Atomics.load(words, head) | u.count << 24; Atomics.store(words, W.ROWS, row + 1); Atomics.store(words, head, row + 1); }
  }
  #tell() { const {words, store} = this; Atomics.store(words, W.BYTES, Math.min(store.bytes, 0x7FFFFFFF)); Atomics.store(words, W.ENTRIES, store.entries.size); Atomics.store(words, W.DAMAGED, store.damaged); }
  /// One step. False: there is nothing to do.
  step() {
    const {words, u8, store} = this;
    if (Atomics.load(words, W.STATE) === 1) {
      const first = Atomics.load(words, W.NUMBER), list = this.lists.get(words[W.WHO]) ?? [], place = this.place.get(words[W.WHO] + ',' + first), who = words[W.READER], some = Math.min(words[W.SOME], SOME); let at = 0, to = this.readers.get(who); if (!to) this.readers.set(who, to = {bytes: 0, sent: new Map()});
      const put = n => {
        const key = 'm' + n, length = store.length(key), size = 8 + length + 7 & ~7; if (length < 0 || at + size > ANSWER || at && at + size > TOGETHER) return;
        const own = new Uint8Array(length); if (!store.read(key, own)) return;
        this.view.setUint32(ANSWER_AT + at, n, true); this.view.setUint32(ANSWER_AT + at + 4, length, true); u8.set(own, ANSWER_AT + at + 8); at += size; to.bytes += length; to.sent.set(n, to.bytes);
      };
      put(first); for (let k = 1, all = 1; k < 4 * some && all < some; k++) { const n = place === undefined ? first + k : list[place + k]; if (n === undefined) break; if (!(to.bytes - to.sent.get(n) < HELD)) { put(n); all++; } }      // what he got lately he still has
      Atomics.store(words, W.LENGTH, at); Atomics.store(words, W.STATE, 2); Atomics.notify(words, W.STATE); return true;
    }
    const taken = Atomics.load(words, W.TAKEN);
    if (taken !== Atomics.load(words, W.PUT)) {
      const from = (taken >>> 0) % RING, length = this.view.getUint32(RING_AT + from, true), number = this.view.getUint32(RING_AT + from + 4, true), at = (from + 8) % RING, own = new Uint8Array(length), fits = Math.min(length, RING - at);
      own.set(u8.subarray(RING_AT + at, RING_AT + at + fits)); own.set(u8.subarray(RING_AT, RING_AT + length - fits), fits); Atomics.store(words, W.TAKEN, taken + (8 + length + 7 & ~7));
      const mine = this.sum(own).join() + ',' + length; if (this.known.has(mine)) return true;
      if (store.write('m' + number, own)) { this.dirty = true; this.known.add(mine); this.#index(number, unitsOf(new Uint32Array(own.buffer, 0, new Uint32Array(own.buffer, 0, 2)[1]))); } else if (store.closed) Atomics.store(words, W.CLOSED, 1);
      this.#tell(); return true;
    }
    return false;
  }
  flush(now = this.notedAt + NOTE_MS) { if (now - this.notedAt >= NOTE_MS) this.note(now); if (this.dirty) { this.dirty = false; this.store.flush(); } Atomics.store(this.words, W.FLUSH, 0); }
}
