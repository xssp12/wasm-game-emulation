// a null coordinator takes the original direct path before allocating a callback.
// One thread slot and its kernel owner. Imports: the wire family's own helpers.
import { createThreadHelperSharedWorkV1, sharedHelperAtomics, sharedHelperUnit, sharedHelperWait }
  from './shared-helper-work.mjs';
import { H, C, OFFSETS, CELL_WORDS, FEATURES } from './layout.mjs';
import { PHASE, pack, phase, generation, transition } from './state.mjs';
export const OUTCOME = Object.freeze({ OK: 0, BUSY: 1, PARKED: 2, RESUME: 3, STOP: 4, STALE: 5, SUSPENDED: 6 });
function cellBase(index) {
  if (!Number.isInteger(index) || index < 0 || index >= 1024) throw new RangeError('cell index');
  return OFFSETS.cells / 4 + index * CELL_WORDS;
}
const kernelCells = new WeakMap(), kernelCellWork = new WeakMap(), kernelSlots = new WeakMap();
const originalAtomics = Atomics;
const cellAtomics = Object.freeze({load: Atomics.load, store: Atomics.store,
  compareExchange: Atomics.compareExchange, notify: Atomics.notify});
const typedStorage = Object.getPrototypeOf(Int32Array.prototype);
const storageGetters = Object.freeze(Object.fromEntries(['buffer','byteOffset','byteLength',Symbol.toStringTag]
  .map(name => [name, Object.getOwnPropertyDescriptor(typedStorage, name).get])));
export class KernelCell {
  constructor(view, index, atomics = Atomics) {
    this.words = view.words; this.base = cellBase(index); this.atomics = atomics;
    this.gen = generation(atomics.load(this.words, this.base));
    this.hint = atomics.load(this.words, this.base + C.hint);
    kernelCells.set(this, {words: this.words, base: this.base, atomics, gen: this.gen, hint: this.hint});
  }
  assign(tid, serial) {
    const state = this.atomics.load(this.words, this.base);
    if (phase(state) !== PHASE.FREE) return -16;
    const next = generation(state) + 1;
    if (next > 0xfffffff || !Number.isInteger(serial) || serial < 1 || serial > 65535) return -75;
    for (let i = 1; i < CELL_WORDS; i++) this.words[this.base + i] = 0;
    this.words[this.base + C.tid] = tid; this.words[this.base + C.serial] = serial;
    this.gen = next; this.hint = 0;
    this.atomics.store(this.words, this.base, pack(next, PHASE.IDLE));
    return next;
  }
  take() {
    return transition(this.words, this.base, this.gen, PHASE.PENDING, PHASE.SERVING, 'kernel', this.atomics)
      ? OUTCOME.OK : OUTCOME.STALE;
  }
  setHint(value) {
    const hint = value ? 1 : 0;
    if (hint !== this.hint) {
      this.atomics.store(this.words, this.base + C.hint, hint);
      this.hint = hint;
    }
  }
  reply(lo, hi, flags, stamp) {
    const state = this.atomics.load(this.words, this.base);
    if (generation(state) !== this.gen) return OUTCOME.STALE;
    if (phase(state) !== PHASE.SERVING && phase(state) !== PHASE.PARKED) return OUTCOME.STALE;
    this.words[this.base + C.result] = lo; this.words[this.base + C.result + 1] = hi;
    this.words[this.base + C.flags] = flags;
    if (this.atomics.load(this.words, H.features) & FEATURES.STAMPS) {
      this.words[this.base + C.stamp] = stamp % 4294967296;
      this.words[this.base + C.stamp + 1] = Math.floor(stamp / 4294967296);
    }
    if (!transition(this.words, this.base, this.gen, PHASE.SERVING, PHASE.DONE, 'kernel', this.atomics)) {
      return phase(this.atomics.load(this.words, this.base)) === PHASE.PARKED ? OUTCOME.PARKED : OUTCOME.STALE;
    }
    this.atomics.notify(this.words, this.base, Infinity);
    return OUTCOME.OK;
  }
  stop() {
    const state = this.atomics.load(this.words, this.base);
    if (generation(state) !== this.gen || phase(state) === PHASE.FREE) return false;
    this.atomics.store(this.words, this.base + C.flags, 2);
    this.atomics.store(this.words, this.base, pack(this.gen, PHASE.STOPPED));
    this.atomics.notify(this.words, this.base, Infinity);
    this.atomics.notify(this.words, H.lifecycle, Infinity);
    return true;
  }
  acknowledge(serial) {
    const state = this.atomics.load(this.words, this.base);
    if ((this.words[this.base + C.serial] >>> 0) !== serial ||
        generation(state) !== this.gen || phase(state) !== PHASE.STOPPED) return false;
    this.atomics.store(this.words, this.base, pack(this.gen, PHASE.FREE));
    return true;
  }
}
const kernelMutators = Object.freeze(Object.fromEntries(
  ['assign','take','setHint','reply','stop','acknowledge'].map(name => [name, KernelCell.prototype[name]])));
function cellWorkError() {
  const error = new TypeError('kernel cell work custody'); error.code = 'KERNEL_CELL_WORK'; throw error;
}
function cellWorkMetadata(cell, expected) {
  // Own DATA checks refuse replacement/accessors before the original raw slot writes.
  for (const name of ['words','base','atomics','gen','hint']) {
    const field = Object.getOwnPropertyDescriptor(cell, name);
    if (!field || !Object.hasOwn(field, 'value') || field.value !== expected[name]) cellWorkError();
  }
}
function boundCellMetadata(cell, binding) {
  if (binding.failed) cellWorkError();
  try {cellWorkMetadata(cell, binding.expected);}
  catch (error) {binding.failed = true; throw error;}
}
export function bindKernelCellSharedWorkV1(cell, originalCoordinator) {
  const issued = cell && kernelCells.get(cell);
  if (!issued) cellWorkError();
  const prior = kernelCellWork.get(cell);
  if (prior) {
    if (prior.original !== originalCoordinator) cellWorkError();
    boundCellMetadata(cell, prior); return true;
  }
  cellWorkMetadata(cell, issued);
  // Intrinsic geometry avoids executing caller shadow getters while selecting the physical control slot.
  const backing = storageGetters.buffer.call(issued.words), start = storageGetters.byteOffset.call(issued.words);
  if (!(backing instanceof SharedArrayBuffer) || storageGetters[Symbol.toStringTag].call(issued.words) !== 'Int32Array' ||
      storageGetters.byteLength.call(issued.words) !== OFFSETS.total) cellWorkError();
  // bind before first slot publication, never by adopting a legacy slot's matching DATA.
  if (issued.atomics !== originalAtomics || !originalCoordinator || issued.gen !== 0 || issued.hint !== 0 ||
      cellAtomics.load(issued.words, issued.base) !== pack(0, PHASE.FREE) ||
      cellAtomics.load(issued.words, issued.base + C.serial) !== 0 || !Object.isExtensible(cell)) cellWorkError();
  for (const name of ['atomics','gen','hint']) {
    if (!Object.getOwnPropertyDescriptor(cell, name).writable) cellWorkError();
  }
  for (const [name, method] of Object.entries(kernelMutators)) {
    const own = Object.getOwnPropertyDescriptor(cell, name);
    if (own && (!Object.hasOwn(own, 'value') || own.value !== method || !own.configurable)) cellWorkError();
  }
  const coordinator = createThreadHelperSharedWorkV1(originalCoordinator);
  const expected = {...issued, atomics: cellAtomics};
  const offset = start + issued.base * 4;
  let slots = kernelSlots.get(backing);
  if (slots?.has(offset)) cellWorkError();
  // Same-realm physical aliases cannot acquire a second binding; creator/build audit owns cross-realm aliases.
  if (!slots) {slots = new Map(); kernelSlots.set(backing, slots);}
  slots.set(offset, cell);
  const binding = {original: originalCoordinator, expected, failed: false};
  // Capture native primitives once; later global/property replacements cannot supply another write port.
  cell.atomics = cellAtomics;
  for (const [name, method] of Object.entries(kernelMutators)) {
    Object.defineProperty(cell, name, {value: (...args) => {
      boundCellMetadata(cell, binding);
      if (args.some(value => value !== undefined && !['number','boolean'].includes(typeof value))) cellWorkError();
      const result = sharedHelperUnit(coordinator, () => {
        // The original bump observer may retire/change custody; recheck before the first method effect.
        boundCellMetadata(cell, binding);
        const value = method.apply(cell, args);
        // Only the captured original mutator can advance these actor-local state mirrors.
        expected.gen = cell.gen; expected.hint = cell.hint;
        boundCellMetadata(cell, binding); return value;
      });
      boundCellMetadata(cell, binding); return result;
    }, writable: false, configurable: false});
  }
  kernelCellWork.set(cell, binding); return true;
}
export class ThreadCell {
  constructor(view, index, gen, ring, atomics = Atomics, { sharedWork = null } = {}) {
    if(sharedWork!==null)Object.defineProperty(this,'sharedWork',{
      value:createThreadHelperSharedWorkV1(sharedWork),writable:true,configurable:true,enumerable:true});
    this.words = view.words; this.base = cellBase(index); this.index = index;
    this.gen = gen; this.ring = ring;
    this.atomics = sharedHelperAtomics(this.sharedWork, atomics);
    this.resultLo = 0; this.resultHi = 0; this.stamp = 0; this.flags = 0;
    // Null instances avoid wrapper forwarding; guarded entry checks remain intact.
    if(this.sharedWork)this.publish=GUARDED_CELL.publish;
  }
  publish(number, argumentsWords, observed = null) {
    // Publication can enter SubmissionRing's retry loop; reject nesting before any payload write.
    return (this.sharedWork ?
   sharedHelperWait(this.sharedWork, () => this.publishOutside(number, argumentsWords, observed)) :
   this.publishOutside(number, argumentsWords, observed));
  }
  publishOutside(number, argumentsWords, observed) {
    const state = observed ?? this.atomics.load(this.words, this.base);
    if (generation(state) !== this.gen) return OUTCOME.STALE;
    if (phase(state) === PHASE.STOPPED || this.atomics.load(this.words, H.stopAll)) return OUTCOME.STOP;
    if (this.atomics.load(this.words, this.base + C.flags) & 2) return OUTCOME.STOP;
    if (this.atomics.load(this.words, H.lifecycle)) return OUTCOME.SUSPENDED;
    if (phase(state) !== PHASE.IDLE) return OUTCOME.BUSY;
    if (!Number.isInteger(number) || number < 0 || number > 0xffffffff || argumentsWords.length !== 12) return -22;
    if (!transition(this.words, this.base, this.gen, PHASE.IDLE, PHASE.CLAIMED, 'worker', this.atomics)) {
      return generation(this.atomics.load(this.words, this.base)) !== this.gen ? OUTCOME.STALE : OUTCOME.STOP;
    }
    // Fixed 13-word payload: no retry or visibility wait occurs inside this unit.
    if (this.sharedWork) sharedHelperUnit(this.sharedWork, () => {
      this.words[this.base + C.number] = number;
      for (let i = 0; i < 12; i++) this.words[this.base + C.args + i] = argumentsWords[i];
    });
 else {
      this.words[this.base + C.number] = number;
      for (let i = 0; i < 12; i++) this.words[this.base + C.args + i] = argumentsWords[i];
    }
    if (!transition(this.words, this.base, this.gen, PHASE.CLAIMED, PHASE.PENDING, 'worker', this.atomics)) {
      return generation(this.atomics.load(this.words, this.base)) !== this.gen ? OUTCOME.STALE : OUTCOME.STOP;
    }
    if (this.sharedWork) sharedHelperUnit(this.sharedWork, () => {
      this.words[this.base + C.lastNumber] = number;
      this.words[this.base + C.callCount]++;
    });
 else {
      this.words[this.base + C.lastNumber] = number;
      this.words[this.base + C.callCount]++;
    }
    const pushed = this.ring.push(this.index + 1, this.gen);
    if (pushed < 0) {
      this.atomics.compareExchange(this.words, this.base, pack(this.gen, PHASE.PENDING), pack(this.gen, PHASE.IDLE));
      return pushed;
    }
    return OUTCOME.OK;
  }
  park() {
    return transition(this.words, this.base, this.gen, PHASE.SERVING, PHASE.PARKED, 'worker', this.atomics);
  }
  consume(observed = null) {
    const state = observed ?? this.atomics.load(this.words, this.base);
    if (generation(state) !== this.gen) return OUTCOME.STALE;
    if (phase(state) === PHASE.STOPPED || this.atomics.load(this.words, H.stopAll)) return OUTCOME.STOP;
    if (phase(state) === PHASE.PARKED) return OUTCOME.PARKED;
    if (phase(state) !== PHASE.DONE) return OUTCOME.BUSY;
    this.flags = this.words[this.base + C.flags];
    this.resultLo = this.words[this.base + C.result] >>> 0; this.resultHi = this.words[this.base + C.result + 1] >>> 0;
    this.stamp = (this.words[this.base + C.stamp] >>> 0) + (this.words[this.base + C.stamp + 1] >>> 0) * 4294967296;
    if (!transition(this.words, this.base, this.gen, PHASE.DONE, PHASE.IDLE, 'worker', this.atomics)) {
      const current = this.atomics.load(this.words, this.base);
      return generation(current) !== this.gen ? OUTCOME.STALE : phase(current) === PHASE.STOPPED ? OUTCOME.STOP : OUTCOME.BUSY;
    }
    if (this.atomics.load(this.words, this.base + C.flags) & 2) return OUTCOME.STOP;
    return this.flags & 1 ? OUTCOME.RESUME : OUTCOME.OK;
  }
}
export function wakeAll(view, generations, memoryForCell, atomics = Atomics) {
  for (let bucket = 0; bucket < 4096; bucket++) atomics.add(generations, bucket, 1);
  for (let cell = 0; cell < 1024; cell++) {
    const base = OFFSETS.cells / 4 + cell * CELL_WORDS;
    atomics.notify(view.words, base, Infinity);
    const address = atomics.load(view.words, base + C.waitAddress) >>> 0;
    if (address !== 0) {
      const memory = memoryForCell(cell);
      if (memory && address % 4 === 0 && address / 4 < memory.length) atomics.notify(memory, address / 4, Infinity);
    }
  }
  atomics.add(view.words, H.doorbell, 1); atomics.notify(view.words, H.doorbell, Infinity);
}

const DIRECT_CELL=Object.freeze({
  publish(number, argumentsWords, observed = null) {
    const state = observed ?? this.atomics.load(this.words, this.base);
    if (generation(state) !== this.gen) return OUTCOME.STALE;
    if (phase(state) === PHASE.STOPPED || this.atomics.load(this.words, H.stopAll)) return OUTCOME.STOP;
    if (this.atomics.load(this.words, this.base + C.flags) & 2) return OUTCOME.STOP;
    if (this.atomics.load(this.words, H.lifecycle)) return OUTCOME.SUSPENDED;
    if (phase(state) !== PHASE.IDLE) return OUTCOME.BUSY;
    if (!Number.isInteger(number) || number < 0 || number > 0xffffffff || argumentsWords.length !== 12) return -22;
    if (!transition(this.words, this.base, this.gen, PHASE.IDLE, PHASE.CLAIMED, 'worker', this.atomics)) {
      return generation(this.atomics.load(this.words, this.base)) !== this.gen ? OUTCOME.STALE : OUTCOME.STOP;
    }
    this.words[this.base + C.number] = number;
    for (let i = 0; i < 12; i++) this.words[this.base + C.args + i] = argumentsWords[i];
    if (!transition(this.words, this.base, this.gen, PHASE.CLAIMED, PHASE.PENDING, 'worker', this.atomics)) {
      return generation(this.atomics.load(this.words, this.base)) !== this.gen ? OUTCOME.STALE : OUTCOME.STOP;
    }
    this.words[this.base + C.lastNumber] = number; this.words[this.base + C.callCount]++;
    const pushed = this.ring.push(this.index + 1, this.gen);
    if (pushed < 0) {
      this.atomics.compareExchange(this.words, this.base, pack(this.gen, PHASE.PENDING), pack(this.gen, PHASE.IDLE));
      return pushed;
    }
    return OUTCOME.OK;
  }
});
const GUARDED_CELL=Object.freeze(Object.fromEntries(Object.keys(DIRECT_CELL).map(name=>
 [name,ThreadCell.prototype[name]])));
for(const [name,value] of Object.entries(DIRECT_CELL))
 Object.defineProperty(ThreadCell.prototype,name,{value,writable:true,configurable:true});

Object.defineProperty(ThreadCell.prototype,'sharedWork',{value:null,writable:false,configurable:false});
