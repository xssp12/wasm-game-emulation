// Kernel clock domain, explicit wall steps, and integer deadlines. No imports.
const BILLION = 1000000000;
const MONOTONIC_IDS = Object.freeze([1, 4, 6, 7, 9]);
const REALTIME_IDS = Object.freeze([0, 5, 8, 11]);
function wallFractionNs(ms, seconds) { return Math.round((ms - seconds * 1000) * 1000000); }
export class KernelClock {
  constructor(port, baseNs = 1000000000000) {
    this.port = port; this.baseNs = baseNs;
    const rawMs = port.monotonicMs();
    this.bootRawMs = port.bootEpoch ?? rawMs; this.previousNs = baseNs;
    this.wallMs = port.wallMs(); this.wallAnchorNs = baseNs + Math.floor((rawMs - this.bootRawMs) * 1000000);
    this.realtimeScratch = [0, 0];
  }
  monotonicAtMs(ms) { return this.baseNs + Math.floor((ms - this.bootRawMs) * 1000000); }
  monotonicNs() {
    let value = this.baseNs + Math.floor((this.port.monotonicMs() - this.bootRawMs) * 1000000);
    if (this.pagePublisher?.raiseFloor && Number.isSafeInteger(value)) value = this.pagePublisher.raiseFloor(value);   // the shared floor (no read goes back)
    if (!Number.isSafeInteger(value) || value < this.previousNs) return -5;
    this.previousNs = value;
    return value;
  }
  realtimeAt(mono, out) {
    const wallSec = Math.floor(this.wallMs / 1000);
    const ns = wallFractionNs(this.wallMs, wallSec) + mono - this.wallAnchorNs;
    const seconds = Math.floor(ns / BILLION);
    out[0] = wallSec + seconds; out[1] = ns - seconds * BILLION;
    return 0;
  }
  realtime(out = this.realtimeScratch) {
    const mono = this.monotonicNs();
    return mono < 0 ? mono : this.realtimeAt(mono, out);
  }
  stepWall(ms) {
    if (!Number.isFinite(ms) || ms < 0) return -22;
    const mono = this.monotonicNs();
    if (mono < 0) return mono;
    this.realtimeAt(mono, this.realtimeScratch);
    const wholeSec = Math.floor(ms / 1000), fraction = wallFractionNs(ms, wholeSec);
    const carry = Math.floor(fraction / BILLION), proposedSec = wholeSec + carry, proposedNs = fraction - carry * BILLION;
    if (proposedSec < this.realtimeScratch[0] ||
        (proposedSec === this.realtimeScratch[0] && proposedNs < this.realtimeScratch[1])) return -22;
    const oldWall = this.wallMs, oldAnchor = this.wallAnchorNs;
    this.wallMs = ms; this.wallAnchorNs = mono;
    // a successful authority adjustment becomes visible in the same publication.
    const published = this.pagePublisher?.publish(mono, this.pagePublisher.epoch, true) ?? 0;
    if (published < 0) { this.wallMs = oldWall; this.wallAnchorNs = oldAnchor; }
    return published;
  }
  read(id, out = this.realtimeScratch, startedNs = this.baseNs) {
    if (MONOTONIC_IDS.includes(id)) return this.monotonicNs();
    if (REALTIME_IDS.includes(id)) return this.realtime(out);
    if (id === 2 || id === 3) {
      const mono = this.monotonicNs(); return mono < 0 ? mono : mono - startedNs;
    }
    return -22;
  }
  relativeDeadline(ns) {
    if (!Number.isSafeInteger(ns) || ns < 0) return -22;
    const now = this.monotonicNs();
    if (now < 0) return now;
    return Number.isSafeInteger(now + ns) ? now + ns : -75;
  }
  toWorkerDeadline(deadlineNs, workerNow) {
    if (!Number.isSafeInteger(deadlineNs) || typeof workerNow !== 'function') return -22;
    const now = this.monotonicNs();
    if (now < 0) return now;
    const workerMs = workerNow();
    return Number.isFinite(workerMs) ? workerMs + (deadlineNs - now) / 1000000 : -22;
  }
  realtimeDeadline(seconds, nanoseconds) {
    if (!Number.isSafeInteger(seconds) || !Number.isInteger(nanoseconds) || nanoseconds < 0 || nanoseconds >= BILLION) return -22;
    const now = this.monotonicNs();
    if (now < 0) return now;
    this.realtimeAt(now, this.realtimeScratch);
    const delta = (seconds - this.realtimeScratch[0]) * BILLION + nanoseconds - this.realtimeScratch[1];
    return Number.isSafeInteger(now + delta) ? now + delta : -75;
  }
}
