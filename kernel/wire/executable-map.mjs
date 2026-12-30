// Publisher only: raw readers and SMC bitmaps belong to the translator/runtime.
export const EXEC_MAP_V2 = Object.freeze({HEADER_BYTES: 64, ENTRY_BYTES: 48, INITIAL_CAPACITY: 64});
const BASE = 4294967296, MAX_ID = BASE - 1, MAX_GENERATION = Number.MAX_SAFE_INTEGER;
const sameFields = Object.freeze(['start', 'end', 'prot', 'flags', 'backingId', 'scope', 'offset']);

export class BackingIdentifiers {
  constructor() { this.next = 1; this.nextGeneration = 1; this.files = new WeakMap(); }
  fresh() { return this.next <= MAX_ID ? this.next++ : -75; }
  file(file) {
    // NodeFile wrappers for the same inode-equivalent node share a logical backing.
    const key = file.node ?? file;
    const known = this.files.get(key);
    if (known !== undefined) return known;
    const id = this.fresh();
    if (id >= 0) this.files.set(key, id);
    return id;
  }
  generation() { return this.nextGeneration <= MAX_GENERATION ? this.nextGeneration++ : -75; }
}

function handle(capacityEntries) {
  const sab = new SharedArrayBuffer(64 + capacityEntries * 48);
  return Object.freeze({sab, capacityEntries});
}

function pair(words, at, value) {
  const high = Math.floor(value / BASE);
  Atomics.store(words, at, value - high * BASE);
  Atomics.store(words, at + 1, high);
}

export class ExecutableMapV2 {
  // table: false: nobody reads the rows; then only the numbers that say that something changed are kept up. (Writing all rows at every mapping call makes each call
  // the slower the more mappings there are.)
  constructor({spaceId, identities, capacityEntries = 64, replace = () => -95, table = true}) {
    this.table = table; this.spaceId = spaceId; this.identities = identities; this.replace = replace;
    this.handle = handle(capacityEntries); this.words = new Int32Array(this.handle.sab);
    this.previous = []; this.mapGeneration = 0; this.writing = false;
    Atomics.store(this.words, 2, spaceId);
  }
  begin(required) {
    const sequence = Atomics.load(this.words, 0) >>> 0;
    if (this.writing || sequence & 1) return -11;
    // IDs, exact Number counters and seq never wrap into a stale reader's identity.
    if (sequence >= MAX_ID - 1 || this.mapGeneration >= MAX_GENERATION ||
        this.identities.next + required > MAX_ID ||
        this.identities.nextGeneration + required > MAX_GENERATION) return -75;
    Atomics.add(this.words, 0, 1);
    if (this.table && required > this.handle.capacityEntries) {
      const old = this.handle;
      let capacity = old.capacityEntries;
      while (capacity < required) capacity *= 2;
      let next;
      try { next = handle(capacity); } catch { Atomics.add(this.words, 0, 1); return -12; }
      const words = new Int32Array(next.sab);
      new Uint8Array(next.sab).set(new Uint8Array(old.sab));
      let status;
      try { status = this.replace(old, next); }
      catch (error) { Atomics.add(this.words, 0, 1); throw error; }
      if (status !== 0) {
        Atomics.add(this.words, 0, 1);
        return Number.isInteger(status) && status < 0 ? status : -5;
      }
      // The old odd table is never reused: stale holders must refresh the descriptor.
      this.handle = next; this.words = words;
    }
    this.writing = true;
    return 0;
  }
  identity(record) {
    if (record.execIdentity) return record.execIdentity;
    const backingId = record.file ? this.identities.file(record.file) : this.identities.fresh();
    if (backingId < 0) throw new RangeError('executable-map identity exhausted after preflight');
    const shared = (record.flags & 1) !== 0;
    record.execIdentity = {backingId, scope: shared ? 1 : 0,
      flags: (shared ? 1 : 0) | (record.file ? 2 : 0), offset: record.offset};
    return record.execIdentity;
  }
  copyPrivateIdentities(records) {
    const replacements = new Map();
    const privateRows = records.filter(record => record.execIdentity &&
      record.execIdentity.scope === 0 && !(record.execIdentity.flags & 2));
    if (this.identities.next + privateRows.length > MAX_ID) return -75;
    for (const record of privateRows) {
      const identity = record.execIdentity;
      if (!replacements.has(identity.backingId)) replacements.set(identity.backingId, this.identities.fresh());
      record.execIdentity = {...identity, backingId: replacements.get(identity.backingId)};
    }
    return 0;
  }
  commit(records, changedStart, changedEnd, succeeded) {
    if (!this.table) { this.mapGeneration++; pair(this.words, 4, this.mapGeneration); Atomics.add(this.words, 0, 1); this.writing = false; return 0; }
    const old = new Map(this.previous.map(row => [row.start, row])), rows = [];
    let changed = false;
    for (const record of records) {
      if (record.owner < 0) continue;
      const id = this.identity(record);
      const row = {start: record.start, end: record.end, prot: record.prot, ...id};
      const prior = old.get(row.start), same = prior && sameFields.every(field => row[field] === prior[field]);
      const touched = succeeded && row.start < changedEnd && row.end > changedStart;
      if (same && !touched) row.generation = prior.generation;
      else { row.generation = this.identities.generation(); changed = true; }
      rows.push(row);
    }
    if (rows.length !== this.previous.length) changed = true;
    if (rows.length > this.handle.capacityEntries) throw new RangeError('executable-map capacity preflight');
    if (changed) this.mapGeneration++;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index], at = 16 + index * 12;
      pair(this.words, at, row.start); pair(this.words, at + 2, row.end);
      Atomics.store(this.words, at + 4, row.prot); Atomics.store(this.words, at + 5, row.flags);
      Atomics.store(this.words, at + 6, row.backingId); Atomics.store(this.words, at + 7, row.scope);
      pair(this.words, at + 8, row.offset); pair(this.words, at + 10, row.generation);
    }
    pair(this.words, 4, this.mapGeneration);
    Atomics.store(this.words, 1, rows.length);
    Atomics.add(this.words, 0, 1);
    this.previous = rows; this.writing = false;
    return 0;
  }
}
