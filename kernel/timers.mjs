// Fixed-capacity scheduler. Dependencies: none. All hot storage is preallocated.
const SLOT_SCALE = 16777216;
const MAX_GENERATION = 536870911;

export class TimerHeap {
  constructor(capacity = 4096) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity >= SLOT_SCALE) {
      throw new RangeError('invalid timer capacity');
    }
    this.capacity = capacity;
    this.heap = new Uint32Array(capacity);
    this.position = new Int32Array(capacity).fill(-1);
    this.due = new Float64Array(capacity);
    this.order = new Float64Array(capacity);
    this.generations = new Uint32Array(capacity);
    this.kinds = new Int32Array(capacity);
    this.argA = new Float64Array(capacity);
    this.argB = new Float64Array(capacity);
    this.free = new Uint32Array(capacity);
    this.batch = new Uint32Array(capacity);
    this.batchGeneration = new Uint32Array(capacity);
    for (let i = 0; i < capacity; i++) this.free[i] = capacity - 1 - i;
    this.freeCount = capacity; this.size = 0; this.pending = 0;
    this.nextOrder = 0; this.expiring = false;
  }

  earlier(a, b) {
    return this.due[a] < this.due[b] ||
      (this.due[a] === this.due[b] && this.order[a] < this.order[b]);
  }

  swap(a, b) {
    const x = this.heap[a], y = this.heap[b];
    this.heap[a] = y; this.heap[b] = x;
    this.position[x] = b; this.position[y] = a;
  }

  up(i) {
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (!this.earlier(this.heap[i], this.heap[parent])) break;
      this.swap(i, parent); i = parent;
    }
  }

  down(i) {
    while (2 * i + 1 < this.size) {
      let child = 2 * i + 1;
      if (child + 1 < this.size && this.earlier(this.heap[child + 1], this.heap[child])) child++;
      if (!this.earlier(this.heap[child], this.heap[i])) break;
      this.swap(i, child); i = child;
    }
  }

  detach(slot) {
    const i = this.position[slot];
    const last = this.heap[--this.size];
    if (i !== this.size) {
      this.heap[i] = last; this.position[last] = i;
      if (i > 0 && this.earlier(last, this.heap[(i - 1) >>> 1])) this.up(i);
      else this.down(i);
    }
    this.position[slot] = -2;
  }

  release(slot) {
    this.position[slot] = -1; this.pending--;
    if (this.generations[slot] < MAX_GENERATION) this.free[this.freeCount++] = slot;
  }

  add(deadline, kind, a, b) {
    if (!Number.isSafeInteger(deadline) || deadline < 0) return -22;
    if (!this.freeCount || this.nextOrder >= Number.MAX_SAFE_INTEGER) return -28;
    const slot = this.free[--this.freeCount];
    this.generations[slot]++;
    this.due[slot] = deadline; this.order[slot] = this.nextOrder++;
    this.kinds[slot] = kind; this.argA[slot] = a; this.argB[slot] = b;
    const at = this.size++; this.heap[at] = slot; this.position[slot] = at;
    this.pending++; this.up(at);
    return this.generations[slot] * SLOT_SCALE + slot;
  }

  cancel(handle) {
    if (!Number.isSafeInteger(handle) || handle <= 0) return false;
    const slot = handle % SLOT_SCALE, gen = Math.floor(handle / SLOT_SCALE);
    if (slot >= this.capacity || this.generations[slot] !== gen || this.position[slot] === -1) return false;
    if (this.position[slot] >= 0) this.detach(slot);
    this.release(slot);
    return true;
  }

  nextDeadline() { return this.size ? this.due[this.heap[0]] : Infinity; }

  expire(now, sink) {
    if (this.expiring) throw new Error('recursive timer expiration');
    this.expiring = true;
    let n = 0, fired = 0, cursor = 0;
    while (this.size && this.due[this.heap[0]] <= now) {
      const slot = this.heap[0]; this.detach(slot);
      this.batch[n] = slot; this.batchGeneration[n++] = this.generations[slot];
    }
    try {
      for (; cursor < n; cursor++) {
        const slot = this.batch[cursor];
        if (this.position[slot] !== -2 || this.generations[slot] !== this.batchGeneration[cursor]) continue;
        const kind = this.kinds[slot], a = this.argA[slot], b = this.argB[slot], deadline = this.due[slot];
        this.release(slot); fired++;
        sink(kind, a, b, deadline);
      }
    } finally {
      for (; cursor < n; cursor++) {
        const slot = this.batch[cursor];
        if (this.position[slot] === -2 && this.generations[slot] === this.batchGeneration[cursor]) {
          const at = this.size++; this.heap[at] = slot; this.position[slot] = at; this.up(at);
        }
      }
      this.expiring = false;
    }
    return fired;
  }
}
