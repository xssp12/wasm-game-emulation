// Descriptor references and queued waits own the same generation-fenced object.
export const OBJECT_KIND = Object.freeze({ SEM: 1, MUTEX: 2, EVENT: 3 });
const WORD = 4294967295, HANDLE_STRIDE = 65536;
const u32 = value => Number.isInteger(value) && value >= 0 && value <= WORD;
export class NtsyncState {
  constructor({ capacity = 4096, changed = () => {} } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > HANDLE_STRIDE) throw new RangeError('object capacity');
    this.capacity = capacity; this.changed = changed; this.live = 0; this.freeCount = capacity;
    this.free = new Uint32Array(capacity); this.kind = new Uint8Array(capacity);
    this.generation = new Uint32Array(capacity); this.refs = new Uint32Array(capacity);
    this.count = new Uint32Array(capacity); this.limit = new Uint32Array(capacity);
    this.owner = new Uint32Array(capacity); this.abandoned = new Uint8Array(capacity);
    this.waitSlots = new Uint32Array(64);
    for (let slot = 0; slot < capacity; slot++) this.free[slot] = capacity - slot - 1;
  }
  slot(id, required = 0) {
    if (!Number.isSafeInteger(id) || id < HANDLE_STRIDE) return -1;
    const slot = id % HANDLE_STRIDE, serial = Math.floor(id / HANDLE_STRIDE);
    if (slot >= this.capacity || !this.kind[slot] || this.generation[slot] !== serial) return -1;
    return !required || this.kind[slot] === required ? slot : -1;
  }
  create(kind, first, second) {
    if (!u32(first) || !u32(second) || kind < 1 || kind > 3 || !Number.isInteger(kind)) return -22;
    if (kind === OBJECT_KIND.SEM && first > second) return -22;
    if (kind === OBJECT_KIND.MUTEX && ((first === 0) !== (second === 0))) return -22;
    if (!this.freeCount) return -28;
    const slot = this.free[--this.freeCount];
    this.generation[slot]++; this.kind[slot] = kind; this.refs[slot] = 1;
    this.owner[slot] = kind === OBJECT_KIND.MUTEX ? first : 0;
    this.count[slot] = kind === OBJECT_KIND.EVENT ? Number(second !== 0) : kind === OBJECT_KIND.SEM ? first : second;
    this.limit[slot] = kind === OBJECT_KIND.EVENT ? Number(first !== 0) : kind === OBJECT_KIND.SEM ? second : 0;
    this.abandoned[slot] = 0; this.live++;
    return this.generation[slot] * HANDLE_STRIDE + slot;
  }
  retain(id) {
    const slot = this.slot(id); if (slot < 0) return -22;
    if (this.refs[slot] === WORD) return -75;
    this.refs[slot]++; return 0;
  }
  release(id) {
    const slot = this.slot(id); if (slot < 0) return -22;
    if (--this.refs[slot]) return 0;
    this.kind[slot] = 0; this.live--;
    if (this.generation[slot] !== WORD) this.free[this.freeCount++] = slot;
    return 0;
  }
  references(id) { const slot = this.slot(id); return slot < 0 ? 0 : this.refs[slot]; }
  read(id, words) {
    const slot = this.slot(id); if (slot < 0) return -22;
    const kind = this.kind[slot];
    words[0] = kind === OBJECT_KIND.MUTEX ? this.owner[slot] : kind === OBJECT_KIND.SEM ? this.count[slot] : this.limit[slot];
    words[1] = kind === OBJECT_KIND.SEM ? this.limit[slot] : this.count[slot];
    return this.abandoned[slot] ? -130 : 0;
  }
  eventSet(id, words) {
    const slot = this.slot(id, OBJECT_KIND.EVENT); if (slot < 0) return -22;
    words[0] = this.count[slot]; this.count[slot] = 1; this.changed(id); return 0;
  }
  eventReset(id, words) {
    const slot = this.slot(id, OBJECT_KIND.EVENT); if (slot < 0) return -22;
    words[0] = this.count[slot]; this.count[slot] = 0; return 0;
  }
  eventPulse(id, words) {
    const slot = this.slot(id, OBJECT_KIND.EVENT); if (slot < 0) return -22;
    const retained = this.retain(id); if (retained < 0) return retained;
    words[0] = this.count[slot]; this.count[slot] = 1;
    try { this.changed(id); } finally { this.count[slot] = 0; this.release(id); }
    return 0;
  }
  semRelease(id, amount, words) {
    const slot = this.slot(id, OBJECT_KIND.SEM); if (slot < 0 || !u32(amount)) return -22;
    const previous = this.count[slot]; if (amount > this.limit[slot] - previous) return -75;
    words[0] = previous; this.count[slot] = previous + amount; this.changed(id); return 0;
  }
  mutexUnlock(id, owner, words) {
    const slot = this.slot(id, OBJECT_KIND.MUTEX); if (slot < 0 || !u32(owner) || !owner) return -22;
    if (owner !== this.owner[slot]) return -1;
    words[1] = this.count[slot]; this.count[slot]--;
    if (!this.count[slot]) { this.owner[slot] = 0; this.changed(id); }
    return 0;
  }
  mutexKill(id, owner) {
    const slot = this.slot(id, OBJECT_KIND.MUTEX); if (slot < 0 || !u32(owner) || !owner) return -22;
    if (owner !== this.owner[slot]) return -1;
    this.owner[slot] = 0; this.count[slot] = 0; this.abandoned[slot] = 1;
    this.changed(id); return 0;
  }
  validate(objects, count, owner, all, alert) {
    if (!Number.isInteger(count) || count < 0 || count > 64 || objects.length < count || !u32(owner) || !owner) return -22;
    if (all !== true && all !== false) return -22;
    for (let position = 0; position < count; position++) {
      const slot = this.slot(objects[position]); if (slot < 0) return -22;
      if (all) for (let earlier = 0; earlier < position; earlier++) if (this.waitSlots[earlier] === slot) return -22;
      this.waitSlots[position] = slot;
    }
    if (alert) {
      const slot = this.slot(alert, OBJECT_KIND.EVENT); if (slot < 0) return -22;
      if (all) for (let position = 0; position < count; position++) if (this.waitSlots[position] === slot) return -22;
    }
    return 0;
  }
  ready(slot, owner) {
    return this.kind[slot] === OBJECT_KIND.MUTEX
      ? (!this.owner[slot] || this.owner[slot] === owner) && this.count[slot] < WORD
      : this.count[slot] !== 0;
  }
  take(slot, owner) {
    if (this.kind[slot] === OBJECT_KIND.MUTEX) {
      this.owner[slot] = owner; this.count[slot]++;
      const status = this.abandoned[slot] ? -130 : 0; this.abandoned[slot] = 0; return status;
    }
    if (this.kind[slot] === OBJECT_KIND.SEM || !this.limit[slot]) this.count[slot]--;
    return 0;
  }
  tryWait(objects, count, owner, all, alert, result) {
    const valid = this.validate(objects, count, owner, all, alert); if (valid < 0) return valid;
    if (all) {
      let ready = true;
      for (let position = 0; position < count; position++) if (!this.ready(this.waitSlots[position], owner)) ready = false;
      if (ready) {
        let status = 0;
        for (let position = 0; position < count; position++) if (this.take(this.waitSlots[position], owner) < 0) status = -130;
        result[0] = 0; return status;
      }
    } else if (!all) {
      for (let position = 0; position < count; position++) if (this.ready(this.waitSlots[position], owner)) {
        result[0] = position; return this.take(this.waitSlots[position], owner);
      }
    }
    if (alert) {
      const slot = this.slot(alert);
      if (this.ready(slot, owner)) { result[0] = count; return this.take(slot, owner); }
    }
    return -11;
  }
}
