// the guest access table of the chain model, derivation and audit only.
// One byte per 4 KiB page. Bit 0 RD: a user load of every byte of the page is allowed. Bit 1 WR: a user store of any width is allowed.
// Bits 2 to 7 are 0. f is a pure function of the guest VMA view, the registered code ranges, the kernel-internal intervals and the memory
// extent. NOT here: the two-phase updater around the mapping methods, the shared copy in the space block, CodeCoherence.retire.
// INVARIANT I7: no table byte has WR set and RD clear. An x86 page cannot be write-only, so a granted store implies a granted load; the chain's inline
// store check tests the WR bit alone and is safe only under this rule. The writers keep it by construction (f gives RD whenever it gives WR; the phase-1 byte is
// `old & planned`, a subset of two valid bytes) and ASSERT it at the point of writing: `assertAccessByte` in f for every row byte and every byte f changes afterwards,
// and `storeAccessByte`, the one place where a byte reaches a copy of the table (private or shared), BEFORE either copy changes. A violation is a typed
// AccessTableInvariantError (failurePhase KERNEL_INVARIANT): a defect of the kernel, never a guest condition. The audit reports it as I7.
import {classifyGuestMemoryRangeV1} from './guest-memory-fault.mjs';
import {originalStorePublication} from './exec-publication.mjs';
import {CodeRegistry} from './code-registry.mjs';
import {GuestVmas} from './guest-vmas.mjs';

export const PAGE = 4096;
export const TABLE_PAGES = 1048576; // 2^32 / 4096
// bit 2 (EX) says a fetch from the page is allowed (the page is in an executable mapping); the compiled code tests bits 0 and 1 only
export const EXEC_BIT = true;
export const ACCESS = Object.freeze(EXEC_BIT ? {RD: 1, WR: 2, EX: 4} : {RD: 1, WR: 2});
export const ACCESS_WATCHED = 8;   // the kernel is told of every store (a page of a file mapping that another process shares)
const WORD = 4294967296;
const registeredCode = CodeRegistry.prototype.storeRanges;
const guestSnapshot = GuestVmas.prototype.snapshot;

export class GuestAccessTableError extends TypeError {
 constructor(code, detail) {
  super('guest access table ' + code + (detail ? ': ' + detail : ''));
  this.name = 'GuestAccessTableError';
  this.code = code;
 }
}
const refuse = (code, detail) => {throw new GuestAccessTableError(code, detail);};

// A table byte that breaks I7. It is a kernel invariant failure: the chain's dispatch layer and the exit handlers report it through their failure sinks.
export class AccessTableInvariantError extends GuestAccessTableError {
 constructor(page, value) {
  super('ACCESS_TABLE_WRITE_WITHOUT_READ', 'page ' + page + ' byte ' + value);
  this.name = 'AccessTableInvariantError';
  this.scope = 'HOST_WIRE_ONLY';
  this.failurePhase = 'KERNEL_INVARIANT';
  this.page = page;
  this.value = value;
 }
}
// units read the table byte without an atomic. That is sound only while no RD / WR bit falls outside a QUIESCE.
// ChainExits' repair runs while other threads run units, so it may only raise bits: a repair that would clear RD or WR of the current shared byte is a
// kernel invariant failure (failurePhase KERNEL_INVARIANT), never a guest condition.
export class AccessTableRepairError extends GuestAccessTableError {
 constructor(page, before, after) {
  super('TABLE_REPAIR_LOWERS', 'page ' + page + ' byte ' + before + ' -> ' + after);
  this.name = 'AccessTableRepairError';
  this.scope = 'HOST_WIRE_ONLY';
  this.failurePhase = 'KERNEL_INVARIANT';
  this.page = page;
  this.before = before;
  this.after = after;
 }
}
export function assertRepairRise(page, before, after) {
 if (before & ~after & (ACCESS.RD | ACCESS.WR)) throw new AccessTableRepairError(page, before, after);
 return after;
}
// I7. Reserved bits are the audit's ENTRY rule, not this one.
export function assertAccessByte(value, page = -1) {
 if (value & ACCESS.WR && !(value & ACCESS.RD)) throw new AccessTableInvariantError(page, value);
 return value;
}
// The one place where a byte reaches a copy of the table. `put` stores the shared copy (or is null). I7 is asserted before either copy changes. Order of the two stores keeps
// "shared is a subset of private" at every instant: a rise stores the private copy first, a fall (or no change) the shared copy first.
export function storeAccessByte(privateBytes, put, page, value) {
 assertAccessByte(value, page);
 if (value & ~privateBytes[page]) {privateBytes[page] = value; put?.(page, value);}
 else {put?.(page, value); privateBytes[page] = value;}
}

function rows(name, list, pages, ordered) {
 if (!Array.isArray(list)) refuse('ACCESS_TABLE_INPUT', name + ' is not a list');
 let previous = 0;
 for (const row of list) {
  const {start, end} = row ?? {};
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) refuse('ACCESS_TABLE_INPUT', name + ' bounds are not integers');
  // I5: a row that is not page aligned is a typed derivation refusal.
  if (start % PAGE || end % PAGE) refuse('ACCESS_TABLE_UNALIGNED', name + ' ' + start + '..' + end);
  if (start < 0 || end <= start || end > pages * PAGE) refuse('ACCESS_TABLE_RANGE', name + ' ' + start + '..' + end);
  if (ordered) {
   if (start < previous) refuse('ACCESS_TABLE_ORDER', name + ' rows overlap or are not sorted at ' + start);
   previous = end;
   if (!Number.isInteger(row.prot) || row.prot < 0 || row.prot > 7) refuse('ACCESS_TABLE_PROT', name + ' protection ' + row.prot);
  }
 }
}

function validate(input, pages) {
 const {ranges, code, internal, extent, coherent = []} = input ?? {};
 rows('ranges', ranges, pages, true);
 rows('code', code, pages, false);
 rows('internal', internal, pages, false);
 rows('coherent', coherent, pages, false);   // pages of a coherent shared object (WR cleared)
 if (!Number.isSafeInteger(extent) || extent < 0 || extent % PAGE) refuse('ACCESS_TABLE_EXTENT', 'extent ' + extent);
}

// f: fills bytes[0..pages] (the last byte is the pad byte, always 0) and returns it. Validation happens before the first store.
export function deriveAccessBytes(input, bytes, pages = TABLE_PAGES) {
 if (!(bytes instanceof Uint8Array) || bytes.length < pages + 1) refuse('ACCESS_TABLE_BUFFER', 'buffer shorter than ' + (pages + 1));
 validate(input, pages);
 const limit = Math.min(input.extent / PAGE, pages); // I6: nothing at or above the memory extent
 bytes.fill(0, 0, pages + 1);
 for (const row of input.ranges) {
  const first = row.start / PAGE, last = Math.min(row.end / PAGE, limit);
  if (first >= last) continue;
  // The classifier allows a load for any permission bit (execute-only included) and a store only for W.
  const rd = row.prot & 7 ? ACCESS.RD : 0, wr = row.prot & 2 ? ACCESS.WR : 0, ex = EXEC_BIT && (row.prot & 4) ? ACCESS.EX : 0;
  bytes.fill(assertAccessByte(rd | wr | ex, first), first, last);
 }
 for (const row of input.coherent ?? []) {   // every store to a coherent shared object side-exits (store-through)
  for (let page = row.start / PAGE, last = Math.min(row.end / PAGE, limit); page < last; page++) if (bytes[page] & ACCESS.WR) bytes[page] |= ACCESS_WATCHED;
 }
 for (const row of input.internal) {
  const first = row.start / PAGE, last = Math.min(row.end / PAGE, limit);
  if (first < last) bytes.fill(0, first, last);
 }
 return bytes;
}

// The kernel's private authoritative copy. rebuild() replaces the whole table by f of the given view.
export class GuestAccessTable {
 #bytes;
 #pages;
 constructor({pages = TABLE_PAGES, bytes = new Uint8Array(pages + 1)} = {}) {
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > TABLE_PAGES) refuse('ACCESS_TABLE_BUFFER', 'pages ' + pages);
  if (!(bytes instanceof Uint8Array) || bytes.length < pages + 1) refuse('ACCESS_TABLE_BUFFER', 'buffer shorter than ' + (pages + 1));
  this.#bytes = bytes;
  this.#pages = pages;
 }
 get pages() {return this.#pages;}
 get bytes() {return this.#bytes;}
 byteAt(page) {return Number.isSafeInteger(page) && page >= 0 && page <= this.#pages ? this.#bytes[page] : 0;}
 rebuild(input) {return deriveAccessBytes(input, this.#bytes, this.#pages), this;}
 audit(input) {return auditGuestAccessTable(this.#bytes, input, this.#pages);}
}

function subtract(row, guest) {
 // The parts of a kernel-flagged record that no guest VMA window covers (the thread block's declared TLS and FS windows are guest-visible).
 const pieces = [];
 let cursor = row.start;
 for (const window of guest) {
  if (window.end <= cursor) continue;
  if (window.start >= row.end) break;
  if (window.start > cursor) pieces.push({start: cursor, end: window.start});
  cursor = Math.max(cursor, window.end);
 }
 if (cursor < row.end) pieces.push({start: cursor, end: row.end});
 return pieces;
}

// Inputs of f for one process image, read from the ORIGINAL publication of the space (the same sources as the store check).
export function accessInputsFromSpace(space, image) {
 const origin = originalStorePublication(space);
 const mine = row => row.owner === image || row.owner === 0;
 const ranges = guestSnapshot.call(origin.guestVmas).filter(mine).map(({start, end, prot}) => ({start, end, prot}));
 const code = registeredCode.call(origin.registry).filter(mine).map(({start, end}) => ({start, end}));
 const internal = [];
 for (const record of space.records) {
  if (record.owner < 0) internal.push({start: record.start, end: record.end});
  else if (record.kernel) internal.push(...subtract(record, ranges));
 }
 // the coherence service's rows of this space (box addresses; absent before the first coherent object)
 const coherent = (typeof space.coherentRows === 'function' ? space.coherentRows() : []).filter(mine).map(({start, end}) => ({start, end}));
 return {ranges, code, internal, extent: origin.memory.buffer.byteLength, coherent};
}

const covered = (list, address) => list.some(row => row.start <= address && address < row.end);

// Audit against the CLASSIFIER and the code and internal lists, never against f. Returns {ok, violations}.
export function auditGuestAccessTable(bytes, input, pages = TABLE_PAGES) {
 validate(input, pages);
 const violations = [];
 const note = (invariant, page, detail) => violations.push(Object.freeze({invariant, page, byte: bytes[page], detail}));
 const limit = Math.min(input.extent / PAGE, pages);
 for (let page = 0; page < limit; page++) {
  const entry = bytes[page];
  if (!entry) continue;
  if (entry & ~((EXEC_BIT ? 7 : 3))) note('ENTRY', page, 'reserved bits set');
  if (EXEC_BIT && entry & ACCESS.EX && classifyGuestMemoryRangeV1(input.ranges, page * PAGE, 0, PAGE, 'execute').status !== 0) note('I8', page, 'EX set but the classifier denies a fetch');
  if (entry & ACCESS.WR && !(entry & ACCESS.RD)) note('I7', page, 'WR set without RD');
  const low = page * PAGE;
  if (entry & ACCESS.RD && classifyGuestMemoryRangeV1(input.ranges, low, 0, PAGE, 'read').status !== 0) note('I2', page, 'RD set but the classifier denies a load');
  if (entry & ACCESS.WR) {
   if (classifyGuestMemoryRangeV1(input.ranges, low, 0, PAGE, 'write').status !== 0) note('I1', page, 'WR set but the classifier denies a store');
   if (classifyGuestMemoryRangeV1(input.ranges, low, 0, PAGE, 'execute').status === 0) note('I1', page, 'WR set on an executable page');
   if (covered(input.code, low)) note('I1', page, 'WR set on registered code');
  }
  if (entry & ACCESS.WR && covered(input.coherent ?? [], low)) note('I1', page, 'WR set on a coherent shared page');
  if (covered(input.internal, low)) note('I4', page, 'kernel-internal page has a nonzero byte');
 }
 // I6: at or above the memory extent, including the pad byte, every byte is 0.
 for (let page = limit; page <= pages; page++) if (bytes[page]) note('I6', page, 'nonzero at or above the memory extent');
 return Object.freeze({ok: violations.length === 0, violations: Object.freeze(violations)});
}

export function auditAccessTableFromSpace(table, space, image) {
 // Inputs are read again from the views at audit time, so a defect in an earlier derivation does not hide itself.
 return table.audit(accessInputsFromSpace(space, image));
}
