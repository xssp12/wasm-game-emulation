import {windowView} from '../../core/raw-write.mjs';   // syscalls on VAs
// Private semaphore sets and bounded operations; general IPC ownership remains unqualified.
export class SemaphoreNamespace {
  constructor(kernel) {
    this.kernel = kernel;
    this.sets = new Map();
    this.nextId = 1;
  }

  refuse(call, feature) {
    const counts = this.kernel.unsupportedCounts;
    const previous = counts.get(call.number) ?? 0;
    counts.set(call.number, previous + 1);
    if (!previous) {
      this.kernel.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number: call.number, feature});
      this.kernel.ports.events?.log?.('warning', feature + ' is unavailable');
    }
    return -38;
  }

  create(call) {
    const count = call.i32(1), flags = call.u32(2);
    // nsems is signed32, including a nonzero high syscall word.
    if (count <= 0) return -22;
    if (call.i32(0)) return this.refuse(call, 'sysv.named-key');
    if ((flags & ~1536) !== 384) return this.refuse(call, 'sysv.permissions');
    // This bounds supported storage; it is not a claimed Linux quota or SEMMSL value.
    if (count > 2 || this.sets.size >= 1024 || this.nextId >= 2147483647) {
      return this.refuse(call, 'sysv.capacity');
    }
    let values;
    try {
      values = new Uint16Array(count);
    } catch {
      return -12;
    }
    const id = this.nextId++;
    this.sets.set(id, {owner: call.task.process.pid, values});
    return id;
  }

  lookup(call) {
    const set = this.sets.get(call.i32(0));
    if (!set) return -22;
    if (set.owner !== call.task.process.pid) return this.refuse(call, 'sysv.owner');
    return set;
  }

  control(call) {
    const set = this.lookup(call);
    if (typeof set === 'number') return set;
    const command = call.i32(2), index = call.i32(1), values = set.values;
    if (command === 0) {
      this.sets.delete(call.i32(0));
      return 0;
    }
    if (command === 12 || command === 16) {
      if (index < 0 || index >= values.length) return -22;
      if (command === 12) return values[index];
      const value = call.i32(3);
      if (value < 0 || value > 32767) return -34;
      values[index] = value;
      return 0;
    }
    if (command !== 13 && command !== 17) {
      if ([1, 2, 3, 11, 14, 15, 18, 19, 20].includes(command) || (command & 256 && command < 512)) {
        return this.refuse(call, 'sysv.control');
      }
      return -22;
    }
    const mem = call.task.mem, address = this.kernel.uapi.pointer(call, 3), length = values.length * 2;
    const direction = command === 13 ? 'write' : 'read';
    if (address <= 0) return -14;
    if (!mem.range(address, length, direction)) {
      return mem.range(address, 1, direction) ? this.refuse(call, 'sysv.partial-copy') : -14;
    }
    const bytes = new Uint8Array(length);
    if (command === 13) {
      for (let at = 0; at < values.length; at++) {
        bytes[at * 2] = values[at] & 255;
        bytes[at * 2 + 1] = values[at] >>> 8;
      }
      return mem.copyFrom(address, bytes);
    }
    const copied = mem.copyTo(address, bytes);
    if (copied < 0) return copied;
    for (let at = 0; at < values.length; at++) if (bytes[at * 2 + 1] & 128) return -34;
    for (let at = 0; at < values.length; at++) values[at] = bytes[at * 2] + bytes[at * 2 + 1] * 256;
    return 0;
  }

  timeout(call) {
    if (call.number !== 220) return false;
    const address = this.kernel.uapi.pointer(call, 3), mem = call.task.mem;
    if (address < 0) return -14;
    if (!address) return false;
    if (!mem.range(address, 16)) return -14;
    if (mem.i32(address + 4) < 0 || mem.u32(address + 12) || mem.u32(address + 8) >= 1000000000) {
      return -22;
    }
    return !(mem.u32(address) || mem.u32(address + 4) || mem.u32(address + 8));
  }

  operate(call) {
    const expired = this.timeout(call);
    if (typeof expired === 'number') return expired;
    const count = call.u32(2);
    if (!count) return -22;
    if (call.hi(2) || count > 2) return this.refuse(call, 'sysv.operation-count');
    const set = this.lookup(call);
    if (typeof set === 'number') return set;
    const mem = call.task.mem, address = this.kernel.uapi.pointer(call, 1);
    if (address <= 0 || !mem.range(address, count * 6)) return -14;
    // Evaluate all operations against private scratch; no failed prefix commits.
    const staged = set.values.slice();
    for (let at = 0; at < count; at++) {
      const op = windowView(mem, address + at * 6, 6), index = op.getUint16(0, true);   // syscalls on VAs
      const delta = op.getInt16(2, true), flags = op.getUint16(4, true);
      if (index >= staged.length) return -27;
      if (flags & ~2048) return this.refuse(call, 'sysv.operation-flags');
      const previous = staged[index], next = previous + delta;
      if (next > 32767) return -34;
      if (next < 0 || (!delta && previous)) {
        return flags & 2048 || expired ? -11 : this.refuse(call, 'sysv.blocking');
      }
      staged[index] = next;
    }
    set.values.set(staged);
    return 0;
  }
}
