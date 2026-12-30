import { sharedHelperAtomics, createThreadHelperSharedWorkV1, sharedHelperUnit } from './shared-helper-work.mjs';
const issuedLedgers = new WeakMap(), ledgerBindings = new WeakMap(), kernelBuffers = new WeakMap();
const nativeAtomics = Atomics;
const sharedExtent = Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength').get;
const ledgerAtomics = Object.freeze({load:Atomics.load, store:Atomics.store,
 add:Atomics.add, compareExchange:Atomics.compareExchange});
const typed = Object.getPrototypeOf(Int32Array.prototype);
const storage = Object.fromEntries(['buffer', 'byteOffset', 'byteLength', Symbol.toStringTag]
 .map(name => [name, Object.getOwnPropertyDescriptor(typed, name).get]));
// A single atomic sequence/phase records admission; kernel and guest admission failure use distinct actor facades.
export const LEDGER = Object.freeze({ WORDS: 8, PENDING: 1, COMPLETE: 2, FAILED: 3,
  WORKER_GONE: 1, PAGE_GONE: 2, ADMISSION_FAILED: 3, TASK_EXITED: 4 });
const MAX_SEQUENCE = 536870911;
export class RequestLedger {
  constructor(buffer = new SharedArrayBuffer(1024 * 32), { sharedWork = null, atomics = Atomics } = {}) {
    // A facade is actor-local; completion callers must select their own actor.
    if(sharedWork!==null||atomics!==Atomics)this.atomics = sharedHelperAtomics(sharedWork, atomics);
    if(sharedWork!==null||atomics!==Atomics)for(const [name,value] of Object.entries(GUARDED_LEDGER))this[name]=value;
    const words = buffer instanceof Int32Array ? buffer :
      buffer instanceof SharedArrayBuffer ? new Int32Array(buffer) : null;
    if (!words || !(words.buffer instanceof SharedArrayBuffer) || words.byteLength !== 32768) {
      throw new TypeError('ledger storage');
    }
    this.words = words; this.buffer = words.buffer;
    // Only an original fresh direct constructor may acquire later kernel-actor attribution.
    issuedLedgers.set(this, {words, buffer:this.buffer, allocated:arguments[0] === undefined,
      native:sharedWork === null && atomics === nativeAtomics});
  }
  base(index) { return Number.isInteger(index) && index >= 0 && index < 1024 ? index * 8 : -1; }
  register(index, serial) {
    const base = this.base(index);
    if (base < 0 || !Number.isInteger(serial) || serial < 1 || serial > 4294967295) return -22;
    if ((this.atomics.load(this.words, base) & 7) === LEDGER.PENDING) return -16;
    if (serial <= (this.atomics.load(this.words, base + 7) >>> 0)) return -22;
    this.atomics.store(this.words, base + 7, serial); this.atomics.store(this.words, base + 1, serial); return 0;
  }
  issue(index, serial) {
    const base = this.base(index); if (base < 0) return -22;
    if ((this.atomics.load(this.words, base + 1) >>> 0) !== serial) return -125;
    const state = this.atomics.load(this.words, base), sequence = state >>> 3;
    if ((state & 7) === LEDGER.PENDING) return -16;
    if (sequence === MAX_SEQUENCE) return -75;
    const next = ((sequence + 1) << 3) | LEDGER.PENDING;
    return this.atomics.compareExchange(this.words, base, state, next) === state ? sequence + 1 : -16;
  }
  sequence(index) { return this.atomics.load(this.words, index * 8) >>> 3; }
  pending(index, serial, sequence = this.sequence(index)) {
    const base = this.base(index); return base >= 0 && (this.atomics.load(this.words, base + 1) >>> 0) === serial &&
      this.atomics.load(this.words, base) === ((sequence << 3) | LEDGER.PENDING);
  }
  complete(index, serial, sequence, lo = 0, hi = 0) {
    if (!this.pending(index, serial, sequence)) return false;
    const base = index * 8;
    this.atomics.store(this.words, base + 5, lo); this.atomics.store(this.words, base + 6, hi);
    this.atomics.add(this.words, base + 2, 1);
    this.atomics.store(this.words, base, (sequence << 3) | LEDGER.COMPLETE); return true;
  }
  fail(index, serial, sequence, code) {
    if (!this.pending(index, serial, sequence)) return false;
    const base = index * 8; this.atomics.store(this.words, base + 4, code);
    this.atomics.add(this.words, base + 3, 1);
    this.atomics.store(this.words, base, (sequence << 3) | LEDGER.FAILED); return true;
  }
  close(index, serial) {
    const base = index * 8;
    if ((this.atomics.load(this.words, base + 1) >>> 0) !== serial) return false;
    this.atomics.store(this.words, base + 1, 0); return true;
  }
  snapshot() {
    let issued = 0, completed = 0, failed = 0, pending = 0;
    for (let index = 0; index < 1024; index++) {
      const base = index * 8, state = this.atomics.load(this.words, base);
      issued += state >>> 3; completed += this.atomics.load(this.words, base + 2) >>> 0;
      failed += this.atomics.load(this.words, base + 3) >>> 0; pending += Number((state & 7) === LEDGER.PENDING);
    }
    return { issued, completed, failed, pending, lost: issued - completed - failed - pending };
  }
}

const DIRECT_LEDGER=Object.freeze({
  register(index, serial) {
    const base = this.base(index);
    if (base < 0 || !Number.isInteger(serial) || serial < 1 || serial > 4294967295) return -22;
    if ((Atomics.load(this.words, base) & 7) === LEDGER.PENDING) return -16;
    if (serial <= (Atomics.load(this.words, base + 7) >>> 0)) return -22;
    Atomics.store(this.words, base + 7, serial); Atomics.store(this.words, base + 1, serial); return 0;
  },
  issue(index, serial) {
    const base = this.base(index); if (base < 0) return -22;
    if ((Atomics.load(this.words, base + 1) >>> 0) !== serial) return -125;
    const state = Atomics.load(this.words, base), sequence = state >>> 3;
    if ((state & 7) === LEDGER.PENDING) return -16;
    if (sequence === MAX_SEQUENCE) return -75;
    return Atomics.compareExchange(this.words, base, state, ((sequence + 1) << 3) | LEDGER.PENDING) === state ? sequence + 1 : -16;
  },
  sequence(index) { return Atomics.load(this.words, index * 8) >>> 3; },
  pending(index, serial, sequence = this.sequence(index)) {
    const base = this.base(index); return base >= 0 && (Atomics.load(this.words, base + 1) >>> 0) === serial &&
      Atomics.load(this.words, base) === ((sequence << 3) | LEDGER.PENDING);
  },
  complete(index, serial, sequence, lo = 0, hi = 0) {
    if (!this.pending(index, serial, sequence)) return false;
    const base = index * 8;
    Atomics.store(this.words, base + 5, lo); Atomics.store(this.words, base + 6, hi);
    Atomics.add(this.words, base + 2, 1); Atomics.store(this.words, base, (sequence << 3) | LEDGER.COMPLETE); return true;
  },
  fail(index, serial, sequence, code) {
    if (!this.pending(index, serial, sequence)) return false;
    const base = index * 8; Atomics.store(this.words, base + 4, code);
    Atomics.add(this.words, base + 3, 1); Atomics.store(this.words, base, (sequence << 3) | LEDGER.FAILED); return true;
  },
  close(index, serial) {
    const base = index * 8;
    if ((Atomics.load(this.words, base + 1) >>> 0) !== serial) return false;
    Atomics.store(this.words, base + 1, 0); return true;
  },
  snapshot() {
    let issued = 0, completed = 0, failed = 0, pending = 0;
    for (let index = 0; index < 1024; index++) {
      const base = index * 8, state = Atomics.load(this.words, base);
      issued += state >>> 3; completed += Atomics.load(this.words, base + 2) >>> 0;
      failed += Atomics.load(this.words, base + 3) >>> 0; pending += Number((state & 7) === LEDGER.PENDING);
    }
    return { issued, completed, failed, pending, lost: issued - completed - failed - pending };
  }
});
const GUARDED_LEDGER=Object.freeze(Object.fromEntries(Object.keys(DIRECT_LEDGER).map(name=>
 [name,RequestLedger.prototype[name]])));
for(const [name,value] of Object.entries(DIRECT_LEDGER))
 Object.defineProperty(RequestLedger.prototype,name,{value,writable:true,configurable:true});

const originalBase = RequestLedger.prototype.base;
const kernelWrites = new Set(['register', 'complete', 'fail', 'close']);
function ledgerWorkError() {
 const error = new TypeError('kernel ledger work custody');error.code = 'KERNEL_LEDGER_WORK';throw error;
}
function metadata(ledger, expected) {
 for (const name of ['words', 'buffer']) {
  const field = Object.getOwnPropertyDescriptor(ledger, name);
  if (!field || !Object.hasOwn(field, 'value') || field.value !== expected[name]) ledgerWorkError();
 }
}
function liveLedger(ledger, binding) {
 if (binding.failed) ledgerWorkError();
 try {metadata(ledger, binding.expected);} catch (error) {binding.failed = true;throw error;}
}
function invokeLedger(ledger, binding, method, args) {
 liveLedger(ledger, binding);
 if (args.some(value => value !== undefined && !['number', 'boolean'].includes(typeof value))) ledgerWorkError();
 const result = Reflect.apply(method, ledger, args);liveLedger(ledger, binding);return result;
}
export function bindKernelLedgerSharedWorkV1(ledger, originalCoordinator) {
 const issued = ledger && issuedLedgers.get(ledger);if (!issued) ledgerWorkError();
 const prior = ledgerBindings.get(ledger);
 if (prior) {
  if (prior.original !== originalCoordinator) ledgerWorkError();
  liveLedger(ledger, prior);return true;
 }
 metadata(ledger, issued);
 const backing = storage.buffer.call(issued.words);
 // External buffers include structured-clone physical aliases; JS wrapper identity cannot reserve those safely.
 if (!issued.native || !issued.allocated || !originalCoordinator || !(backing instanceof SharedArrayBuffer) ||
     storage[Symbol.toStringTag].call(issued.words) !== 'Int32Array' ||
     storage.byteOffset.call(issued.words) !== 0 || storage.byteLength.call(issued.words) !== 32768 ||
     sharedExtent.call(backing) !== 32768 || issued.buffer !== backing || !Object.isExtensible(ledger) ||
     Object.hasOwn(ledger, 'atomics') || kernelBuffers.has(backing)) ledgerWorkError();
 // Bind before any registration/issue/history; matching legacy counters do not mint fresh ownership.
 for (let index = 0; index < 8192; index++) if (ledgerAtomics.load(issued.words, index) !== 0) ledgerWorkError();
 for (const name of ['base', ...Object.keys(DIRECT_LEDGER)]) {
  if (Object.hasOwn(ledger, name)) ledgerWorkError();
 }
 const coordinator = createThreadHelperSharedWorkV1(originalCoordinator);
 const binding = {original:originalCoordinator, expected:issued, failed:false};
 kernelBuffers.set(backing, ledger);
 Object.defineProperty(ledger, 'atomics', {value:ledgerAtomics, writable:false, configurable:false});
 Object.defineProperty(ledger, 'base', {value:(...args) => invokeLedger(ledger, binding, originalBase, args)});
 for (const [name, method] of Object.entries(GUARDED_LEDGER)) {
  Object.defineProperty(ledger, name, {value:(...args) => {
   liveLedger(ledger, binding);
   // Guest-owned issue must use its own realm/ledger/facade; it cannot borrow the kernel actor's writer.
   if (name === 'issue') {
    const error = new TypeError('kernel ledger cannot issue guest request');error.code = 'KERNEL_LEDGER_ROLE';throw error;
   }
   if (!kernelWrites.has(name)) return invokeLedger(ledger, binding, method, args);
   if (args.some(value => value !== undefined && !['number', 'boolean'].includes(typeof value))) ledgerWorkError();
   try {
    const result = sharedHelperUnit(coordinator, () => invokeLedger(ledger, binding, method, args));
    liveLedger(ledger, binding);return result;
   } catch (error) {binding.failed = true;throw error;}
  }, writable:false, configurable:false});
 }
 ledgerBindings.set(ledger, binding);return true;
}
