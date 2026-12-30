// Bounds-only vector gathering; the file capability owns the commit boundary.
export function accessibleVectorBytes(mem, table, count, requested, vectors = mem) {
  let remaining = requested, accessible = 0;
  for (let index = 0; index < count && remaining; index++) {
    const status = vectors.vectorShape(table, index, count, mem.scratch);
    if (status < 0) return status;
    const base = mem.scratch[0], used = Math.min(remaining, mem.scratch[1]);
    // An empty element never inspects its base address.
    if (!used) continue;
    if (!mem.range(base, used)) {
      return accessible + mem.admitted(base, used);       // the admitted prefix of the element, not the memory end
    }
    accessible += used; remaining -= used;
  }
  return accessible;
}

export function copyVectorRange(mem, table, count, skip, length, into, vectors = mem) {
  let copied = 0;
  for (let index = 0; index < count && copied < length; index++) {
    const status = vectors.vectorShape(table, index, count, mem.scratch);
    if (status < 0) return status;
    const base = mem.scratch[0], available = mem.scratch[1];
    if (skip >= available) {skip -= available; continue;}
    const used = Math.min(available - skip, length - copied);
    const result = mem.copyTo(base + skip, into, copied, used);
    if (result < 0) return result;
    copied += used; skip = 0;
  }
  // Only private scratch is touched before the caller decides to commit the unit.
  return copied === length ? 0 : -14;
}
