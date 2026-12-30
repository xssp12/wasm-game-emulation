// the spaces that share one WebAssembly memory, its one zero map, and its box chunk tables:
// vaOf (box chunk -> the VA chunk it backs, -1 free, -2 kernel) and ownerOf (box chunk -> the VA layer that holds it, -1 none).
export const GROUP_MAX = 8;
let nextGroup = 1;
export class MemoryGroup {
  constructor(memory, zero) {
    this.id = nextGroup++; this.memory = memory; this.zero = zero; this.spaces = new Set(); this.nextLayer = 1;
    this.vaOf = new Int32Array(4096).fill(-1); this.ownerOf = new Int32Array(4096).fill(-1);
  }
  // the records of every space of the group, sorted by start (the occupancy a placement must avoid)
  records() { const all = []; for (const space of this.spaces) all.push(...space.records); return all.sort((a, b) => a.start - b.start); }
}
// The span a translated space's kernel areas take from its block: the block (at most 0xE00000) and its tables at sb + 0xE00000.
export const BLOCK_SPAN = 0x1000000;
// r3: the block starts on a 1 MiB boundary, so no box chunk holds two spaces' kernel areas. r6: a fork child's block goes where its parent's
// is (`blockAt`), because the child copies the parent's box layout.
// r7: a low placement that is then mapped at the same VA (an ELF image, the initial stack): in a group of 2+ it also skips VA ranges the
// process already uses (a non-identity low image keeps its VA while its box is elsewhere). Box-only records (thread blocks) use findFree.
// r10: a translated space of a joinable group places its low VAs from its own VMAs only, above one fixed window for the block (the block's box
// address differs per process), so every process of the group gets one layout for one mapping history: the same libraries at the same VAs, so
// their units (keyed by VA and bytes) are shared through the store. The box behind a VA is then identity only where the chunk is free.
export const sharedLayout = space => !!(space.va && space.layoutShared);
export function findVa(space, length, align) {
  // occupied: the VMAs, and the process's own box-only guest-owned records (its thread blocks) where they sit low in the box
  const busy = [...space.va.vmas, ...space.records.filter(r => !r.va && r.owner !== 0)].sort((a, b) => a.start - b.start);   // the kernel's own block and tables (owner 0) are the fixed window
  let at = Math.ceil((268435456 + BLOCK_SPAN) / align) * align;
  for (const v of busy) { if (v.end <= at) continue; if (v.start >= at + length) break; at = Math.ceil(v.end / align) * align; }
  return at + length <= space.limit ? at : -12;
}
export function findLow(space, length, align) {
  if (sharedLayout(space)) return findVa(space, length, align);
  let start = 268435456;
  for (let tries = 0; tries < 4096; tries++) {
    const at = space.findFree(268435456, space.limit, start, length, align);
    if (at < 0 || !space.va || !space.group || space.group.spaces.size < 2) return at;
    const v = space.va.vmas.find(v => v.start < at + length && v.end > at);
    if (!v) return at;
    start = Math.ceil(v.end / align) * align;
  }
  return -12;
}
export function placeBlock(space, blockAt, align) {
  if (blockAt >= 0 && space.free(blockAt, blockAt + BLOCK_SPAN)) return blockAt;
  return space.findFree(268435456, space.limit, 268435456, BLOCK_SPAN, Math.max(align, 0x100000));
}
