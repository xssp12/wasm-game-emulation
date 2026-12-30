// the two-phase updater of the guest access table, in explicit steps with hooks for 2865b.
// A decrease reaches the table before anything observes it; an increase reaches it after the data is ready:
//   beforePhase1 -> phase 1 (intermediate byte in the shared table AND in the kernel's private copy) -> afterPhase1 -> the data action
//   (the original mapping method) -> phase 2 (f of the ACTUAL post-state, never the old byte) -> afterPhase2 -> the reply.
// An increase is one phase: the data action, then phase 2. The hooks are wait points for the gate, the quiesce and the hold of the reply
// ; here they default to nothing. NOT here: the gate, QUIESCE, the control word, the held reply (mm-gate.mjs and 2865b).
// The intermediate byte of a page that loses RD or WR is `old & planned`; a page whose content is replaced or removed is 0.
// Order of the two stores of one page keeps `shared is a subset of private` at every instant: a decrease stores shared first, a rise private first.
import {PAGE, deriveAccessBytes, accessInputsFromSpace, ACCESS, EXEC_BIT, storeAccessByte, assertAccessByte} from './guest-access-table.mjs';
import {MAP} from '../../abi/consts.mjs';
import {AddressSpace} from './address-space.mjs';

export const UPDATED_METHODS = Object.freeze(['map', 'protect', 'unmap', 'remap', 'cut', 'retire', 'release', 'cohere']);   // cohere
const UPDATING = new Set(UPDATED_METHODS);
const WORD = 4294967296;
const round = n => Math.ceil(n / PAGE) * PAGE;

export class PermissionUpdateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PermissionUpdateError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
  }
}

// The byte f gives a page of a record with this protection (the classifier allows a load for any bit and a store only for W without X).
export const plannedByte = prot => (prot & 7 ? ACCESS.RD : 0) | (prot & 2 ? ACCESS.WR : 0) | (EXEC_BIT && prot & 4 ? ACCESS.EX : 0);

const clip = (list, lo, hi) => list.filter(row => row.end > lo && row.start < hi)
  .map(row => ({...row, start: Math.max(row.start, lo) - lo, end: Math.min(row.end, hi) - lo}));

// f restricted to the pages of [lo, hi): the same f (deriveAccessBytes) applied to the inputs clipped to the range.
function deriveRange(input, lo, hi) {
  const pages = (hi - lo) / PAGE;
  const extent = Math.max(0, Math.min(input.extent, hi) - lo);
  return deriveAccessBytes({ranges: clip(input.ranges, lo, hi), code: clip(input.code, lo, hi), internal: clip(input.internal, lo, hi), coherent: clip(input.coherent ?? [], lo, hi),
    extent: Math.floor(extent / PAGE) * PAGE}, new Uint8Array(pages + 1), pages);
}

function merge(list) {
  const sorted = list.filter(r => r.lo < r.hi).map(r => ({lo: r.lo, hi: r.hi})).sort((a, b) => a.lo - b.lo || a.hi - b.hi), out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.lo <= last.hi) last.hi = Math.max(last.hi, r.hi); else out.push(r);
  }
  return out;
}

// The ranges and the planned byte (null = content replaced or removed, byte 0) of one mapping call, read from its arguments BEFORE the call.
function entries(space, name, args) {
  const [owner, a, b, c, d, e] = args, list = [];
  const add = (lo, hi, byte) => {
    if (Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo >= 0 && hi > lo && lo % PAGE === 0 && hi % PAGE === 0) list.push({lo, hi, byte});
  };
  if (name === 'map') {
    if (Number.isSafeInteger(b) && b > 0 && d !== undefined && (d & (MAP.FIXED | MAP.FIXED_NOREPLACE))) add(a, a + round(b), d & MAP.FIXED ? null : undefined);
  } else if (name === 'protect') {
    if (a < WORD && Number.isSafeInteger(b) && b > 0 && Number.isInteger(c) && c >= 0 && c <= 7) add(a, a + round(b), plannedByte(c));
  } else if (name === 'unmap') {
    if (a < WORD && Number.isSafeInteger(b) && b > 0) add(a, Math.min(space.limit, a + round(b)), null);
  } else if (name === 'cohere') {
    add(a, b, ACCESS.RD | (EXEC_BIT ? ACCESS.EX : 0));   // (owner, start, end, action): the pages lose WR (a decrease) and keep EX
  } else if (name === 'cut' || name === 'retire') {
    add(a, b, null);
  } else if (name === 'release') {
    for (const row of space.records) if (row.owner === owner) add(row.start, row.end, null);
  } else if (name === 'remap') {
    if (Number.isSafeInteger(b) && b > 0 && Number.isSafeInteger(c) && c > 0 && a % PAGE === 0) {
      const oldEnd = a + round(b), size = round(c);
      if (size <= round(b) && !(d & 2)) add(a + size, oldEnd, null);
      else if (!(d & 2) && space.free(oldEnd, a + size)) add(oldEnd, a + size, undefined);
      else {
        add(a, oldEnd, null);
        if (d & 2) add(e, e + size, null);
      }
    }
  }
  return list;
}

// The pages whose covering record changed attributes (existence, owner, protection, kernel flag) between two record lists. A record that was
// split or replaced by an equal piece contributes nothing; only f-relevant change is reported, so a munmap of one page of a large mapping
// reports one page, not the whole mapping.
const attributes = row => row ? row.owner + ':' + row.prot + ':' + (row.kernel ? 1 : 0) : '-';
// The mapping record that covers an address: the address space's own lookup, applied to a saved list.
const covering = (list, address) => AddressSpace.prototype.covering.call({records: list}, address);
function recordDiff(before, after) {
  // Most of the list is the same rows in the same order: only what lies between is compared.
  let first = 0, b = before.length, a = after.length; while (first < b && first < a && before[first] === after[first]) first++; while (b > first && a > first && before[b - 1] === after[a - 1]) { b--; a--; }
  const some = before.slice(first, b), others = after.slice(first, a), kept = new Set(others), had = new Set(some), moved = [];
  for (const row of some) if (!kept.has(row)) moved.push(row);
  for (const row of others) if (!had.has(row)) moved.push(row);
  const cuts = [...new Set(moved.flatMap(row => [row.start, row.end]))].sort((x, y) => x - y), out = [];
  for (let index = 0; index + 1 < cuts.length; index++) {
    if (attributes(covering(before, cuts[index])) !== attributes(covering(after, cuts[index]))) out.push({lo: cuts[index], hi: cuts[index + 1]});
  }
  return out;
}

// published: the page table compiled code reads (engine/pages.mjs); it gets every change of a phase at once.
export function createPermissionUpdater({table, published = null, image, hooks = {}} = {}) {
  if (!table || typeof table.byteAt !== 'function' || !(table.bytes instanceof Uint8Array)) throw new PermissionUpdateError('UPDATER_CONFIG', 'table required');
  if (!Number.isSafeInteger(image)) throw new PermissionUpdateError('UPDATER_CONFIG', 'image required');
  for (const name of Object.keys(hooks)) {
    if (!['beforePhase1', 'afterPhase1', 'afterPhase2'].includes(name) || typeof hooks[name] !== 'function') throw new PermissionUpdateError('UPDATER_CONFIG', 'hook ' + name);
  }
  const privateBytes = table.bytes, pages = table.pages;
  const publish = (lo, hi) => published?.set(lo / PAGE, hi / PAGE, page => privateBytes[page]);
  const counters = {operations: 0, decreases: 0, increases: 0, phase1Stores: 0, phase2Stores: 0, beforePhase1: 0, afterPhase1: 0, afterPhase2: 0};
  let pending = null;

  // One page, both copies. A fall (or no change) stores shared first; a rise stores private first: shared never exceeds private. storeAccessByte asserts I7 first
  // (a window that is half open when it throws is closed by begin's own recovery, with f of the actual state).
  function store(page, value, phase) {
    storeAccessByte(privateBytes, null, page, value);
    counters[phase]++;
  }
  const event = (plan, kind, ranges) => ({space: plan.space, image, name: plan.name, kind, ranges, gate: plan.gate, hold: plan.hold});

  function phase2(plan) {
    const touched = merge([...plan.entries, ...recordDiff(plan.before, plan.space.records)].map(r => ({lo: r.lo, hi: Math.min(r.hi, pages * PAGE)})));
    if (!touched.length) return touched;
    const input = accessInputsFromSpace(plan.space, image);
    for (const range of touched) {
      const bytes = deriveRange(input, range.lo, range.hi);
      for (let page = range.lo / PAGE; page < range.hi / PAGE; page++) {
        const value = bytes[page - range.lo / PAGE];
        if (value !== privateBytes[page]) store(page, value, 'phase2Stores');
      }
      publish(range.lo, range.hi);
    }
    return touched;
  }

  function finish(plan) {
    if (plan.done) throw new PermissionUpdateError('UPDATER_CONTRACT', 'finish called twice');
    plan.done = true;
    pending = null;
    const touched = phase2(plan);
    if (plan.decrease) {counters.afterPhase2++; hooks.afterPhase2?.(event(plan, 'decrease', touched));}
    return touched;
  }

  function begin(space, name, args) {
    if (!UPDATING.has(name)) throw new PermissionUpdateError('UPDATER_CONTRACT', 'method ' + name + ' is not updated');
    if (pending) throw new PermissionUpdateError('UPDATER_CONTRACT', 'a mapping call is already in flight');
    counters.operations++;
    const plan = {space, name, entries: entries(space, name, args).filter(r => r.lo < pages * PAGE).map(r => ({...r, hi: Math.min(r.hi, pages * PAGE)})),
      before: space.records.slice(), steps: [], decrease: false, done: false, gate: undefined, hold: undefined};
    for (const range of plan.entries) {
      for (let page = range.lo / PAGE; page < range.hi / PAGE; page++) {
        const old = privateBytes[page], planned = range.byte === undefined ? old : old & (range.byte ?? 0);
        if (planned !== old) plan.steps.push([page, planned]);
      }
    }
    plan.decrease = plan.steps.length > 0;
    if (!plan.decrease) {counters.increases++; pending = plan; return plan;}
    counters.decreases++;
    pending = plan;
    const ranges = merge(plan.steps.map(([page]) => ({lo: page * PAGE, hi: (page + 1) * PAGE})));
    try {
      if (hooks.beforePhase1) {counters.beforePhase1++; plan.gate = hooks.beforePhase1(event(plan, 'decrease', ranges));}
      for (const [page, value] of plan.steps) store(page, value, 'phase1Stores');
      for (const range of ranges) publish(range.lo, range.hi);
      if (hooks.afterPhase1) {counters.afterPhase1++; plan.hold = hooks.afterPhase1(event(plan, 'decrease', ranges));}
    } catch (error) {
      // The window is open (or half open): close it with f of the actual state, which is unchanged, then end the call.
      plan.done = true; pending = null;
      phase2(plan);
      throw error;
    }
    return plan;
  }

  function sync(space) {
    table.rebuild(accessInputsFromSpace(space, image));
    publish(0, pages * PAGE);
  }
  return Object.freeze({begin, finish, sync, handles: name => UPDATING.has(name), counters, get pending() {return pending;}, image, pages});
}
