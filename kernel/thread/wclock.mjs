// wclock: the Worker's reader of the kernel's clock page (version 2). A read is a seqlock snapshot (sequence, fields, sequence; retried; after `retries` the caller takes the kernel path).
// Time is kept in the KERNEL THREAD's performance.now() domain (small numbers, full double precision; an epoch-based host time would round to about
// 0.24 us): the Worker's own performance.now() plus its calibrated offset to the kernel thread's. The projection is the kernel's own formula,
// baseNs + floor((kernelMs - bootRawMs) * 1e6), with the page's base and boot, so at the same kernel instant it equals KernelClock.monotonicNs exactly;
// it is never below the page's published value. The answer is max(projection, the page's shared floor), and the floor is raised to it (read first,
// CAS only when higher), so no thread and no kernel-path read ever sees time go back. REALTIME = that monotonic value + the page's wall anchor.
// Page v2 (96 bytes): 0 sequence, 4 version, 8 f64 anchor (common host ms, for the older readers), 16 u64 monotonic at the anchor, 24 u64 boot, 32 / 36
// realtime at the anchor (epoch ns as two words), 40 generation, 44 reserved, 48 f64 published at (common host ms), 56 quantum, 60 alive,
// 64 f64 the kernel thread's ms of the publication (the same reading as 16), 72 i64 the shared floor, 80 f64 bootRawMs, 88 f64 baseNs.
const WORD = 4294967296, SECOND = 1000000000;
export const WCLOCK_PAGE_VERSION = 2, WCLOCK_PAGE_BYTES = 96, FLOOR_INDEX = 9;
// Atomic max on the page's floor cell; returns the value the caller must answer (>= value).
export function raiseFloor(sab, value) {
  const f = new BigInt64Array(sab), v = BigInt(value);
  for (;;) {
    const cur = Atomics.load(f, FLOOR_INDEX);
    if (cur >= v) return Number(cur);
    if (Atomics.compareExchange(f, FLOOR_INDEX, cur, v) === cur) return value;
  }
}
export class WorkerClock {
  // now: this thread's performance.now(); offsetMs: the kernel thread's performance.now() minus this thread's (calibrated)
  // mutant (tests only): 'noSeq' (the sequence is not re-checked), 'localFloor' (a per-reader floor instead of the shared one), 'staleUsed' (no staleness check)
  constructor({handle, now = () => performance.now(), offsetMs = 0, retries = 8, staleMs = 2000, mutant = null}) {
    if (!handle || handle.sab?.byteLength !== WCLOCK_PAGE_BYTES || handle.layoutRevision !== WCLOCK_PAGE_VERSION) throw new TypeError('clock page v2 required');
    this.sab = handle.sab; this.w32 = new Int32Array(this.sab); this.dv = new DataView(this.sab);
    this.now = now; this.offsetMs = offsetMs; this.retries = retries; this.staleMs = staleMs; this.mutant = mutant; this.last = 0;
    this.stats = {local: 0, torn: 0, stale: 0, dead: 0};
  }
  // {mono, kernelMs, boot, base, realSec, realNs} or null (torn after the retries, stale, not alive: the kernel path)
  snapshot() {
    const v = this.dv;
    for (let n = 0; n < this.retries; n++) {
      const seq = Atomics.load(this.w32, 0);
      if (seq & 1) continue;
      const version = v.getUint32(4, true), mono = v.getUint32(16, true) + v.getUint32(20, true) * WORD;
      const low = v.getUint32(32, true), high = v.getUint32(36, true), alive = v.getUint32(60, true);
      const kernelMs = v.getFloat64(64, true), boot = v.getFloat64(80, true), base = v.getFloat64(88, true);
      if (this.mutant !== 'noSeq' && seq !== Atomics.load(this.w32, 0)) continue;
      if (version !== WCLOCK_PAGE_VERSION || alive !== 1 || !(kernelMs > 0) || !Number.isSafeInteger(base)) { this.stats.dead++; return null; }
      if (this.mutant !== 'staleUsed' && this.now() + this.offsetMs - kernelMs > this.staleMs) { this.stats.stale++; return null; }
      // the realtime at the anchor: epoch nanoseconds as (low, high) -> seconds and nanoseconds, exactly (four 16-bit limbs)
      let seconds = 0, carry = 0;
      for (let position = 3; position >= 0; position--) {
        const part = ((position >= 2 ? high : low) >>> ((position & 1) * 16)) & 65535, expanded = carry * 65536 + part, digit = Math.floor(expanded / SECOND);
        carry = expanded - digit * SECOND; seconds = seconds * 65536 + digit;
      }
      return {mono, kernelMs, boot, base, realSec: seconds, realNs: carry};
    }
    this.stats.torn++;
    return null;
  }
  // the monotonic value in ns, or -1 (take the kernel path)
  monotonicNs(snap = this.snapshot()) {
    if (!snap) return -1;
    const projection = Math.max(snap.mono, snap.base + Math.floor((this.now() + this.offsetMs - snap.boot) * 1000000));
    this.stats.local++;
    if (this.mutant === 'localFloor') { this.last = Math.max(this.last, projection); return this.last; }
    return raiseFloor(this.sab, projection);
  }
  // [seconds, nanoseconds] into out, or -1
  realtime(out) {
    const snap = this.snapshot(); if (!snap) return -1;
    const mono = this.monotonicNs(snap), ns = snap.realNs + (mono - snap.mono), carry = Math.floor(ns / SECOND);
    out[0] = snap.realSec + carry; out[1] = ns - carry * SECOND;
    return 0;
  }
}
