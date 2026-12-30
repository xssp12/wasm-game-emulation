// Declared mm sibling interface: mapping records and mapping methods of AddressSpace.
const methods = Object.freeze(['map', 'protect', 'unmap', 'remap', 'cut', 'retire', 'release',
  'reclaim', 'accounting', 'cohere']);
const originals = new WeakMap();
const updaters = new WeakMap();

function cutCount(records, owner, start, end) {
  let count = 0;
  for (const row of records) {
    if (row.owner < 0) continue;
    if (row.owner !== owner || row.end <= start || row.start >= end) { count++; continue; }
    if (row.start < start) count++;
    if (row.end > end) count++;
  }
  return count;
}

function requiredEntries(space, name, args) {
  const count = space.records.reduce((sum, row) => sum + (row.owner >= 0 ? 1 : 0), 0);
  const [owner, address, length] = args;
  if (name === 'map') {
    const prot = args[3], flags = args[4], offset = args[7] ?? 0;
    if (!Number.isSafeInteger(length) || length <= 0 || !Number.isSafeInteger(offset) || offset < 0 ||
        offset % 4096 || !Number.isInteger(prot) || prot < 0 || prot & ~7) return count;
    const size = Math.ceil(length / 4096) * 4096;
    let start = address;
    if (flags & (16 | 1048576)) {
      if (address % 4096 || address < 65536 || address + size > space.limit ||
          space.foreign(owner, address, address + size)) return count;
      if (!(flags & 16) && !space.free(address, address + size)) return count;
    } else {
      const hint = Math.floor(address / 4096) * 4096;
      start = !address || address >= 4294967296 || hint < 65536 || hint + size > space.limit ||
        !space.free(hint, hint + size) ? space.place(size, flags) : hint;
      if (start < 0) return count;
    }
    return cutCount(space.records, owner, start, start + size) + 1;
  }
  if (name === 'protect') {
    if (!length) return count;
    const prot = args[3];
    if (address >= 4294967296 || address < 0 || address % 4096 || !Number.isSafeInteger(length) ||
        length < 0 || !Number.isInteger(prot) || prot & ~7) return count;
    let extra = 0;
    const end = address + Math.ceil(length / 4096) * 4096;
    if (end > space.limit || space.foreign(owner, address, end)) return count;
    let at = address;
    while (at < end) {
      const row = space.covering(at);
      if (!row || row.owner !== owner && row.owner !== 0) return count;
      at = Math.min(end, row.end);
    }
    for (const row of space.records) {
      if (row.owner < 0 || row.end <= address || row.start >= end) continue;
      if (row.start < address) extra++;
      if (row.end > end) extra++;
    }
    return count + extra;
  }
  if (name === 'cut' || name === 'retire') return cutCount(space.records, owner, address, length);
  if (name === 'unmap') {
    if (address >= 4294967296 || address < 0 || address % 4096 ||
        !Number.isSafeInteger(length) || length <= 0) return count;
    return cutCount(space.records, owner, address, address + Math.ceil(length / 4096) * 4096);
  }
  if (name === 'release') return space.records.filter(row => row.owner >= 0 && row.owner !== owner).length;
  // A remap may temporarily retain its source if a later retirement is refused.
  if (name === 'remap') return length === args[3] && !(args[4] & 2) ? count : count + 3;
  return count;
}

function interval(name, args, limit) {
  const start = args[1], size = args[2];
  if (['map', 'protect', 'unmap', 'remap', 'retire', 'cut', 'cohere'].includes(name)) {
    const end = ['retire', 'cut', 'cohere'].includes(name) ? size : start + Math.ceil(size / 4096) * 4096;
    return [start, end];
  }
  return [0, limit];
}

// the two-phase access-table updater (permission-updater.mjs) wraps each outermost mapping call. Default off: with none installed the
// wrapper below runs exactly as before. Phase 1 (and its hooks) precedes the data action; phase 2 precedes the exec-map commit, also on a throw.
export function installPermissionUpdater(space, updater) {
  if (!originals.has(space)) throw new TypeError('executable-map wrapper required');
  if (updaters.has(space)) throw new TypeError('permission updater already installed');
  if (!updater || typeof updater.begin !== 'function' || typeof updater.finish !== 'function' || typeof updater.handles !== 'function') {
    throw new TypeError('permission updater required');
  }
  updaters.set(space, updater);
}

export function attachExecutableMap(space, publisher) {
  let depth = 0;
  let storeRows = Object.freeze([]), after = null;      // the view for store checks is made when somebody asks, from the records as they were after the last completed call
  const view = () => storeRows ??= Object.freeze(after.filter(row => row.owner >= 0).map(row => Object.freeze({start: row.start, end: row.end, owner: row.owner, prot: row.prot, kernel: !!row.kernel})));
  if (originals.has(space)) throw new TypeError('original executable-map already attached');
  originals.set(space, Object.freeze({publisher, registry: space.registry, memory: space.memory,
    guestVmas: space.guestVmas, ranges: view}));
  space.execMap = publisher;
  for (const name of methods) {
    const original = space[name];
    space[name] = function(...args) {
      // refuse edits before even allocating/publishing an executable-map transaction.
      if (space.copyBorrows) {
        return name === 'retire' || name === 'release' ? original.apply(space, args) : -16;
      }
      if (depth) return original.apply(space, args);
      const prepared = publisher.begin(requiredEntries(space, name, args));
      if (prepared < 0) return prepared;
      for (const record of space.records) if (record.owner >= 0) publisher.identity(record);
      const bounds = interval(name, args, space.limit);
      const source = name === 'remap' ? space.covering(args[1]) : null;
      const identity = source?.execIdentity;
      let result, succeeded = false, plan = null;
      const updater = updaters.get(space);
      depth++;
      try {
        if (updater?.handles(name)) plan = updater.begin(space, name, args);
        result = original.apply(space, args);
        succeeded = typeof result !== 'number' || result >= 0;
        if (name === 'remap' && succeeded && identity) {
          const end = result + Math.ceil(args[3] / 4096) * 4096;
          for (const record of space.records) {
            if (record.owner !== args[0] || record.start < result || record.end > end) continue;
            record.execIdentity = {...identity, offset: identity.offset + record.start - result};
          }
          bounds[0] = Math.min(bounds[0], result); bounds[1] = Math.max(bounds[1], end);
        }
        return result;
      } finally {
        depth--;
        try {
          if (plan) updater.finish(plan);
        } finally {
          const invalidate = succeeded && ['map', 'protect', 'remap'].includes(name);
          publisher.commit(space.records, bounds[0], bounds[1], invalidate);
          // only the original completed publication replaces the immutable store-check view.
          after = space.records.slice(); storeRows = null;
        }
      }
    };
  }
  return publisher;
}

export function originalStorePublication(space) {
 const origin = originals.get(space);
 if (!origin) throw new TypeError('original store publication absent');
 for (const [name, value] of [['execMap', origin.publisher], ['registry', origin.registry],
  ['memory', origin.memory], ['guestVmas', origin.guestVmas]]) {
  const field = Object.getOwnPropertyDescriptor(space, name);
  if (!field || !Object.hasOwn(field, 'value') || field.value !== value) {
   throw new TypeError('original store publication changed');
  }
 }
 return origin;
}
