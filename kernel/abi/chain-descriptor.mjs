// descriptor schema version 2, the two regions the chain profile adds (web/layout.json):
//   threadBlock.regions.chainControl  the thread's control block, 32 bytes (eight Int32 cells), 64-byte aligned, `clone: false`
//   process.regions.accessTable       the guest access table, 2^20 page bytes plus the pad byte, 64-byte aligned, `clone: false`, also named in process.offsets
// Versions stay disjoint (explicit versioning, no in-place change): a version-1 descriptor names neither region; a version-2 descriptor names both. The geometry is checked, not
// trusted: each region lies inside its block and outside every other region, the CPU state and (control) the copy-on-clone ranges; the control block lies inside the clear-on-fork ranges
// (a fork child must not inherit the parent's posted bits). `chainRegionsV2` takes a CONSUMED descriptor (consumeDescriptor's output, which the kernel stores).
export const CHAIN_SCHEMA_VERSION = 2;
export const CHAIN_CONTROL_BYTES = 32;
export const CHAIN_CONTROL_CELLS = 8;
export const ACCESS_TABLE_BYTES = 1048577;
export const CHAIN_REGION_ALIGN = 64;

export class ChainDescriptorError extends Error {
  constructor(code, message) {
    super('chain descriptor ' + code + ': ' + message);
    this.name = 'ChainDescriptorError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
  }
}
const registered = new WeakSet();
const fail = (code, text) => {throw new ChainDescriptorError(code, text);};
const natural = value => Number.isSafeInteger(value) && value >= 0;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];

// One region entry: [start, end) after the exact checks of its fields.
function span(entry, name, bytes, code) {
  if (!plain(entry)) fail(code, name + ' is not a region');
  const {offset, size, align, clone} = entry;
  if (!natural(offset) || size !== bytes || align !== CHAIN_REGION_ALIGN || clone !== false || offset % CHAIN_REGION_ALIGN) fail(code, name + ' geometry');
  return [offset, offset + size];
}
// The other entries of a regions map, as spans (a malformed neighbour is a refusal too: its place is unknown).
function neighbours(map, skip, code) {
  const out = [];
  for (const [name, entry] of Object.entries(map)) {
    if (name === skip) continue;
    if (!plain(entry) || !natural(entry.offset) || !natural(entry.size)) fail(code, 'region ' + name + ' has no usable place');
    out.push([entry.offset, entry.offset + entry.size]);
  }
  return out;
}
// [lo, hi) lies inside the union of the (offset, length) ranges.
function covered(ranges, lo, hi) {
  let at = lo;
  for (const [start, end] of ranges.map(r => [r.offset, r.offset + r.length]).sort((a, b) => a[0] - b[0])) {
    if (start <= at && end > at) at = end;
  }
  return at >= hi;
}
function controlSpan(d) {
  const block = d.threadBlock, cpu = d.cpuState, code = 'CHAIN_DESCRIPTOR_CONTROL';
  if (!plain(block?.regions)) fail(code, 'threadBlock.regions');
  const control = span(block.regions.chainControl, 'chainControl', CHAIN_CONTROL_BYTES, code);
  if (control[1] > block.size) fail(code, 'chainControl lies outside the thread block');
  if (overlaps(control, [cpu.ctx, cpu.ctx + cpu.size])) fail(code, 'chainControl overlaps the CPU state');
  if (neighbours(block.regions, 'chainControl', code).some(other => overlaps(control, other))) fail(code, 'chainControl overlaps another thread-block region');
  if ((block.copyOnClone ?? []).some(r => overlaps(control, [r.offset, r.offset + r.length]))) fail(code, 'chainControl lies in a copy-on-clone range');
  if (!covered(block.clearOnFork ?? [], control[0], control[1])) fail(code, 'chainControl is not wholly in the clear-on-fork ranges');
  return control;
}
function tableSpan(d) {
  const process = d.process, space = process?.spaceBlock, code = 'CHAIN_DESCRIPTOR_TABLE';
  if (!plain(process?.regions)) fail(code, 'process.regions');
  const table = span(process.regions.accessTable, 'accessTable', ACCESS_TABLE_BYTES, code);
  if (!plain(space) || table[1] > space.size) fail(code, 'accessTable lies outside the space block');
  if (neighbours(process.regions, 'accessTable', code).some(other => overlaps(table, other))) fail(code, 'accessTable overlaps another space-block region');
  if (space.offsets?.accessTable !== table[0]) fail(code, 'process.offsets.accessTable differs from the region');
  return table;
}
function readRegions(d) {
  const control = controlSpan(d), table = tableSpan(d);
  const regions = Object.freeze({schemaVersion: CHAIN_SCHEMA_VERSION,
    control: Object.freeze({offset: control[0], bytes: control[1] - control[0], cells: CHAIN_CONTROL_CELLS, align: CHAIN_REGION_ALIGN}),
    accessTable: Object.freeze({offset: table[0], bytes: table[1] - table[0]}), threadBlockBytes: d.threadBlock.size});
  registered.add(regions);
  return regions;
}
// null for a version-1 descriptor and for anything that is not a descriptor; a typed refusal for a version-2 descriptor whose regions are wrong.
export function chainRegionsV2(descriptor) {
  if (!plain(descriptor) || descriptor.version !== CHAIN_SCHEMA_VERSION) return null;
  return readRegions(descriptor);
}
export const isChainRegionsV2 = value => registered.has(value);
// For validateDescriptor: 0 or -22. Version 1 may name neither region; version 2 must name both, well placed.
export function checkChainDescriptor(d) {
  if (d.version === 1) {
    const named = d.threadBlock?.regions?.chainControl !== undefined || d.process?.regions?.accessTable !== undefined || d.process?.spaceBlock?.offsets?.accessTable !== undefined;
    return named ? -22 : 0;
  }
  try {
    readRegions(d);
    return 0;
  } catch (error) {
    if (error instanceof ChainDescriptorError) return -22;
    throw error;
  }
}
