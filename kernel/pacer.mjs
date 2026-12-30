// a null coordinator takes the original direct path before allocating a callback.
// Worker-local pacing and address wake counters. Dependencies: none.
export const GARBAGE_OPERATION = Object.freeze({ SYSCALL: 0, KERNEL_CALL: 1, FUTEX: 2, LOCAL_CLOCK: 3, GPU: 4, POLL: 5 });
export const GARBAGE_BYTES = Object.freeze([336, 16, 0, 0, 0, 0]);
const BYTE_LIMIT = 12582912;
const NO_HINT = () => false;
export class WakeTable {
  constructor(words, atomics = Atomics, { sharedWork = null } = {}) {
    this.perform=sharedWork===null ? null : sharedWork.perform.bind(sharedWork);
    if(sharedWork===null)Object.defineProperty(this,'perform',{writable:false,configurable:false});
    if (!(words instanceof Int32Array) || words.length !== 4096 ||
        !(words.buffer instanceof SharedArrayBuffer)) throw new TypeError('wake table storage');
    this.words = words; this.atomics = atomics;
  }
  bucket(address) { return (Math.imul(address >>> 2, 0x9e3779b1) >>> 20) & 4095; }
  generation(address) { return this.atomics.load(this.words, this.bucket(address)); }
  bump(address) { return (this.perform ?
   this.perform(()=>this.atomics.add(this.words, this.bucket(address), 1)) :
   this.atomics.add(this.words, this.bucket(address), 1)); }
  wake(words, index, address, count = Infinity) {
    if (this.perform) return this.perform(()=>{
      this.bump(address);
      return this.atomics.notify(words, index, count < 0 ? Infinity : count);
    });
      this.bump(address);
      return this.atomics.notify(words, index, count < 0 ? Infinity : count);
  }
}
export class Pacer {
  constructor({ mode, modeIndex = 0, sliceMs = 250, now = () => performance.now(),
    atomics = Atomics, safepoint = () => new ArrayBuffer(8),
    doorbell = () => new SharedArrayBuffer(0, { maxByteLength: 65536 }),
    wakeTable = null, signalHint = NO_HINT, stopped = NO_HINT, publishWait = NO_HINT, report = NO_HINT,
    sharedWork = null }) {
    this.perform=sharedWork===null ? null : sharedWork.perform.bind(sharedWork);
    if(sharedWork===null)Object.defineProperty(this,'perform',{writable:false,configurable:false});
    this.outside=sharedWork===null ? null : sharedWork.wait.bind(sharedWork);
    if(sharedWork===null)Object.defineProperty(this,'outside',{writable:false,configurable:false});
    if (!Number.isFinite(sliceMs) || sliceMs <= 0 || sliceMs > 1000) throw new RangeError('slice limit');
    this.modeWord = mode; this.modeIndex = modeIndex; this.sliceMs = sliceMs;
    this.now = now; this.atomics = atomics; this.safepoint = safepoint;
    this.doorbell = doorbell; this.safepointBuffer = null; this.bellBuffer = null;
    this.wakes = wakeTable; this.signalHint = signalHint; this.stopped = stopped; this.publishWait = publishWait;
    this.report = report; this.invalidMode = null;
    this.bytes = 0; this.lastRingMs = now(); this.pendingRingMs = -1;
    this.retryBellAt = -Infinity;
    this.hidden = false;
    this.lifecycleWords = null; this.lifecycleIndex = 0;
    this.stats = { slices: 0, over16: 0, ringSliceMs: 0, rings: 0,
      overMs: 0, ringFailures: 0, ringSlices: 0, gapCount: 0, gapMsTotal: 0, gapMsMax: 0 };
  }
  mode() {
    const raw = this.atomics.load(this.modeWord, this.modeIndex);
    if (raw === 0 || raw === 1 || raw === 2) { this.invalidMode = null; return raw; }
    if (this.invalidMode !== raw) {
      this.invalidMode = raw; (this.perform ?
   this.perform(()=>this.report({ kind: 'invalid-pacing-mode', value: raw })) :
   this.report({ kind: 'invalid-pacing-mode', value: raw }));
    }
    return 0;
  }
  latch() { return this.mode() === 0 ? 1000 : this.sliceMs; }
  visibility(visible) { this.hidden = !visible; }
  bindVisibility(words, index) {
    if (!(words instanceof Int32Array) || !(words.buffer instanceof SharedArrayBuffer) ||
        !Number.isInteger(index) || index < 0 || index >= words.length) return -22;
    this.lifecycleWords = words; this.lifecycleIndex = index; return 0;
  }
  isHidden() {
    return this.hidden || this.lifecycleWords !== null &&
      this.atomics.load(this.lifecycleWords, this.lifecycleIndex) !== 0;
  }
  gap(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds < 1000) return -22;
    this.stats.gapCount++; this.stats.gapMsTotal += milliseconds;
    this.stats.gapMsMax = Math.max(this.stats.gapMsMax, milliseconds); return 0;
  }
  ring() {
    const attempted = this.now();
    if (attempted < this.retryBellAt) return false;
    try { this.bellBuffer = (this.perform ? this.perform(()=>this.doorbell()) : this.doorbell()); }
    catch { this.stats.ringFailures++; this.retryBellAt = attempted + 1000; return false; }
    this.retryBellAt = -Infinity;
    const at = this.now();
    this.stats.rings++; this.bytes = 0; this.lastRingMs = at;
    if (this.pendingRingMs < 0) this.pendingRingMs = at;
    return true;
  }
  tick() {
    if (this.isHidden() || this.mode() !== 2 || this.bytes === 0) return;
    if (this.bytes >= BYTE_LIMIT || this.now() - this.lastRingMs >= 10000) this.ring();
  }
  account(operation, count = 1) {
    if (!Number.isSafeInteger(count) || count < 0 || operation < 0 || operation >= GARBAGE_BYTES.length) return -22;
    this.bytes += GARBAGE_BYTES[operation] * count; this.tick();
    return 0;
  }
  wait(words, index, expected, requestedMs, latchedMs = 1000) {
    return (this.outside ?
   this.outside(()=>this.waitOutside(words,index,expected,requestedMs,latchedMs)) :
   this.waitOutside(words,index,expected,requestedMs,latchedMs));
  }
  waitOutside(words, index, expected, requestedMs, latchedMs) {
    if (typeof requestedMs !== 'number' || Number.isNaN(requestedMs) || requestedMs < 0 ||
        !Number.isFinite(latchedMs) || latchedMs <= 0) return -22;
    const duration = Math.min(Math.max(0, requestedMs), this.isHidden() ? this.sliceMs : this.latch(), latchedMs, 1000);
    const start = this.now();
    const outcome = this.atomics.wait(words, index, expected, duration);
    if (outcome === 'timed-out') {
      if (this.isHidden()) return outcome;
      this.safepointBuffer = (this.perform ?
   this.perform(()=>this.safepoint()) :
   this.safepoint()); this.stats.slices++;
      // Collector progress may require several allocation safepoints per slice.
      for (let poll = 1; poll < 8; poll++) {
        if (this.isHidden()) return outcome;
        this.safepointBuffer = (this.perform ? this.perform(()=>this.safepoint()) : this.safepoint());
      }
      const end = this.now(), late = Math.max(0, end - start - duration);
      const gap = late >= 1000;
      if (gap) this.gap(late);
      else {
        if (late > 16) this.stats.over16++;
        if (late > this.stats.overMs) this.stats.overMs = late;
      }
      if (this.pendingRingMs >= 0) {
        this.stats.ringSlices++;
        this.stats.ringSliceMs = Math.max(this.stats.ringSliceMs, end - this.pendingRingMs - (gap ? late : 0));
        this.pendingRingMs = -1;
      }
      this.tick();
    }
    return outcome;
  }
  waitFutex(words, index, expected, address, deadlineMs = Infinity) {
    return (this.outside ?
   this.outside(()=>this.waitFutexOutside(words,index,expected,address,deadlineMs)) :
   this.waitFutexOutside(words,index,expected,address,deadlineMs));
  }
  waitFutexOutside(words, index, expected, address, deadlineMs) {
    if (!this.wakes || typeof deadlineMs !== 'number' || Number.isNaN(deadlineMs)) return -22;
    const initialGeneration = this.wakes.generation(address);
    if (this.atomics.load(words, index) !== expected) return -11;
    const began = this.now(), latchedMs = this.latch();
    let blocked = false;
    try {
      (this.perform ? this.perform(()=>this.publishWait(address)) : this.publishWait(address));
      for (;;) {
        if ((this.perform ? this.perform(()=>this.stopped()) : this.stopped())) return -125;
        if ((this.perform ? this.perform(()=>this.signalHint()) : this.signalHint())) return -4;
        if (this.wakes.generation(address) !== initialGeneration) return 0;
        const at = this.now();
        if (at >= deadlineMs) return -110;
        if (deadlineMs === Infinity && at - began >= 1000) return 0;
        const slice = Math.min(deadlineMs - at, deadlineMs === Infinity ? 1000 - (at - began) : Infinity);
        const outcome = this.wait(words, index, expected, slice, latchedMs);
        if (outcome === 'ok') return 0;
        if (outcome === 'not-equal') return blocked ? 0 : -11;
        if (outcome < 0) return outcome;
        blocked = true;
      }
    } finally { (this.perform ? this.perform(()=>this.publishWait(0)) : this.publishWait(0)); }
  }
}
