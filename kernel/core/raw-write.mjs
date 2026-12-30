// the protocol of a kernel writer that stores bytes itself (raw stores into guest memory), not through copyFrom / putU32 / putPair.
// BEFORE the first store: the WRITE-direction admission of the whole range and the prepare hook (`prepareWrite`: a page that is not writable, or that is a kernel record, answers -14; the zero map is marked).
// AFTER the last store: `written` (the code registry is told, so a store into a registered executable page updates its copy and invalidates what depends on it).
// `store` runs only if the range is admitted; its return value (a number, default 0) is returned.
// `store(bytes, view)` writes the range [address, address+length) as one buffer: the guest bytes in a direct
// space (and within one chunk), a bounce buffer copied back after `store` across a chunk edge of a translated space. Inside the
// rawWrite protocol (or after the caller's own prepareWrite). Returns what `store` returns.
export function windowStore(mem, address, length, store) {
  const w = mem.window(address, length, 'write'), bytes = w.bytes;
  const result = store(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  w.commit(length); return result;
}
// a DataView over the guest bytes of an admitted range for reading (a copy across a chunk edge)
export function windowView(mem, address, length) { const bytes = mem.window(address, length, 'read').bytes; return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
export function rawWrite(mem, address, length, store) {
  const status = mem.prepareWrite(address, length);
  if (status < 0) return status;
  const result = store();
  mem.written(address, length);
  return typeof result === 'number' ? result : 0;
}
