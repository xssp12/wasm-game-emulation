// The VA layer of a TRANSLATED space. The guest's mappings (Linux semantics: hints, MAP_FIXED,
// FIXED_NOREPLACE, PROT_NONE reservations, mprotect, munmap, mremap, madvise, brk) live here at 47-bit virtual addresses (VAs). The box
// (the space's WebAssembly memory, an AddressSpace of box addresses below 4 GiB) holds only what has contents.
// - A VA chunk (1 MiB) with contents gets one box chunk; every page keeps its offset in it: box = boxChunk << 20 | (VA & 0xfffff). A box
//   chunk backs one VA chunk (`vaOf`, the reverse map).
// - A VMA has contents ("backed") when it maps a file or was ever accessible; an anonymous PROT_NONE VMA that never was (a reservation)
//   takes no box. Contents survive mprotect to PROT_NONE and back; munmap and a new mapping over a range end them.
// - Each backed piece of a VMA within one chunk is an ordinary box record, so the box machinery (zero map, permissions, access table,
//   coherence, code hooks) is unchanged. Box records made here carry `va: true`.
// - Placement: a VA chunk below the box limit gets the box chunk at its own address when that one backs nothing else (IDENTITY): today's
//   layout, so the kernel's own placements (ELF, stack, non-fixed maps) and today's direct units keep working. Any other VA chunk gets a
//   free box chunk from the top of the box down, which keeps the low box free for identity placements. Such NON-IDENTITY chunks are
//   reserved: the box's findFree (the kernel's placements) skips them.
// - Units are still direct (a unit's address is a box offset), so only identity pieces are guest box records (box.map). A
//   non-identity piece is a kernel-only box record (box.mapInternal: no guest VMA, so its access-table bytes are 0): the kernel's copies
//   reach it, a direct unit cannot, and its fault reaches chain-exits, which ends the run typed (PT_NEEDS_TRANSLATED_UNITS).
// - T1 / T2: the page table the compiled code would read, kept as typed arrays in the box: T1 one u32 per
//   4 GiB of VA (2^15 entries) naming a T2 page (index + 1); a T2 page 4,096 u32, each the box chunk + 1 (0: no contents).
import {MAP, PROT} from '../../abi/consts.mjs';
import {AddressSpace} from './address-space.mjs';
import {sharedLayout, findVa} from './memory-group.mjs';
const PAGE = 4096, CHUNK = 1048576, LOW = 65536, BASE = 268435456;
export const USER_TOP = 140737488351232;        // TASK_SIZE_MAX of x86-64 Linux with 4-level paging: 0x7ffffffff000
const MMAP_TOP = 0x7f0000000000;                 // the top of the high non-fixed placements
// The page table in the box, at fixed addresses (word indices); the poison chunk 3 has no record.
export const PT = Object.freeze({tables: 0x100000, tablesBytes: 0x200000, t1: 0x100000 / 4, epoch: 0x120040 / 4, t2: 0x121000 / 4, pages: 64, poisonChunk: 3});
const KERNEL_CHUNK = -2;                         // vaOf: a box chunk the kernel holds (the tables, the poison chunk)
const round = n => Math.ceil(n / PAGE) * PAGE;
const chunkOf = address => Math.floor(address / CHUNK);
export class VaTranslationError extends Error {
  constructor(code, message, detail = {}) { super(message); this.name = 'VaTranslationError'; this.code = code; Object.assign(this, detail); }
}

export class VaLayer {
  constructor(box, from = null) {
    this.box = box; box.va = this;
    this.vmas = from ? from.vmas.map(v => ({...v})) : [];                  // sorted, disjoint: {start, end, owner, prot, flags, name, file, offset, backed}
    this.chunks = new Map(from ? from.chunks : []);                        // VA chunk -> box chunk
    this.vaOf = from ? from.vaOf.slice() : new Int32Array(4096).fill(-1);  // box chunk -> VA chunk (-1: backs nothing)
    // in a memory group the box chunk tables are the group's; this layer records itself as the owner of each chunk it holds
    const group = box.group ?? null; this.ownerOf = null; this.id = 0;
    if (group) {
      this.id = group.nextLayer++; this.ownerOf = group.ownerOf;
      if (from) { for (let b = 0; b < 4096; b++) if (from.vaOf[b] !== -1 && (from.ownerOf === null || from.ownerOf[b] === from.id || from.vaOf[b] === KERNEL_CHUNK && from.ownerOf[b] === -1)) { group.vaOf[b] = from.vaOf[b]; group.ownerOf[b] = from.ownerOf && from.ownerOf[b] === from.id ? this.id : -1; } }
      this.vaOf = group.vaOf;
    }
    this.nextPage = from ? from.nextPage : 1;                              // the next free T2 page (page 0 is all zeros)
    this.buffer = null; this.words = null;
    this.version = 0;
    this.mayMove = false;                                                   // set by chain-dispatch around a decrease's handler
    // The box's own placements skip the non-identity chunks (an instance override: direct spaces never get one).
    const findFree = AddressSpace.prototype.findFree;
    // the tables' kernel record (chunks 1-2) and the poison chunk (3), held from the box's other users and from identity placement
    for (let b = 1; b <= PT.poisonChunk; b++) this.vaOf[b] = KERNEL_CHUNK;
    // this space's tables, at its space block + PT.tables
    const sb = box.spaceBlock ?? 0, AFTER = 0xD00000;   // the tables after the space block (0xD0D000 bytes): T1 at sb + 0xE00000
    this.tables = sb + PT.tables + AFTER; this.t1 = sb / 4 + PT.t1 + AFTER / 4; this.t2 = sb / 4 + PT.t2 + AFTER / 4; this.epochWord = sb / 4 + PT.epoch + AFTER / 4;
    for (let b = Math.floor(this.tables / CHUNK); b < (this.tables + PT.tablesBytes) / CHUNK; b++) { this.vaOf[b] = KERNEL_CHUNK; if (this.ownerOf) this.ownerOf[b] = this.id; }   // this layer's tables
    if (!box.records.some(r => r.name === '[va tables]')) {
      const mapped = box.mapInternal(0, this.tables, PT.tablesBytes, 3, MAP.FIXED | MAP.ANONYMOUS, '[va tables]', null, 0, true);
      if (mapped !== this.tables) throw new VaTranslationError('PT_TABLES', 'the page table chunks are taken', {mapped});
    }
    if (from) new Uint8Array(box.memory.buffer).set(new Uint8Array(from.box.memory.buffer, from.tables, 0x121000 - PT.tables + PT.pages * 16384), this.tables);   // from the parent's own base
    box.findFree = (low, high, start, length, step) => {
      for (let tries = 0; tries < 8192; tries++) {
        const at = findFree.call(box, low, high, start, length, step);
        if (at < 0) return at;
        let hit = this.#reservedIn(at, at + round(length));
        if (hit < 0 && this.box.group && this.box.group.spaces.size > 1) hit = this.#groupHit(at, at + round(length), step);
        if (hit < 0) return at;
        start = step > 0 ? (hit + 1) * CHUNK : hit * CHUNK - round(length);
      }
      return -12;
    };
  }
  // in a shared memory a box placement (thread blocks, ELF images, stacks) avoids a box chunk another space holds (a
  // record of it, or a chunk another layer backs). The VA check of placements mapped at their own VA is findLow's (memory-group.mjs)
  #groupHit(start, end, step) {
    for (let b = chunkOf(start); b < Math.ceil(end / CHUNK) && b < 4096; b++) if (!this.#ownChunk(b) || (this.ownerOf[b] !== -1 && this.ownerOf[b] !== this.id)) return b;
    return -1;
  }
  // the first non-identity (reserved) box chunk in [start, end), or -1
  // PT_SPLIT slow path: the box chunk right above a non-identity VA chunk is kept from the
  // kernel's placements too, so a crossing access out of that chunk has its bounce room (thread blocks went there under ThousandsOfThreads)
  #reservedIn(start, end) {
    for (let b = chunkOf(start); b < Math.ceil(end / CHUNK) && b < 4096; b++) {
      if (this.vaOf[b] !== -1 && this.vaOf[b] !== b) return b;
      if (b > 0 && this.vaOf[b - 1] >= 0 && this.vaOf[b - 1] !== b - 1) return b;
    }
    return -1;
  }
  get limit() { return USER_TOP; }
  clone(box) { return new VaLayer(box, this); }

  // ---- VMAs ----
  covering(address) { return this.vmas.find(v => v.start <= address && address < v.end) ?? null; }
  free(start, end) { return !this.vmas.some(v => v.start < end && v.end > start); }
  #covered(start, end) { let at = start; for (const v of this.vmas) { if (v.end <= at) continue; if (v.start > at) return false; at = v.end; if (at >= end) return true; } return at >= end; }
  #piece(v, start, end) { return {...v, start, end, offset: v.file ? v.offset + start - v.start : v.offset}; }
  #insert(v) { this.vmas.push(v); this.vmas.sort((a, b) => a.start - b.start); this.version++; }
  // split VMAs at `at` (so a range operation sees whole VMAs only)
  #split(at) {
    const index = this.vmas.findIndex(v => v.start < at && at < v.end);
    if (index >= 0) { const v = this.vmas[index]; this.vmas.splice(index, 1, this.#piece(v, v.start, at), this.#piece(v, at, v.end)); }
  }
  // a free VA range of `length` for a non-fixed mapping: the box's placement (identity, below 4 GiB, as in a direct space), moved past VMAs
  // that have no box record (reservations)
  // When nothing there is free (a program may reserve everything below 4 GiB), top-down below MMAP_TOP, as Linux places non-fixed mappings below its
  // mmap base; such a mapping gets non-identity chunks.
  #place(length) {
    let from = BASE;
    if (sharedLayout(this.box)) { const at = findVa(this.box, length, PAGE); if (at >= 0) return at; from = Infinity; }   // the process's own layout; else top-down below MMAP_TOP
    for (let tries = 0; tries < 65536; tries++) {
      const at = this.box.findFree(BASE, this.box.limit, from, length, PAGE);
      if (at < 0) break;
      const v = this.vmas.find(r => r.start < at + length && r.end > at);
      if (!v) return at;
      from = round(v.end);
    }
    let top = MMAP_TOP;
    for (let index = this.vmas.length - 1; index >= -1; index--) {
      const v = index >= 0 ? this.vmas[index] : null, floor = v ? v.end : 4294967296;
      if (v && v.start >= top) continue;
      if (top - floor >= length) return top - length;
      if (!v) break;
      top = Math.min(top, v.start);
    }
    return -12;
  }

  // ---- box chunks ----
  #words() { const b = this.box.memory.buffer; if (b !== this.buffer) { this.buffer = b; this.words = new Int32Array(b); } return this.words; }
  // a T2 entry in the box (a T1 page on first use). Units read them with plain loads; an entry is published before the box record's
  // access bytes (its phase 2), so a unit that passes the access check sees the data.
  #setEntry(c, value) {
    const w = this.#words(), i = Math.floor(c / 4096), j = c % 4096;
    let page = Atomics.load(w, this.t1 + i);
    if (!page) { if (!value) return; page = this.nextPage++; Atomics.store(w, this.t1 + i, page); }
    Atomics.store(w, this.t2 + page * 4096 + j, value);
  }
  #pageFor(c) { return Atomics.load(this.#words(), this.t1 + Math.floor(c / 4096)) || (this.nextPage < PT.pages ? this.nextPage : 0); }
  entry(c) { const w = this.#words(), page = Atomics.load(w, this.t1 + Math.floor(c / 4096)); return page ? Atomics.load(w, this.t2 + page * 4096 + c % 4096) >>> 0 : 0; }
  get epoch() { return Atomics.load(this.#words(), this.epochWord); }
  // box chunks for the `count` consecutive VA chunks from `c` (none backed yet): identity for each that can have it; the rest as one
  // ascending run of free box chunks, the highest such run, so a mapping stays contiguous in the box; one chunk at a time if no run fits
  #allocate(c, count) {
    const top = Math.floor(this.box.limit / CHUNK), set = (va, b) => { this.chunks.set(va, b); this.vaOf[b] = va; if (this.ownerOf) this.ownerOf[b] = this.id; this.#setEntry(va, b + 1); };
    for (let k = 0; k < count; k++) if (!this.#pageFor(c + k)) return -12;                  // no T2 page left
    const usable = b => b >= 1 && b < top && this.vaOf[b] === -1 && this.box.free(b * CHUNK, (b + 1) * CHUNK);
    // PT_SPLIT: a backed neighbour's next box chunks first, then identity (identity first split a growing mapping)
    // next to a backed neighbour, so separately mapped adjacent VMAs stay contiguous in the box
    const before = this.chunks.get(c - 1), after = this.chunks.get(c + count);
    for (const start of [before !== undefined ? before + 1 : -1, after !== undefined ? after - count : -1]) {
      if (start < 1) continue;
      let k = 0; while (k < count && usable(start + k)) k++;
      if (k === count) { for (k = 0; k < count; k++) set(c + k, start + k); return 0; }
    }
    if (this.mayMove && (before !== undefined || after !== undefined)) {
      const moved = this.#relocate(c, count);
      if (moved.status < 0) return moved.status;
      if (moved.start !== null) { for (let k = 0; k < count; k++) set(c + k, moved.start + k); return 0; }
    }
    if (before !== undefined || after !== undefined) this.splits = (this.splits ?? 0) + 1;   // PT_SPLIT: a backed neighbour that could not be followed (the mapping is split in the box)
    if (c + count <= top && Array.from({length: count}, (_, k) => this.vaOf[c + k] === -1 && this.#ownChunk(c + k) && (!sharedLayout(this.box) || this.box.free((c + k) * CHUNK, (c + k + 1) * CHUNK))).every(Boolean)) { /* identity only onto a box chunk no other space of the group has a record in */ for (let k = 0; k < count; k++) set(c + k, c + k); return 0; }
    // PT_SPLIT: a new run gets 8 free box chunks above it when there is room, so it can grow upward and stay contiguous
    for (let b = top - count - 8; b >= 1; b--) {
      let k = 0; while (k < count + 8 && usable(b + k)) k++;
      if (k === count + 8) { for (k = 0; k < count; k++) set(c + k, b + k); return 0; }
    }
    // PT_SPLIT slow path (amendment 2): a run with a free box chunk right above it first, so an access out of its last chunk has bounce room
    for (const room of [true, false]) for (let b = top - count; b >= 1; b--) {
      let k = 0; while (k < count && usable(b + k)) k++;
      if (k === count && (!room || b + count < top && usable(b + count))) { for (k = 0; k < count; k++) set(c + k, b + k); return 0; }
    }
    for (let k = 0; k < count; k++) {
      let b = top - 1; while (b >= 1 && !usable(b)) b--;
      if (b < 1) return -12;
      set(c + k, b);
    }
    return 0;
  }
  // a chunk whose box chunk holds no record of this layer any more backs nothing again
  #release(c) {
    const b = this.chunks.get(c);
    if (b === undefined || this.box.records.some(r => r.va && r.start < (b + 1) * CHUNK && r.end > b * CHUNK)) return;
    this.chunks.delete(c); this.vaOf[b] = -1; if (this.ownerOf) this.ownerOf[b] = -1; this.#setEntry(c, 0);
    Atomics.add(this.#words(), this.epochWord, 1);                               // every unit's cached translations are stale now
  }
  // [start, end) of one VMA, chunk by chunk: [VA low, VA high, box low, identity]
  #pieces(start, end) {
    const out = [];
    for (let at = start; at < end;) {
      const c = chunkOf(at), to = Math.min(end, (c + 1) * CHUNK), b = this.chunks.get(c);
      out.push([at, to, b === undefined ? -1 : b * CHUNK + (at - c * CHUNK), b === c]); at = to;
    }
    return out;
  }
  // give [start, end) of VMA `v` its box records
  #back(owner, v, start, end, staging) {
    for (let at = start; at < end;) {
      const c = chunkOf(at), to = Math.min(end, (c + 1) * CHUNK);
      if (!this.chunks.has(c)) {
        let count = 1; while (c + count < Math.ceil(end / CHUNK) && !this.chunks.has(c + count)) count++;
        const status = this.#allocate(c, count); if (status < 0) return status;
      }
      const b = this.chunks.get(c);
      const boxAt = b * CHUNK + (at - c * CHUNK), offset = v.file ? v.offset + at - v.start : 0;
      const flags = (v.flags | MAP.FIXED) & ~MAP.FIXED_NOREPLACE;
      const mapped = this.box.map(owner, boxAt, to - at, v.prot, flags, v.name, v.file, offset, false, staging);   // a guest record (mode-t units)
      if (mapped < 0) { this.#release(c); return mapped; }
      this.box.covering(boxAt).va = true;
      at = to;
    }
    return 0;
  }
  // the runs next to [c, c + count) (backed VA chunks whose box chunks are contiguous with the next one inward) and the new chunks as
  // one free box span; {start: the new chunks' first box chunk, or null when nothing moved, status}
  #relocate(c, count) {
    const top = Math.floor(this.box.limit / CHUNK);
    let lo = c, hi = c + count;
    while (this.chunks.has(lo - 1) && (lo === c || this.chunks.get(lo - 1) === this.chunks.get(lo) - 1)) lo--;
    while (this.chunks.has(hi) && (hi === c + count || this.chunks.get(hi) === this.chunks.get(hi - 1) + 1)) hi++;
    const moving = [];
    for (let k = lo; k < hi; k++) if (k < c || k >= c + count) moving.push(k);
    if (!moving.length) return {start: null, status: 0};
    const movable = k => this.chunks.get(k) !== k && this.#live().every(v => !v.backed || v.end <= k * CHUNK || v.start >= (k + 1) * CHUNK ||
      (!v.file && !(v.flags & MAP.SHARED) && !(v.prot & PROT.EXEC))) && this.#onlyPieces(k) && !this.#holdsCode(k);   // code never moves
    if (!moving.every(movable)) return {start: null, status: 0};
    const span = hi - lo, usable = b => b > PT.poisonChunk && b < top && this.vaOf[b] === -1 && this.box.free(b * CHUNK, (b + 1) * CHUNK);
    let to = -1;
    for (let b = top - span; b > PT.poisonChunk && to < 0; b--) { let k = 0; while (k < span && usable(b + k)) k++; if (k === span) to = b; }
    if (to < 0) return {start: null, status: 0};
    for (const k of moving) { const status = this.#move(k, to + k - lo); if (status < 0) throw new VaTranslationError('PT_MOVE_FAILED', 'a chunk move failed after its check', {chunk: k, status}); }
    this.moves = (this.moves ?? 0) + moving.length;
    return {start: to + c - lo, status: 0};
  }
  // VA chunk k's box chunk holds registered code (a unit compiled from it names that box address): never moved, fail-closed
  #holdsCode(k) { const b = this.chunks.get(k); return (this.box.registry?.ranges ?? []).some(r => r.start < (b + 1) * CHUNK && r.end > b * CHUNK); }
  // the VMAs and the one map() is backing (inserted after its chunks are backed, so a move during its own backing sees it here)
  #live() { return this.inProgress ? [...this.vmas, this.inProgress] : this.vmas; }
  // every box record in VA chunk k's box chunk is one of k's backed VMA pieces, at its own box address (so #move can end them all)
  #onlyPieces(k) {
    const b = this.chunks.get(k), base = k * CHUNK;
    const pieces = this.#live().filter(v => v.backed && v.start < base + CHUNK && v.end > base).map(v => [b * CHUNK + Math.max(v.start, base) - base, b * CHUNK + Math.min(v.end, base + CHUNK) - base]);
    return this.box.records.every(r => r.end <= b * CHUNK || r.start >= (b + 1) * CHUNK || r.va && pieces.some(([lo, hi]) => r.start >= lo && r.end <= hi));
  }
  // VA chunk k's contents to box chunk b (free): its pieces' records ended and made again there, the bytes copied. Checked first
  // (#onlyPieces); a failure after that is a typed end, never a half-moved chunk.
  #move(k, b) {
    const from = this.chunks.get(k), base = k * CHUNK;
    const pieces = this.#live().filter(v => v.backed && v.start < base + CHUNK && v.end > base).map(v => [v, Math.max(v.start, base), Math.min(v.end, base + CHUNK)]);
    const saved = new Uint8Array(this.box.memory.buffer).slice(from * CHUNK, (from + 1) * CHUNK);
    for (const [v, lo, hi] of pieces) { const status = this.#unback(v.owner, lo, hi); if (status < 0) return status; }
    if (this.chunks.has(k)) return -16;                                    // the old chunk still holds a record: not moved
    this.chunks.set(k, b); this.vaOf[b] = k; if (this.ownerOf) this.ownerOf[b] = this.id; this.#setEntry(k, b + 1);
    for (const [v, lo, hi] of pieces) {
      const status = this.#back(v.owner, v, lo, hi, null); if (status < 0) return status;
      const at = b * CHUNK + lo - base, marked = this.box.zero.mark(at, at + hi - lo); if (marked < 0) return marked;
      new Uint8Array(this.box.memory.buffer).set(saved.subarray(lo - base, hi - base), at);
    }
    return 0;
  }
  // end the contents of [start, end) (box records of this layer only)
  #unback(owner, start, end) {
    for (const [lo, hi, boxAt, identity] of this.#pieces(start, end)) {
      if (boxAt < 0) continue;
      const status = this.box.unmap(owner, boxAt, hi - lo);
      if (status < 0) return status;
      this.#release(chunkOf(lo));
    }
    return 0;
  }
  #remove(owner, start, end) {
    this.#split(start); this.#split(end);
    for (const v of this.vmas.filter(r => r.start >= start && r.end <= end)) {
      if (v.backed) { const status = this.#unback(owner, v.start, v.end); if (status < 0) return status; }
    }
    this.vmas = this.vmas.filter(r => !(r.start >= start && r.end <= end)); this.version++;
    return 0;
  }

  // ---- the guest's mapping calls (results as Linux's) ----
  map(owner, address, length, prot, flags, name = '', file = null, offset = 0, kernel = false, staging = null) {
    if (!Number.isSafeInteger(length) || length <= 0 || round(length) > USER_TOP || !Number.isSafeInteger(offset) || offset < 0 || offset % PAGE) return -22;
    if (!Number.isInteger(prot) || prot < 0 || (prot & ~7)) return -22;
    length = round(length);
    const fixed = (flags & (MAP.FIXED | MAP.FIXED_NOREPLACE)) !== 0;
    if (fixed) {
      if (address % PAGE) return -22;
      if (address < LOW || address + length > USER_TOP) return -12;
      if ((flags & MAP.FIXED) === 0 && !this.free(address, address + length)) return -17;
    } else {
      const hint = Math.floor(address / PAGE) * PAGE;
      address = address && hint >= LOW && hint + length <= USER_TOP && this.free(hint, hint + length) ? hint : this.#place(length);
      if (address < 0) return address;
    }
    const end = address + length;
    const removed = this.#remove(owner, address, end); if (removed < 0) return removed;
    const v = {start: address, end, owner, prot, flags, name, file, offset, backed: !!file || prot !== 0};
    if (v.backed) {
      this.inProgress = v;                                                  // #live
      try { const status = this.#back(owner, v, address, end, staging); if (status < 0) { this.#unback(owner, address, end); return status; } }
      finally { this.inProgress = null; }
    }
    this.#insert(v);
    return address;
  }
  unmap(owner, address, length) {
    if (address < 0 || address % PAGE || !Number.isSafeInteger(length) || length <= 0) return -22;
    return this.#remove(owner, address, Math.min(USER_TOP, address + round(length)));
  }
  protect(owner, address, length, prot) {
    if (address < 0 || address % PAGE || !Number.isSafeInteger(length) || length < 0 || !Number.isInteger(prot) || (prot & ~7)) return -22;
    if (!length) return 0;
    const end = address + round(length);
    if (end > USER_TOP || !this.#covered(address, end)) return -12;
    this.#split(address); this.#split(end);
    for (const v of this.vmas.filter(r => r.start >= address && r.end <= end)) {
      if (v.backed) {
        for (const [lo, hi, boxAt, identity] of this.#pieces(v.start, v.end)) {
          const status = this.box.protect(owner, boxAt, hi - lo, prot);
          if (status < 0) return status;
        }
        v.prot = prot;
      } else {
        v.prot = prot;
        if (prot) { v.backed = true; const status = this.#back(owner, v, v.start, v.end, null); if (status < 0) return status; }
      }
    }
    this.version++;
    return 0;
  }
  remap(owner, address, oldLength, newLength, flags, fixedAddress = 0) {
    if (address % PAGE || !Number.isSafeInteger(oldLength) || oldLength <= 0 || !Number.isSafeInteger(newLength) || newLength <= 0 ||
        flags & ~3 || flags & 2 && !(flags & 1)) return -22;
    const v = this.covering(address);
    oldLength = round(oldLength); newLength = round(newLength);
    if (!v || v.owner !== owner || v.end < address + oldLength) return -14;
    if (newLength <= oldLength && !(flags & 2)) {
      const cut = newLength < oldLength ? this.unmap(owner, address + newLength, oldLength - newLength) : 0;
      return cut < 0 ? cut : address;
    }
    if (!(flags & 2) && address + newLength <= USER_TOP && this.free(address + oldLength, address + newLength)) {
      // the VMA grows (Linux keeps one VMA, and a later mremap of the whole range needs it); v ends at the old range's end, since the
      // pages after it are free
      if (v.backed) { const status = this.#back(owner, v, v.end, address + newLength, null); if (status < 0) return status; }
      v.end = address + newLength; this.version++;
      return address;
    }
    if (!(flags & 1)) return -12;
    if (v.file && (v.flags & MAP.SHARED)) return -12;                     // a shared file mapping does not move (coherence keeps box records)
    const target = flags & 2 ? fixedAddress : this.#place(newLength);
    if (target < 0) return target;
    if (target % PAGE) return -22;
    if (target < address + oldLength && target + newLength > address) return -22;
    const keep = Math.min(oldLength, newLength), copy = new Uint8Array(keep);
    if (v.backed) {
      let done = 0;
      for (const [lo, hi, boxAt] of this.#pieces(address, address + keep)) { copy.set(new Uint8Array(this.box.memory.buffer, boxAt, hi - lo), done); done += hi - lo; }
    }
    // the new range is anonymous with the old bytes copied in (a private file mapping's contents move with it), then gets the old protection
    const mapped = this.map(owner, target, newLength, v.backed ? PROT.READ | PROT.WRITE : v.prot, MAP.FIXED | MAP.ANONYMOUS | (v.flags & MAP.PRIVATE), v.name);
    if (mapped < 0) return mapped;
    if (v.backed) {
      let done = 0;
      for (const [lo, hi, boxAt] of this.#pieces(target, target + keep)) { new Uint8Array(this.box.memory.buffer, boxAt, hi - lo).set(copy.subarray(done, done + hi - lo)); this.box.zero.mark(boxAt, boxAt + hi - lo); done += hi - lo; }
    }
    const removed = this.unmap(owner, address, oldLength); if (removed < 0) return removed;
    const restored = v.backed ? this.protect(owner, target, newLength, v.prot) : 0;
    if (restored < 0) return restored;
    return target;
  }
  advise(owner, address, length, advice) {
    if (address < 0 || address % PAGE || !Number.isSafeInteger(length) || length < 0) return -22;
    if (advice !== 4) return 0;                                           // MADV_DONTNEED: private anonymous contents read as zero again
    const end = Math.min(USER_TOP, address + round(length)), bytes = new Uint8Array(this.box.memory.buffer);
    for (const v of this.vmas) {
      if (!v.backed || v.owner !== owner || v.file || v.flags & MAP.SHARED) continue;
      const from = Math.max(address, v.start), to = Math.min(end, v.end);
      if (from >= to) continue;
      for (const [lo, hi, boxAt, identity] of this.#pieces(from, to)) {
        { const status = this.box.advise(owner, boxAt, hi - lo, 4); if (status < 0) return status; continue; }
        const status = this.box.zero.clear(boxAt, boxAt + hi - lo, (a, b) => { bytes.fill(0, a, b); return 0; }); if (status < 0) return status;
        if (v.prot & 6) this.box.zero.mark(boxAt, boxAt + hi - lo);
        if (v.prot & PROT.EXEC) this.box.registry?.notifyWrite(boxAt, boxAt + hi - lo, bytes);
      }
    }
    return 0;
  }

  // ---- the kernel's guest accesses ----
  // admission of a kernel copy at a guest pointer: every page in a VMA that allows the direction (x86: a writable page is readable)
  admit(address, length, direction) {
    if (direction !== 'read' && direction !== 'write') return -22;
    if (!Number.isSafeInteger(address) || address < 0 || !Number.isSafeInteger(length) || length < 0 || address + length > USER_TOP) return -14;
    let at = address; const end = address + length;
    while (at < end) {
      const v = this.covering(at);
      if (!v || !(v.prot & (direction === 'write' ? 2 : 3)) || !v.backed) return -14;
      at = v.end;
    }
    return 0;
  }
  // the box pieces of [address, address + length), split at chunk edges; null when a part has no contents
  boxRanges(address, length) {
    const out = [];
    for (const [lo, hi, boxAt] of this.#pieces(address, address + length)) { if (boxAt < 0) return null; out.push([boxAt, hi - lo]); }
    return out;
  }
  // the box pieces of the parts of [address, address + length) whose chunks have a box chunk (for the box-record services: coherence)
  backedRanges(address, length) { return this.#pieces(address, address + length).filter(p => p[2] >= 0).map(([lo, hi, boxAt]) => [boxAt, hi - lo]); }
  // the box address of [address, address + length) when it lies in one chunk with contents; otherwise a typed error (never a guess)
  at(address, length = 1) {
    const c = chunkOf(address), b = this.chunks.get(c);
    if (b === undefined || chunkOf(address + Math.max(1, length) - 1) !== c) throw new VaTranslationError('PT_SPLIT', 'a guest range that is not inside one backed 1 MiB chunk', {address, length});
    return b * CHUNK + (address - c * CHUNK);
  }
  // code at VA `address`: its box address and the bytes readable from it through VA chunks whose box chunks follow on (this chunk and
  // at most the next), or null when the chunk has no contents. A unit is never compiled past `limit`.
  codeSource(address) {
    if (!Number.isSafeInteger(address) || address < 0) return null;
    const c = chunkOf(address), b = this.chunks.get(c);
    if (b === undefined) return null;
    const next = this.chunks.get(c + 1) === b + 1 ? 2 : 1;
    return {box: b * CHUNK + (address - c * CHUNK), limit: (c + next) * CHUNK - address};
  }
  // box address -> VA, or -1
  vaAt(boxAddress) { const b = chunkOf(boxAddress), c = b < 4096 && (!this.ownerOf || this.ownerOf[b] === this.id) ? this.vaOf[b] : -1; return c < 0 ? -1 : c * CHUNK + (boxAddress - b * CHUNK); }   // only this layer's chunks
  // the layer leaves its group: every box chunk it holds (its tables included) is free for the group's other layers
  // true when no other space of the box's group has a record in box chunk b (its block, its tables or its mappings)
  #ownChunk(b) { const group = this.box.group; if (!group || group.spaces.size < 2) return true; for (const space of group.spaces) if (space !== this.box && space.records.some(r => r.start < (b + 1) * CHUNK && r.end > b * CHUNK)) return false; return true; }
  dispose() { if (!this.ownerOf) return; for (let b = 0; b < 4096; b++) if (this.ownerOf[b] === this.id) { this.vaOf[b] = -1; this.ownerOf[b] = -1; } }
  identity(address) { const c = chunkOf(address); return this.chunks.get(c) === c; }
  // the guest rows (VMAs) of one owner for the classifier, sorted
  rows(owner) { return this.vmas.filter(v => v.owner === owner || v.owner === 0).map(({start, end, prot}) => ({start, end, prot})); }
  // PT_SPLIT slow path: the reference's one-instruction unit reaches the bytes past a chunk's end at the
  // FIRST piece's box chunk + 1. When that box chunk is free, the far piece's bytes are copied there for the instruction (true), and
  // settleBounces() copies a store's bytes back and zeroes the bounce afterwards. Otherwise false (the caller ends with PT_SPLIT).
  #bounce(kind, ranges) {
    if (ranges.length !== 2) return false;
    const [[a0, an], [b0, bn]] = ranges, end = a0 + an, next = end / CHUNK, top = Math.floor(this.box.limit / CHUNK);
    if (this.bounceLocked || end % CHUNK || b0 % CHUNK || bn > PAGE || next >= top || this.vaOf[next] !== -1 || !this.box.free(end, end + CHUNK) || !this.#ownChunk(next) ||
        end + CHUNK > this.box.memory.buffer.byteLength) return false;
    this.bounceList ??= [];
    const bytes = new Uint8Array(this.box.memory.buffer), same = this.bounceList.find(e => e.bounce === end && e.real === b0 && e.n === bn);
    if (!same) bytes.copyWithin(end, b0, b0 + bn);
    this.bounceList.push({kind, bounce: end, real: b0, n: bn, before: same ? same.before : bytes.slice(b0, b0 + bn)});   // the far bytes as copied in
    return true;
  }
  // the instruction at VA `rip` is locked (a LOCK prefix, or XCHG with a memory operand); an
  // instruction whose bytes cannot be read counts as locked (fail closed). The reference sets bounceLocked from it, so a split lock never bounces.
  lockedAt(rip) {
    const source = this.codeSource(rip);
    if (!source) return true;
    const bytes = new Uint8Array(this.box.memory.buffer, source.box, Math.min(15, source.limit));
    let k = 0;
    for (; k < bytes.length; k++) {
      const b = bytes[k];
      if (b === 0xF0) return true;
      if (![0x66, 0x67, 0xF2, 0xF3, 0x2E, 0x36, 0x3E, 0x26, 0x64, 0x65].includes(b) && (b & 0xF0) !== 0x40) break;
    }
    if (k + 1 >= bytes.length) return true;
    return (bytes[k] === 0x86 || bytes[k] === 0x87) && (bytes[k + 1] >> 6) !== 3;
  }
  // after the reference's instruction, before anything reads the real far piece: stores reach it, and every bounce region is zero again
  settleBounces() {
    if (!this.bounceList?.length) return;
    const bytes = new Uint8Array(this.box.memory.buffer);
    // only the bytes the instruction changed reach the real place (a faulted or partial store never writes back stale bytes)
    for (const {kind, bounce, real, n, before} of this.bounceList) if (kind === 'write') for (let k = 0; k < n; k++) if (bytes[bounce + k] !== before[k]) bytes[real + k] = bytes[bounce + k];
    for (const {kind, bounce, n} of this.bounceList) { bytes.fill(0, bounce, bounce + n); this.bounces = (this.bounces ?? 0) + 1; if (kind === 'write') this.bounceWrites = (this.bounceWrites ?? 0) + 1; }
    this.bounceList.length = 0;
  }
  // the fault reference's probe of a mode-t unit's access range (VA words): 0, -14 (not admitted: the classifier names the fault), -95 (a
  // store into an executable mapping, as the box's store probe answers), or a typed end PT_SPLIT (box pieces not contiguous).
  probe(kind) {
    let last = null;
    return Object.freeze({
      check: (low, high, length) => {
        const at = (high >>> 0) * 4294967296 + (low >>> 0);
        if (this.admit(at, length, kind === 'write' ? 'write' : 'read') !== 0) { last = Object.freeze({code: 'GUEST_FAULT', addressLow: low >>> 0, addressHigh: high >>> 0}); return -14; }
        if (kind === 'write') for (let p = at; p < at + length;) { const v = this.covering(p); if (v.prot & PROT.EXEC) { last = Object.freeze({code: 'EXECUTABLE_STORE', addressLow: p >>> 0, addressHigh: Math.floor(p / 4294967296)}); return -95; } p = v.end; }
        const ranges = this.boxRanges(at, length);
        for (let n = 1; n < ranges.length; n++) if (ranges[n][0] !== ranges[n - 1][0] + ranges[n - 1][1]) {
          if (this.#bounce(kind, ranges)) break;
          this.splitRefused = (this.splitRefused ?? 0) + 1;
          throw new VaTranslationError('PT_SPLIT', 'an access across two 1 MiB chunks that are not adjacent in the box', {address: at, length});
        }
        last = null; return 0;
      },
      fault: () => last});
  }
}
