// Clock transport: one kernel writer, bounded sequence reads, scalar/pair arithmetic. No imports.
const WORD = 4294967296;
const SECOND = 1000000000;
export const CLOCK_PAGE_VERSION = 2;   // v2 adds the kernel ms of the publication (64), the shared monotonic floor (72), bootRawMs (80), baseNs (88)
export const CLOCK_PAGE_BYTES = 96;

// This common host counter has an origin.
export function commonHostMs() { return performance.timeOrigin + performance.now(); }

function epochWords(seconds, fraction, out) {
  if (!Number.isSafeInteger(seconds) || seconds < 0 || !Number.isInteger(fraction) ||
      fraction < 0 || fraction >= SECOND) return -75;
  // Split multiplication before the epoch-nanoseconds product could lose integer bits.
  const lowSeconds = seconds % WORD, highSeconds = Math.floor(seconds / WORD);
  const bottom = (lowSeconds % 65536) * SECOND;
  const top = Math.floor(lowSeconds / 65536) * SECOND;
  const combined = bottom % WORD + (top % 65536) * 65536 + fraction;
  const high = Math.floor(bottom / WORD) + Math.floor(top / 65536) +
    highSeconds * SECOND + Math.floor(combined / WORD);
  if (!Number.isSafeInteger(high) || high > 2147483647) return -75;
  out[0] = combined % WORD; out[1] = high;
  return 0;
}

function secondsOf(low, high, out) {
  let seconds = 0, carry = 0;
  // Four short limbs keep the division remainder and every intermediate exact.
  for (let position = 3; position >= 0; position--) {
    const part = ((position >= 2 ? high : low) >>> ((position & 1) * 16)) & 65535;
    const expanded = carry * 65536 + part;
    const digit = Math.floor(expanded / SECOND);
    carry = expanded - digit * SECOND; seconds = seconds * 65536 + digit;
  }
  out[0] = seconds; out[1] = carry;
}

export function validClockHandle(handle) {
  return handle !== null && typeof handle === 'object' && handle.layoutRevision === CLOCK_PAGE_VERSION &&
    handle.sab instanceof SharedArrayBuffer && handle.sab.byteLength === CLOCK_PAGE_BYTES;
}

export class ClockPublisher {
  constructor({clock, now = commonHostMs, quantumNs = 0, kernelTime = false}) {
    this.clock = clock; this.now = now; this.quantumNs = quantumNs; this.kernelTime = kernelTime === true; this.kernelMs = 0;
    this.words = new Int32Array(new SharedArrayBuffer(CLOCK_PAGE_BYTES));
    this.view = new DataView(this.words.buffer);
    this.handle = Object.freeze({layoutRevision: CLOCK_PAGE_VERSION, sab: this.words.buffer});
    this.pair = [0, 0]; this.encoded = new Uint32Array(2);
    this.at = -Infinity; this.epoch = 0; this.generation = 0; this.lastMono = 0; this.closed = false;
    this.status = this.publish(clock.monotonicNs(), 0, true);
  }
  publish(stamp, epoch = this.epoch, force = false) {
    if (this.closed) return -125;
    // with kernelTime, the monotonic value and the kernel ms come from ONE reading of the kernel clock's port (a reader's projection is the kernel's formula)
    let ms = 0;
    if (this.kernelTime && typeof this.clock.monotonicAtMs === 'function') { ms = this.clock.port.monotonicMs(); stamp = Math.max(this.clock.monotonicAtMs(ms), this.lastMono); }
    if (!Number.isSafeInteger(stamp) || stamp < this.lastMono) return -5;
    const host = this.now();
    if (!Number.isFinite(host) || host < this.at) return -5;
    if (!Number.isInteger(epoch) || epoch < 0 || epoch > 4294967295 ||
        !Number.isInteger(this.quantumNs) || this.quantumNs < 0 || this.quantumNs > 4294967295) return -22;
    if (!force && epoch === this.epoch && host - this.at < 1000) return 0;
    if (this.generation === 4294967295) return -75;
    const real = this.clock.realtimeAt(stamp, this.pair);
    if (real < 0) return real;
    const encoded = epochWords(this.pair[0], this.pair[1], this.encoded);
    if (encoded < 0) return encoded;
    // Validate everything before the odd sequence; failed preparation leaves the page intact.
    Atomics.add(this.words, 0, 1);
    this.view.setUint32(4, CLOCK_PAGE_VERSION, true);
    this.view.setFloat64(8, host, true);
    for (let offset = 16; offset <= 24; offset += 8) {
      this.view.setUint32(offset, stamp % WORD, true);
      this.view.setUint32(offset + 4, Math.floor(stamp / WORD), true);
    }
    this.view.setUint32(32, this.encoded[0], true); this.view.setUint32(36, this.encoded[1], true);
    this.view.setUint32(40, this.generation + 1, true); this.view.setUint32(44, 0, true);
    this.view.setFloat64(48, host, true); this.view.setUint32(56, this.quantumNs, true);
    this.view.setUint32(60, 1, true);
    if (this.kernelTime) { this.view.setFloat64(64, ms, true); this.view.setFloat64(80, this.clock.bootRawMs, true); this.view.setFloat64(88, this.clock.baseNs, true); }
    Atomics.add(this.words, 0, 1);
    this.at = host; this.epoch = epoch; this.generation++; this.lastMono = stamp;
    return 0;
  }
  stop() {
    if (this.closed) return 0;
    Atomics.add(this.words, 0, 1);
    if (this.generation < 4294967295) this.generation++;
    this.view.setUint32(40, this.generation, true); this.view.setUint32(60, 0, true);
    Atomics.add(this.words, 0, 1); this.closed = true;
    return 0;
  }
}

// the shared monotonic floor (atomic max); returns the value to answer (>= value)
ClockPublisher.prototype.raiseFloor = function (value) {
  const f = new BigInt64Array(this.words.buffer), v = BigInt(value);
  for (;;) { const cur = Atomics.load(f, 9); if (cur >= v) return Number(cur); if (Atomics.compareExchange(f, 9, cur, v) === cur) return value; }
};
export class ClockReader {
  constructor({handle, protocol, now = commonHostMs, atomics = Atomics}) {
    if (!validClockHandle(handle) || typeof now !== 'function') throw new TypeError('clock capability');
    this.handle = handle; this.protocol = protocol; this.now = now; this.atomics = atomics;
    this.words = new Int32Array(handle.sab); this.view = new DataView(handle.sab);
    this.lastMono = 0; this.lastBoot = 0; this.rpcReads = 0; this.localReads = 0;
    this.realPair = [0, 0]; this.rpcWords = new Uint32Array(2); this.generation = 0; this.quantumNs = 0;
  }
  snapshot() {
    const v = this.view;
    for (let attempt = 0; attempt < 8; attempt++) {
      const sequence = this.atomics.load(this.words, 0);
      if (sequence & 1) continue;
      const version = v.getUint32(4, true), anchor = v.getFloat64(8, true);
      const mono = v.getUint32(16, true) + v.getUint32(20, true) * WORD;
      const boot = v.getUint32(24, true) + v.getUint32(28, true) * WORD;
      const low = v.getUint32(32, true), high = v.getUint32(36, true);
      const generation = v.getUint32(40, true), reserved = v.getUint32(44, true);
      const at = v.getFloat64(48, true), quantum = v.getUint32(56, true), alive = v.getUint32(60, true);
      const host = this.now();
      if (sequence !== this.atomics.load(this.words, 0)) continue;
      if (version !== CLOCK_PAGE_VERSION) return 1;
      if (alive === 0) return -125;
      if (alive !== 1 || reserved !== 0 || generation === 0 || !Number.isSafeInteger(mono) ||
          !Number.isSafeInteger(boot) || high > 2147483647 || !Number.isFinite(anchor) ||
          !Number.isFinite(at) || !Number.isFinite(host)) return -71;
      if (host - at > 2000) return 1;
      this.delta = Math.round((host - anchor) * 1000000);
      if (!Number.isSafeInteger(this.delta)) return -75;
      this.monoBase = mono; this.bootBase = boot; this.realLow = low; this.realHigh = high;
      this.generation = generation; this.quantumNs = quantum;
      return 0;
    }
    return 1;
  }
  monotonicNs() { return this.project(false); }
  bootNs() { return this.project(true); }
  project(boot) {
    const status = this.snapshot();
    if (status < 0) return status;
    let value;
    if (status === 1) {
      this.rpcReads++; value = this.protocol?.clockNs?.() ?? -95;
      if (!Number.isSafeInteger(value) || value < 0) return Number.isInteger(value) && value < 0 ? value : -5;
    } else {
      const base = boot ? this.bootBase : this.monoBase;
      value = Math.max(base, base + this.delta);
      if (!Number.isSafeInteger(value)) return -75;
      this.localReads++;
    }
    // Each reader has its own monotonic floor.
    value = Math.max(value, boot ? this.lastBoot : this.lastMono);
    if (boot) this.lastBoot = value; else this.lastMono = value;
    return value;
  }
  realtime(out) {
    if ((!Array.isArray(out) && !(out instanceof Float64Array)) || out.length !== 2 ||
        out.buffer instanceof SharedArrayBuffer) return -22;
    const status = this.snapshot();
    if (status < 0) return status;
    if (status === 1) {
      this.rpcReads++;
      const fallback = this.protocol?.realtime?.(this.realPair) ?? -95;
      if (fallback !== 0) return Number.isInteger(fallback) && fallback < 0 ? fallback : -71;
      // A successful transport status cannot turn malformed seconds/fraction into successful output.
      if (epochWords(this.realPair[0], this.realPair[1], this.rpcWords) < 0) return -71;
    } else {
      const extraHigh = Math.floor(this.delta / WORD);
      const totalLow = this.realLow + this.delta - extraHigh * WORD;
      const high = this.realHigh + extraHigh + Math.floor(totalLow / WORD);
      if (high < 0 || high > 2147483647) return -75;
      secondsOf(totalLow % WORD, high, this.realPair); this.localReads++;
    }
    out[0] = this.realPair[0]; out[1] = this.realPair[1]; return 0;
  }
  observeReply(stamp) {
    if (!Number.isSafeInteger(stamp) || stamp < 0) return false;
    this.lastMono = Math.max(this.lastMono, stamp); this.lastBoot = Math.max(this.lastBoot, stamp);
    return true;
  }
  visibility() { /* generation and base are acquired on every read; no private calibration survives. */ }
}
