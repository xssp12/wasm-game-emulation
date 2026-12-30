// Admission and bounded host intents. Dependencies: injected timer and port contracts.
export const RUN_STATE = Object.freeze({ ACTIVE: 0, HIDDEN: 1, RESUMING: 2, STOPPING: 3, STOPPED: 4 });
export class Lifecycle {
  constructor({ capacity = 1024, timers, publish = () => {}, invalidate = () => {},
    suspendPorts = () => {}, resumePorts = () => {}, stopTasks = () => {}, nowNs = null } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1024) throw new RangeError('deferred capacity');
    this.capacity = capacity; this.timers = timers; this.publish = publish;
    this.invalidate = invalidate; this.suspendPorts = suspendPorts;
    this.resumePorts = resumePorts; this.stopTasks = stopTasks;
    this.nowNs = nowNs;
    this.state = RUN_STATE.ACTIVE; this.epoch = 0; this.lastNowNs = 0;
    this.pending = 0; this.head = 0; this.tail = 0; this.intent = 0;
    this.kinds = new Uint32Array(capacity); this.tasks = new Uint32Array(capacity);
    this.a = new Float64Array(capacity); this.b = new Float64Array(capacity);
    this.sink = null; this.draining = false;
    this.lastGapNowMs = -1; this.timerSink = () => {};
    this.hostNowMs = 0; this.loopNowMs = -1; this.audioInterrupted = false; this.drawableMissing = false;
    this.stats = { gapCount: 0, gapMsTotal: 0, gapMsMax: 0, inputDroppedHidden: 0, presentsDroppedHidden: 0 };
    this.expirySink = (kind, a, b, deadline) => {
      if (this.state === RUN_STATE.RESUMING) this.sink(kind, a, b, deadline);
    };
  }
  admit() { return this.state === RUN_STATE.ACTIVE; }
  input(count) {
    if (!Number.isSafeInteger(count) || count < 0) return -22;
    if (this.admit()) return count;
    this.stats.inputDroppedHidden += count; return 0;
  }
  present() {
    if (this.admit() && !this.drawableMissing) return 0;
    this.stats.presentsDroppedHidden++; return 1;
  }
  pass(nowMs) {
    if (!Number.isFinite(nowMs) || nowMs < this.loopNowMs) return -5;
    const previous = this.loopNowMs; this.loopNowMs = nowMs;
    if (previous >= 0 && nowMs - previous >= 1000) {
      return this.recordGap(nowMs - previous, nowMs);
    }
    return 0;
  }
  recordGap(gapMs, nowMs) {
    // Two observations closer than the minimum suspension gap share one epoch.
    if (this.lastGapNowMs >= 0 && nowMs - this.lastGapNowMs < 1000) return 0;
    const status = this.advanceEpoch(); if (status < 0) return status;
    this.lastGapNowMs = nowMs; this.stats.gapCount++; this.stats.gapMsTotal += gapMs;
    this.stats.gapMsMax = Math.max(this.stats.gapMsMax, gapMs);
    this.invalidate(this.epoch); this.publish(this.state, this.epoch); return 0;
  }
  event(type, hostMs, sink = this.timerSink) {
    const gapMs = typeof type === 'object' && type !== null ? type.gapMs : null;
    if (typeof type === 'object' && type !== null) type = type.type;
    if (!Number.isFinite(hostMs) || hostMs < this.hostNowMs) return -5;
    if (!['visible','hidden','audio-interrupted','audio-resumed','drawable-lost','drawable-restored','resumed-after-gap'].includes(type)) return -22;
    if (type === 'resumed-after-gap' && (!Number.isFinite(gapMs) || gapMs < 1000 || typeof this.nowNs !== 'function')) return -22;
    this.hostNowMs = hostMs;
    if (type === 'resumed-after-gap') {
      const stamp = this.nowNs() / 1000000;
      if (!Number.isFinite(stamp) || stamp < this.loopNowMs) return -5;
      this.loopNowMs = stamp; return this.recordGap(gapMs, stamp);
    }
    if (type === 'hidden') return this.suspend();
    if (type === 'visible') {
      if (typeof this.nowNs !== 'function') return -22;
      return this.resume(this.nowNs(), sink);
    }
    if (type === 'audio-interrupted') { this.audioInterrupted = true; return this.interruptAudio(); }
    if (type === 'audio-resumed') { this.audioInterrupted = false; return 0; }
    if (type === 'drawable-lost') { this.drawableMissing = true; return this.loseDrawable(); }
    if (type === 'drawable-restored') { this.drawableMissing = false; return 0; }
    return 0;
  }
  advanceEpoch() {
    if (this.epoch === 4294967295) return -75;
    this.epoch++; return 0;
  }
  suspend() {
    if (this.state === RUN_STATE.STOPPING || this.state === RUN_STATE.STOPPED) return -125;
    if (this.state === RUN_STATE.HIDDEN) return 0;
    const status = this.advanceEpoch(); if (status < 0) return status;
    this.state = RUN_STATE.HIDDEN; this.publish(this.state, this.epoch);
    this.invalidate(this.epoch); this.suspendPorts(); return 0;
  }
  resume(nowNs, sink = this.timerSink) {
    if (this.state === RUN_STATE.STOPPING || this.state === RUN_STATE.STOPPED) return -125;
    if (!Number.isSafeInteger(nowNs) || nowNs < 0 || typeof sink !== 'function') return -22;
    if (nowNs < this.lastNowNs) return -5;
    if (this.state === RUN_STATE.ACTIVE) { this.lastNowNs = nowNs; return 0; }
    if (this.state === RUN_STATE.RESUMING) return -16;
    const status = this.advanceEpoch(); if (status < 0) return status;
    this.lastNowNs = nowNs; this.state = RUN_STATE.RESUMING;
    const token = this.epoch;
    this.publish(this.state, token); this.invalidate(token);
    this.sink = sink;
    try {
      const expired = this.timers ? this.timers.expire(nowNs, this.expirySink) : 0;
      if (this.state !== RUN_STATE.RESUMING || this.epoch !== token) return -125;
      this.resumePorts(this.intent, token);
      if (this.state !== RUN_STATE.RESUMING || this.epoch !== token) return -125;
      this.intent = 0; this.state = RUN_STATE.ACTIVE;
      this.publish(this.state, token); return expired;
    } finally { this.sink = null; }
  }
  defer(kind, task, a = 0, b = 0) {
    if (this.state === RUN_STATE.STOPPING || this.state === RUN_STATE.STOPPED) return -125;
    if (!Number.isInteger(kind) || kind < 1 || kind > 4294967295 ||
        !Number.isInteger(task) || task < 0 || task > 4294967295 ||
        !Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return -22;
    if (this.pending === this.capacity) return -28;
    const position = this.tail;
    this.kinds[position] = kind; this.tasks[position] = task;
    this.a[position] = a; this.b[position] = b;
    this.tail = (position + 1) % this.capacity; this.pending++; return 0;
  }
  drain(sink) {
    if (!this.admit()) return 0;
    if (this.draining) return -16;
    this.draining = true;
    const count = this.pending; let delivered = 0;
    try {
      for (let entry = 0; entry < count && this.admit(); entry++) {
        const position = this.head, kind = this.kinds[position], task = this.tasks[position];
        const a = this.a[position], b = this.b[position];
        this.head = (position + 1) % this.capacity; this.pending--; delivered++;
        sink(kind, task, a, b);
      }
    } finally { this.draining = false; }
    return delivered;
  }
  interruptAudio() { this.intent |= 1; return 0; }
  loseDrawable() { this.intent |= 2; return 0; }
  stop(reason = 0) {
    if (this.state === RUN_STATE.STOPPED || this.state === RUN_STATE.STOPPING) return 0;
    const status = this.advanceEpoch(); if (status < 0) return status;
    this.state = RUN_STATE.STOPPING; this.publish(this.state, this.epoch);
    this.pending = 0; this.head = 0; this.tail = 0; this.intent = 0;
    this.stopTasks(reason); return 0;
  }
  finishStop() {
    if (this.state === RUN_STATE.STOPPED) return 0;
    if (this.state !== RUN_STATE.STOPPING) return -22;
    this.state = RUN_STATE.STOPPED; this.publish(this.state, this.epoch); return 0;
  }
}
