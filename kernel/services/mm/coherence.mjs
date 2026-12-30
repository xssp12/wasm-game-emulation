// Page-lazy canonical bytes and word-level merge; file/memory capabilities are injected.
export class SharedCoherence {
 #validateWriter = null;
 bindWriter(validate) {
  if (typeof validate !== 'function' || this.#validateWriter && this.#validateWriter !== validate) {
   throw new TypeError('original coherence writer already bound');
  }
  this.#validateWriter = validate;
 }
 #check() {this.#validateWriter?.();}
 #mark(process, start, end) {
  if (!this.#validateWriter) return 0;
  this.#check();const status = process.space.zero.mark(start, end);this.#check();
  return status;
 }
 #copyPage(process, destination, page, legacyNotify = false) {
  const status = this.#mark(process, destination, destination + page.length);
  if (status < 0) return status;
  new Uint8Array(process.memory.buffer).set(page, destination);
  if (this.#validateWriter) {
   // Kernel coherence updates a read-only mirror without granting a guest write to it.
   process.space.registry.notifyWrite(destination, destination + page.length,
    new Uint8Array(process.memory.buffer));this.#check();
  } else if (legacyNotify) (process.initial.kmem ?? process.initial.mem).written(destination, page.length);   // the box handle (destination is a box address)
  return 0;
 }
 constructor({nowNs} = {}) {
  this.now = nowNs;this.files = new Map();this.processes = new Map();this.private = new Map();
  this.word = new Uint8Array(4);this.view = new DataView(this.word.buffer);
  // the space whose gated decrease handler runs now (set by the chain dispatch) and the spaces made inside it (a fork
  // child before its first thread runs): the only spaces whose tables a transition may lower.
  this.gatedSpace = null;this.freshSpaces = new Set();this.dispatchInstalled = false;this.aliasStats = {coherent:0, gaps:0, throughs:0};
 }
 register(process, record, description, initialize = true) {
  const file = description.file, key = file.node?.ino ?? file, shared = (record.flags & 1) !== 0;
  let entry = this.files.get(key);
  if (entry?.deferred) { const synced = this.#sync(entry); if (synced < 0) return synced; }   // a new holder sees current bytes
  if (!entry && !shared) {
   const held = description.retain();this.#check();if (held < 0) return held;
   const holder = {process, record, entry:null, description, shared:false, buffer:process.memory.buffer,
    view:new DataView(process.memory.buffer), bytes:new Uint8Array(process.memory.buffer)};
   let list = this.private.get(key);
   if (!list) {list = [];this.private.set(key, list);}
   list.push(holder);
   let state = this.processes.get(process);
   if (!state) {state = {holders:[], log:null, lastFull:-Infinity};this.processes.set(process, state);}
   state.holders.push(holder);return 0;
  }
  const fresh = !entry;
  if (!entry) entry = {file, description, pages:new Map(), views:new Map(), holders:[], dirty:new Set()};
  const staged = new Map();
  for (let off = record.offset; off < record.offset + record.end - record.start; off += 4096) {
   const page = Math.floor(off / 4096);if (entry.pages.has(page)) continue;
   const bytes = new Uint8Array(4096), n = file.readAt(page * 4096, bytes);this.#check();
   if (n < 0) return n;staged.set(page, bytes);
  }
  if (fresh) {
   const held = description.retain();this.#check();if (held < 0) return held;
   this.files.set(key, entry);
  }
  for (const [page, bytes] of staged) {
   entry.pages.set(page, bytes);entry.views.set(page, new DataView(bytes.buffer));
  }
  if (fresh) {
   const pending = this.private.get(key) ?? [];
   for (const holder of pending) {holder.entry = entry;entry.holders.push(holder);}
   this.private.delete(key);
  }
  const retained = description.retain();this.#check();if (retained < 0) return retained;
  const holder = {process, record, entry, description, shared, buffer:process.memory.buffer,
   view:new DataView(process.memory.buffer), bytes:new Uint8Array(process.memory.buffer)};
  entry.holders.push(holder);
  let state = this.processes.get(process);
  if (!state) {state = {holders:[], log:null, lastFull:-Infinity};this.processes.set(process, state);}
  state.holders.push(holder);
  if (initialize) {
   for (let off = record.offset; off < record.offset + record.end - record.start; off += 4096) {
    const result = this.#copyPage(process, record.start + off - record.offset,
     entry.pages.get(Math.floor(off / 4096)));
    if (result < 0) return result;
   }
  }
  return this.#afterRegister(entry, holder);
 }
 // an object with two or more shared holders becomes coherent when every holder's space may be lowered now; a
 // holder added to a coherent object is lowered at once (its own call holds its gate, or its space is fresh).
 #afterRegister(entry, holder) {
  // (Amendment 1, observers): a shared writable holder plus any other holder (a private read-only view sees the writer's stores) also makes the object coherent
  const observed = this.#aliased(entry);   // overlap: two holders of the same file pages, one of them able to store into the object
  if (!holder.shared && !(observed && !entry.coherent)) return 0;
  if (entry.coherent) {if (!this.#lowerable(holder.process.space)) {this.aliasStats.gaps++;this.#scheduleJob(entry);return 0;} return this.#cohere(holder);}   // a job lowers it
  const sharers = entry.holders.filter(h => h.shared);
  if (!observed) return 0;   // overlap: holders at disjoint offsets never observe each other's stores
  if (!sharers.every(h => this.#lowerable(h.process.space))) {this.aliasStats.gaps++;this.#scheduleJob(entry);return 0;}   // a job makes it coherent
  entry.coherent = true;this.aliasStats.coherent++;
  for (const h of sharers) {const status = this.#cohere(h);if (status < 0) return status;}
  return 0;
 }
 // overlap: do two holders cover a common file page, with both shared or one shared and writable? (pieces of one mapping, as a
 // translated space registers a mapping per box chunk, cover disjoint offsets and do not)
 // may the flush defer this object? (no two holders alias: pieces of one mapping, or one holder)
 #unobserved(entry, memo) {
  if (entry.holders.length === 1) return true;
  let unobserved = memo.get(entry);
  if (unobserved === undefined) {unobserved = !this.#aliased(entry);memo.set(entry, unobserved);}
  return unobserved;
 }
 #aliased(entry) {
  const hs = entry.holders, span = h => [h.record.offset, h.record.offset + h.record.end - h.record.start];
  for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
   const a = hs[i], b = hs[j], [a0, a1] = span(a), [b0, b1] = span(b);
   if (a1 <= b0 || b1 <= a0) continue;
   if (a.shared && b.shared || a.shared && (a.record.prot & 2) || b.shared && (b.record.prot & 2)) return true;
  }
  return false;
 }
 // with the chain dispatch installed, only the gated space and spaces made inside its handler; without it (stand-in rigs), any
 #lowerable(space) {return !this.dispatchInstalled || space === this.gatedSpace || this.freshSpaces.has(space) || !!this.jobSpaces?.has(space);}   // a job's spaces
 // a kernel job (chain.runGated) over the sharers' spaces makes the object coherent and lowers each shared holder whose space it
 // holds; the others (a space attached after the job was scheduled) get a new job. Until then those holders are polled at flush as before.
 #scheduleJob(entry) {
  if (!this.chain || entry.jobPending) return;
  const spaces = [...new Set(entry.holders.filter(h => h.shared && !h.lowered).map(h => h.process.space).filter(space => this.chain.spaceState(space)))];
  if (!spaces.length) return;
  entry.jobPending = true;this.aliasStats.jobs = (this.aliasStats.jobs ?? 0) + 1;
  this.chain.runGated(spaces, held => {
   entry.jobPending = false;
   if (!this.files.has(entry.file.node?.ino ?? entry.file) || this.files.get(entry.file.node?.ino ?? entry.file) !== entry) return;
   const sharers = entry.holders.filter(h => h.shared && !h.lowered);
   if (!sharers.length) return;
   if (!entry.coherent) {entry.coherent = true;this.aliasStats.coherent++;}
   this.jobSpaces = held;
   let left = false;
   try {
    for (const h of sharers) {
     if (!held.has(h.process.space)) {left = true;continue;}
     const status = this.#cohere(h);if (status < 0) throw Object.assign(new Error('cohere job: status ' + status), {code: 'COHERE_JOB'});
     this.aliasStats.jobLowered = (this.aliasStats.jobLowered ?? 0) + 1;
    }
   } finally {this.jobSpaces = null;}
   if (left) this.#scheduleJob(entry);
  });
 }
 #cohere(holder) {
  const space = holder.process.space, r = holder.record;
  holder.lowered = true;   // before the decrease: its phase 2 reads f with this holder's rows
  if (!space.coherentRows) {space.coherentRows = () => this.rowsOf(space);space.storeThrough = (at, n) => this.storeThrough(space, at, n);}
  if (typeof space.cohere !== 'function') return this.push(holder, r.start, r.end, false);
  return space.cohere(r.owner, r.start, r.end, () => this.push(holder, r.start, r.end, false));
 }
 // the coherent rows of one space (box addresses, page-aligned records, with their owner image)
 rowsOf(space) {
  const rows = [];
  for (const [process, state] of this.processes) if (process.space === space) for (const h of state.holders) if (h.shared && h.entry?.coherent && h.lowered) rows.push({owner:h.record.owner, start:h.record.start, end:h.record.end});
  return rows.sort((x, y) => x.start - y.start);
 }
 // [at, at + n) of `space` was just stored (a guest instruction run by the reference, or a kernel writer): push it from
 // its holder to the canonical copy and every other holder now.
 storeThrough(space, at, n) {
  let count = 0;
  for (const [process, state] of this.processes) {
   if (process.space !== space) continue;
   for (const h of state.holders) {
    if (!h.shared || !h.entry?.coherent || !h.lowered) continue;
    const lo = Math.max(at, h.record.start), hi = Math.min(at + n, h.record.end);
    if (hi <= lo) continue;
    const pushed = this.push(h, lo, hi, false);if (pushed < 0) return pushed;count += pushed;
   }
  }
  this.aliasStats.throughs++;return count;
 }
 // does this process hold (or could a fork make) a shared mapping? (the chain dispatch then gates the fork)
 holdsShared(process) {
  if (this.processes.get(process)?.holders.some(h => h.shared)) return true;
  return (process.space?.records ?? []).some(r => anonymousShared(r, process));
 }
 log(process, address, capacity) {
  if (!Number.isInteger(capacity) || capacity < 0 || capacity > 65536 ||
      !process.initial.mem.range(address, 8 + capacity * 16)) return -14;
  const state = this.processes.get(process) ?? {holders:[], log:null, lastFull:-Infinity};
  state.log = {address, capacity};this.processes.set(process, state);return 0;
 }
 push(holder, start, end, writeFile) {
  const {process, record, entry} = holder;
  if (holder.buffer !== process.memory.buffer) {
   holder.buffer = process.memory.buffer;holder.view = new DataView(holder.buffer);
  }
  const source = holder.view;let count = 0;
  // a page's span is compared as 32-bit words through typed views; only a differing word goes on below.
  if (!holder.words || holder.words.buffer !== holder.buffer) holder.words = new Uint32Array(holder.buffer);
  const words = holder.words;
  for (let at = Math.floor(start / 4) * 4; at < end;) {
   const first = record.offset + at - record.start, firstInside = first % 4096, page = Math.floor(first / 4096);
   const spanEnd = Math.min(end, at + 4096 - firstInside), canonical = entry.views.get(page);
   const canonicalWords = new Uint32Array(canonical.buffer, canonical.byteOffset, 1024);
   for (; at < spanEnd; at += 4) {
   const offset = record.offset + at - record.start, inside = offset % 4096;
   if (words[at >>> 2] === canonicalWords[inside >>> 2]) continue;
   const view = canonical, value = source.getUint32(at, true);
   const previous = view.getUint32(inside, true);
   if (value === previous) continue;
   view.setUint32(inside, value, true);entry.dirty.add(offset);count++;
   for (const other of entry.holders) {
    const r = other.record;
    if (other === holder || !other.shared && (r.prot & 2) || offset < r.offset ||
        offset >= r.offset + r.end - r.start) continue;
    if (other.buffer !== other.process.memory.buffer) {
     other.buffer = other.process.memory.buffer;other.view = new DataView(other.buffer);
     other.bytes = new Uint8Array(other.buffer);
    }
    const destination = r.start + offset - r.offset;
    // Preserve another writable shared holder's unmerged store to this same word.
    if (other.shared && (r.prot & 2) && other.view.getUint32(destination, true) !== previous) continue;
    const prepared = this.#mark(other.process, destination, destination + 4);
    if (prepared < 0) return prepared;
    other.view.setUint32(destination, value, true);
    other.process.space?.registry?.notifyWrite(destination, destination + 4, other.bytes);this.#check();
   }
   }
  }
  if (writeFile) {
   entry.writing = true;   // the file wrapper must not sync this object from inside its own write-back
   try {
   for (const offset of entry.dirty) {
    const page = entry.pages.get(Math.floor(offset / 4096));
    this.word.set(page.subarray(offset % 4096, offset % 4096 + 4));
    const result = entry.file.writeAt(offset, this.word);this.#check();
    if (result !== 4) return result < 0 ? result : -5;
   }
   } finally {entry.writing = false;}
   entry.dirty.clear();
  }
  return count;
 }
 // mark an object deferred; its file's read / write methods are wrapped once so that any access through
 // the file first pushes the deferred holders (and writes the file back), as the per-call flush would have
 #defer(entry) {
  entry.deferred = true;
  // wrap the content every open of the file shares (each open() makes a new file object), including truncate and allocate
  const file = entry.file, target = file?.node?.content ?? file, key = file?.node?.ino ?? file;
  if (!target || target.__deferWrapped) return;
  Object.defineProperty(target, '__deferWrapped', {value: true});
  const coherence = this;
  for (const name of ['read', 'readAt', 'write', 'writeAt', 'truncate', 'allocate']) {
   const original = target[name];
   if (typeof original !== 'function') continue;
   target[name] = function(...args) {
    const other = coherence.files.get(key);   // the object's own entry, by its key
    if (other && other.deferred && !other.writing) {
     const status = coherence.#sync(other);
     if (status < 0) return status;
    }   // not from its own write-back
    return original.apply(this, args);
   };
  }
 }
 #sync(entry) {
  entry.deferred = false;
  for (const holder of [...entry.holders]) {
   if (!holder.shared || !(holder.record.prot & 2)) continue;
   const result = this.push(holder, holder.record.start, holder.record.end, true);if (result < 0) return result;
  }
  return 0;
 }
 flush(process, force = false) {
  const state = this.processes.get(process);if (!state) return 0;
  const now = this.now();this.#check();
  const mem = process.initial.mem, full = force || !state.log || now - state.lastFull >= 2000000000;
  let ranges = null;
  if (state.log) {
   const {address, capacity} = state.log, count = mem.u32(address), overflow = mem.u32(address + 4);
   ranges = [];
   if (count < 0 || count > capacity || overflow) force = true;
   else {
    for (let n = 0; n < count; n++) {
     mem.pair(address + 8 + n * 16, mem.scratch);const start = mem.scratch[0];
     mem.pair(address + 16 + n * 16, mem.scratch);
     const length = mem.scratch[1] * 4294967296 + mem.scratch[0];
     if (!mem.range(start, length)) {force = true;break;}
     ranges.push([start, start + length]);
    }
   }
   mem.putU32(address, 0);mem.putU32(address + 4, 0);
  }
  let changed = 0, safety = false;
  const memo = new Map();   // one aliasing check per object per flush
  for (const holder of state.holders) {
   if (!holder.shared || !(holder.record.prot & 2)) continue;
   // (S): a lowered holder of a coherent object stores through; only its dirty words go to the file, and every 2 s it is compared in full (a safety net)
   if (!force && holder.lowered && holder.entry?.coherent) {
    if (now - (state.lastSafety ?? -Infinity) < 2000000000) {const written = this.push(holder, holder.record.start, holder.record.start, true);if (written < 0) return written;this.aliasStats.skipped = (this.aliasStats.skipped ?? 0) + 1;continue;}
    const result = this.push(holder, holder.record.start, holder.record.end, true);if (result < 0) return result;
    if (result > 0) this.aliasStats.missedStoreThrough = (this.aliasStats.missedStoreThrough ?? 0) + result;
    this.aliasStats.safetyChecks = (this.aliasStats.safetyChecks ?? 0) + 1;safety = true;changed += result;continue;
   }
   // an object with one holder has no other observer now; it is brought up to date when one appears
   if (!force && holder.entry && this.#unobserved(holder.entry, memo)) { this.#defer(holder.entry); continue; }   // no two holders alias
   const r = holder.record;
   if (full || force) {
    const result = this.push(holder, r.start, r.end, true);if (result < 0) return result;
    changed += result;
   } else {
    for (const [start, end] of ranges) {
     const lo = Math.max(start, r.start), hi = Math.min(end, r.end);
     if (hi <= lo) continue;
     const result = this.push(holder, lo, hi, false);if (result < 0) return result;
     changed += result;
    }
   }
  }
  if (safety) state.lastSafety = now;
  if (full || force) state.lastFull = now;return changed;
 }
 unregister(process, start, end) {
  const status = this.flush(process, true);if (status < 0) return status;
  const state = this.processes.get(process);if (!state) return 0;
  for (const holder of [...state.holders]) {
   if (holder.record.start >= end || holder.record.end <= start) continue;
   const r = holder.record;
   for (const [a, b] of [[r.start, Math.min(start, r.end)], [Math.max(end, r.start), r.end]]) {
    if (b <= a) continue;
    const part = {...holder, record:{...r, start:a, end:b, offset:r.offset + a - r.start}};
    holder.description.retain();this.#check();
    if (holder.entry) holder.entry.holders.push(part);
    else this.private.get(holder.description.file.node?.ino ?? holder.description.file).push(part);
    state.holders.push(part);
   }
   if (holder.entry) {
    holder.entry.holders.splice(holder.entry.holders.indexOf(holder), 1);
    if (!holder.entry.holders.length && !holder.entry.dirty.size) {
     this.files.delete(holder.entry.file.node?.ino ?? holder.entry.file);
     holder.entry.description.release();this.#check();
    }
   } else {
    const key = holder.description.file.node?.ino ?? holder.description.file, list = this.private.get(key);
    list.splice(list.indexOf(holder), 1);if (!list.length) this.private.delete(key);
   }
   holder.description.release();this.#check();
   state.holders.splice(state.holders.indexOf(holder), 1);
  }
  if (!state.holders.length && !state.log) this.processes.delete(process);return 0;
 }
 syncRecords(process) {
  const state = this.processes.get(process);if (!state) return 0;
  for (const holder of [...state.holders]) {
   const original = holder.record, file = holder.entry?.file ?? holder.description.file;
   // an anonymous holder has no file to match; it follows the process's shared anonymous records over its range.
   const records = process.space.records.filter(r => (holder.anonymous ? anonymousShared(r, process) : (r.file?.node ?? r.file) === (file.node ?? file)) &&
    r.start < original.end && r.end > original.start);
   if (!records.length) continue;
   const group = holder.entry ? holder.entry.holders : this.private.get(holder.description.file.node?.ino ??   // the registration's key
    holder.description.file), at = group.indexOf(holder), taskAt = state.holders.indexOf(holder);
   group.splice(at, 1);state.holders.splice(taskAt, 1);
   let first = true;
   for (const mapped of records) {
    const start = Math.max(original.start, mapped.start), end = Math.min(original.end, mapped.end);
    const record = {...mapped, start, end, offset:holder.anonymous ? start : mapped.offset + start - mapped.start};
    const part = {...holder, record};
    if (!first) {holder.description.retain();this.#check();}
    first = false;group.push(part);state.holders.push(part);
    if (holder.entry && !holder.shared && !(record.prot & 2)) {
     for (let offset = record.offset; offset < record.offset + end - start; offset += 4096) {
      const page = holder.entry.pages.get(Math.floor(offset / 4096));
      if (page) {
       const status = this.#copyPage(process, start + offset - record.offset, page, true);
       if (status < 0) return status;
      }
     }
    }
   }
  }
  return 0;
 }
 clone(parent, child) {
  this.freshSpaces.add(child.space);   // the child's space runs nothing yet
  try {return this.#clone(parent, child);} finally {this.freshSpaces.delete(child.space);}
 }
 #clone(parent, child) {
  if (child.space !== parent.space) {const shared = this.#shareAnonymous(parent, child);if (shared < 0) return shared;}
  const state = this.processes.get(parent);if (!state) return 0;
  for (const holder of state.holders) {
   if (holder.anonymous) continue;
   const file = holder.entry?.file ?? holder.description.file;
   for (const record of child.space.records) {
    if (record.file !== file || record.start !== holder.record.start) continue;
    const status = this.register(child, record, holder.description, false);if (status < 0) return status;
   }
  }
  return 0;
 }
 // a shared anonymous mapping across fork. The backing object's pages are the parent's bytes when it is made; its offsets are
 // addresses. The parent joins once (its first fork with the record); later forks, and forks of a child, reuse that holder's object.
 #shareAnonymous(parent, child) {
  for (const record of parent.space.records) {
   if (!anonymousShared(record, parent)) continue;
   const twin = child.space.records.find(r => r.start === record.start && r.end === record.end && anonymousShared(r, child));
   if (!twin) continue;
   const held = this.processes.get(parent)?.holders.find(h => h.anonymous && h.record.start === record.start && h.record.end === record.end);
   let description = held?.description;
   if (!description) {
    const file = {readAt:(position, bytes) => {bytes.set(new Uint8Array(parent.memory.buffer, position, bytes.length));return bytes.length;},
     writeAt:(position, bytes) => bytes.length};
    description = {file, retain:() => 0, release:() => 0};
    const status = this.#join(parent, {...record, offset:record.start}, description);if (status < 0) return status;
   }
   const status = this.#join(child, {...twin, offset:twin.start}, description);if (status < 0) return status;
  }
  return 0;
 }
 #join(process, record, description) {
  const status = this.register(process, record, description, false);if (status < 0) return status;
  const holders = this.processes.get(process).holders;holders[holders.length - 1].anonymous = true;return 0;
 }
}
// A user mapping made with MAP_SHARED|MAP_ANONYMOUS (no file, not the kernel's) in this process's image.
const anonymousShared = (record, process) => !record.file && !record.kernel && (record.flags & 1) !== 0 && record.owner === process.image;
