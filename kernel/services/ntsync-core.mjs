// Fixed queues: membership owns object refs until completion or cancellation.
import { NtsyncState } from './ntsync-state.mjs';
const NODE_STRIDE = 65, WAIT_STRIDE = 1024, WORD = 4294967295;
export class NtsyncCore {
  constructor({ objectCapacity = 4096, waitCapacity = 1024, complete = () => {} } = {}) {
    if (!Number.isInteger(waitCapacity) || waitCapacity < 1 || waitCapacity > WAIT_STRIDE) throw new RangeError('wait capacity');
    this.capacity = waitCapacity; this.complete = complete; this.pending = 0;
    this.state = new NtsyncState({ capacity: objectCapacity, changed: id => this.changed(id) });
    this.phase = new Uint8Array(waitCapacity); this.serial = new Uint32Array(waitCapacity);
    this.free = new Uint32Array(waitCapacity); this.freeCount = waitCapacity;
    this.count = new Uint8Array(waitCapacity); this.all = new Uint8Array(waitCapacity);
    this.owner = new Uint32Array(waitCapacity); this.alert = new Float64Array(waitCapacity);
    this.deadline = new Float64Array(waitCapacity); this.token = new Float64Array(waitCapacity);
    this.objects = new Float64Array(waitCapacity * NODE_STRIDE); this.views = [];
    this.links = new Uint8Array(waitCapacity); this.prev = new Int32Array(this.objects.length);
    this.next = new Int32Array(this.objects.length); this.prev.fill(-1); this.next.fill(-1);
    this.first = new Int32Array(objectCapacity); this.last = new Int32Array(objectCapacity);
    this.first.fill(-1); this.last.fill(-1);
    this.dirty = new Float64Array(objectCapacity); this.marked = new Uint8Array(objectCapacity);
    this.dirtyHead = 0; this.dirtyTail = 0; this.dirtyCount = 0; this.scanning = false; this.notifying = false;
    this.done = new Uint32Array(waitCapacity); this.status = new Int32Array(waitCapacity);
    this.index = new Int32Array(waitCapacity); this.doneHead = 0; this.doneTail = 0; this.doneCount = 0;
    this.result = new Int32Array(2);
    for (let slot = 0; slot < waitCapacity; slot++) {
      this.free[slot] = waitCapacity - slot - 1;
      this.views.push(this.objects.subarray(slot * NODE_STRIDE, slot * NODE_STRIDE + 64));
    }
  }
  wait(objects, count, owner, all, alert, deadline, now, token, result) {
    if ((deadline !== Infinity && (!Number.isSafeInteger(deadline) || deadline < 0)) ||
        !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(token)) return -22;
    const status = this.state.tryWait(objects, count, owner, all, alert, result);
    if (status !== -11) return status;
    if (deadline <= now) return -110;
    if (!this.freeCount) return -28;
    const slot = this.free[--this.freeCount], base = slot * NODE_STRIDE;
    const length = count + Number(alert !== 0); let held = 0;
    for (; held < length; held++) {
      const id = held < count ? objects[held] : alert;
      const retained = this.state.retain(id);
      if (retained < 0) {
        for (let undo = 0; undo < held; undo++) this.state.release(this.objects[base + undo]);
        this.free[this.freeCount++] = slot; return retained;
      }
      this.objects[base + held] = id;
    }
    this.serial[slot]++; this.phase[slot] = 1; this.count[slot] = count; this.links[slot] = length;
    this.owner[slot] = owner; this.all[slot] = Number(all); this.alert[slot] = alert;
    this.deadline[slot] = deadline; this.token[slot] = token; this.pending++;
    for (let position = 0; position < length; position++) this.link(base + position);
    return this.serial[slot] * WAIT_STRIDE + slot;
  }
  link(node) {
    const object = this.state.slot(this.objects[node]), previous = this.last[object];
    this.prev[node] = previous; this.next[node] = -1;
    if (previous < 0) this.first[object] = node; else this.next[previous] = node;
    this.last[object] = node;
  }
  unlink(node) {
    const object = this.state.slot(this.objects[node]), previous = this.prev[node], next = this.next[node];
    if (previous < 0) this.first[object] = next; else this.next[previous] = next;
    if (next < 0) this.last[object] = previous; else this.prev[next] = previous;
    // Removed links remain readable until notifications finish, including duplicates.
  }
  slot(ticket) {
    if (!Number.isSafeInteger(ticket) || ticket < WAIT_STRIDE) return -1;
    const slot = ticket % WAIT_STRIDE;
    return slot < this.capacity && this.phase[slot] && this.serial[slot] === Math.floor(ticket / WAIT_STRIDE) ? slot : -1;
  }
  finish(slot, status, index) {
    this.phase[slot] = 2; this.pending--; this.status[slot] = status; this.index[slot] = index;
    const base = slot * NODE_STRIDE;
    // Unlink all memberships before releasing any duplicate object's last ref.
    for (let position = 0; position < this.links[slot]; position++) this.unlink(base + position);
    for (let position = 0; position < this.links[slot]; position++) this.state.release(this.objects[base + position]);
    this.done[this.doneTail] = slot; this.doneTail = (this.doneTail + 1) % this.capacity; this.doneCount++;
  }
  changed(id) {
    const object = this.state.slot(id); if (object < 0) return;
    if (!this.marked[object]) {
      this.marked[object] = 1; this.dirty[this.dirtyTail] = id;
      this.dirtyTail = (this.dirtyTail + 1) % this.dirty.length; this.dirtyCount++;
    }
    this.serviceDirty(); this.notify();
  }
  serviceDirty() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      while (this.dirtyCount) {
        const id = this.dirty[this.dirtyHead], object = id % 65536;
        this.dirtyHead = (this.dirtyHead + 1) % this.dirty.length; this.dirtyCount--; this.marked[object] = 0;
        if (this.state.slot(id) < 0) continue;
        let node = this.first[object];
        while (node >= 0) {
          const next = this.next[node], slot = Math.floor(node / NODE_STRIDE);
          if (this.phase[slot] === 1) {
            const status = this.state.tryWait(this.views[slot], this.count[slot], this.owner[slot],
              this.all[slot] !== 0, this.alert[slot], this.result);
            if (status !== -11) this.finish(slot, status, this.result[0]);
          }
          node = next;
        }
      }
    } finally { this.scanning = false; }
  }
  notify() {
    if (this.notifying || this.scanning) return;
    this.notifying = true;
    try {
      while (this.doneCount) {
        const slot = this.done[this.doneHead];
        this.doneHead = (this.doneHead + 1) % this.capacity; this.doneCount--;
        try { this.complete(this.token[slot], this.status[slot], this.index[slot]); }
        finally {
          this.phase[slot] = 0;
          if (this.serial[slot] !== WORD) this.free[this.freeCount++] = slot;
        }
      }
    } finally { this.notifying = false; }
  }
  cancel(ticket, status = -125) {
    const slot = this.slot(ticket); if (slot < 0) return -22;
    if (status !== -4 && status !== -125) return -22;
    if (this.phase[slot] === 1) this.finish(slot, status, -1);
    this.notify(); return 0;
  }
  interrupt(ticket) { return this.cancel(ticket, -4); }
  expire(now) {
    if (!Number.isSafeInteger(now) || now < 0) return -22;
    let expired = 0;
    for (let slot = 0; slot < this.capacity; slot++) if (this.phase[slot] === 1 && this.deadline[slot] <= now) {
      const status = this.state.tryWait(this.views[slot], this.count[slot], this.owner[slot],
        this.all[slot] !== 0, this.alert[slot], this.result);
      this.finish(slot, status === -11 ? -110 : status, status === -11 ? -1 : this.result[0]); expired++;
    }
    this.notify(); return expired;
  }
}
