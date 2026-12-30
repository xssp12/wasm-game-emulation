// The guest memory handle (`task.mem`) of a TRANSLATED space. Same interface as UserMem, but
// every address is a guest VA: admission is the VA layer's (the guest's VMAs), then each copy goes, piece by piece split at 1 MiB chunk
// edges, through an INNER UserMem over the box (box addresses; its admission is the box records' protection, as `task.kmem`; its hooks
// are the box's: zero-map marking and the code registry). Callers that index the raw views (`bytes`, `view`, `words`) must first turn a
// guest range into a box address with `at(address, length)`, which ends typed (PT_SPLIT) for a range that is not inside one backed chunk.
// An iovec's base is read as a full 64-bit pointer.
import {UserMem} from '../../core/user-mem.mjs';
import {VaTranslationError} from './va-layer.mjs';
const WORD = 4294967296, PAGE = 4096;

export class VaUserMem {
  constructor(inner, va) {
    if (!(inner instanceof UserMem)) throw new TypeError('VaUserMem: a box UserMem');
    this.inner = inner; this.va = va; this.scratch = [0, 0];
  }
  // the box views, the staging buffer and the hooks are the inner handle's
  get bytes() { return this.inner.bytes; } get view() { return this.inner.view; } get words() { return this.inner.words; }
  get buffer() { return this.inner.buffer; } get memory() { return this.inner.memory; } get generation() { return this.inner.generation; }
  get byteLimit() { return this.inner.byteLimit; } get staging() { return this.inner.staging; } set staging(value) { this.inner.staging = value; }
  get decoder() { return this.inner.decoder; } get perform() { return this.inner.perform; } get outside() { return this.inner.outside; }
  refresh(buffer) { return this.inner.refresh(buffer); }
  bindWriter(writer, validate) { return this.inner.bindWriter(writer, validate); }
  at(address, length = 1) { return this.va.at(address, length); }
  // a byte window over an admitted guest range for zero-copy I/O: the box bytes when the range lies in one chunk; otherwise a bounce
  // buffer, filled from the guest when the data flows out of it ('read'), and copied back by `commit(count)` (the first `count` bytes) when
  // it flows in ('write'). The caller's prepareWrite / written keep their places.
  window(address, length, direction = 'read') {
    const ranges = length ? this.va.boxRanges(address, length) : [];
    if (!ranges) throw new VaTranslationError('PT_UNBACKED', 'a byte window over guest memory without contents', {address, length});
    const inner = this.inner;
    if (ranges.length <= 1) { const at = ranges.length ? ranges[0][0] : 0; return {bytes: inner.bytes.subarray(at, at + length), commit() {}}; }
    const bytes = new Uint8Array(length);
    if (direction === 'read') { let done = 0; for (const [at, n] of ranges) { bytes.set(inner.bytes.subarray(at, at + n), done); done += n; } }
    return {bytes, commit(count) {
      let done = 0;
      for (const [at, n] of ranges) { if (done >= count) break; const k = Math.min(n, count - done); inner.bytes.set(bytes.subarray(done, done + k), at); done += k; }
    }};
  }

  checkRange(address, length, direction = 'read', generation = null) {
    this.inner.refresh();
    if (direction !== 'read' && direction !== 'write') return -22;
    if (generation !== null && generation !== this.inner.generation) return -14;
    if (!Number.isSafeInteger(address) || address < 0 || !Number.isSafeInteger(length) || length < 0) return -14;
    return length ? this.va.admit(address, length, direction) : 0;
  }
  range(address, length, direction = 'read') { return this.checkRange(address, length, direction) === 0; }
  admitted(address, length, direction = 'read') {
    if (!Number.isSafeInteger(address) || address < 0 || !Number.isSafeInteger(length) || length <= 0) return 0;
    let done = 0;
    while (done < length) { const at = address + done, step = Math.min(length - done, PAGE - at % PAGE); if (this.checkRange(at, step, direction) !== 0) break; done += step; }
    return done;
  }
  // each [box address, length, offset into the guest range] of an admitted range
  #pieces(address, length) { let done = 0; return this.va.boxRanges(address, length).map(([at, n]) => { const piece = [at, n, done]; done += n; return piece; }); }

  copyTo(address, destination, offset = 0, length = destination?.length ?? 0) {
    if (!(destination instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || offset > destination.length - length) return -22;
    if (!this.range(address, length, 'read')) return -14;
    for (const [at, n, done] of this.#pieces(address, length)) { const status = this.inner.copyTo(at, destination, offset + done, n); if (status < 0) return status; }
    return 0;
  }
  copyToOutside(address, destination, offset = 0, length = destination?.length ?? 0) { return this.copyTo(address, destination, offset, length); }
  copyFrom(address, source, offset = 0, length = source?.length ?? 0) {
    if (!(source instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || offset > source.length - length) return -22;
    if (!this.range(address, length, 'write')) return -14;
    for (const [at, n, done] of this.#pieces(address, length)) { const status = this.inner.copyFrom(at, source, offset + done, n); if (status < 0) return status; }
    return 0;
  }
  copyFromOutside(address, source, offset = 0, length = source?.length ?? 0) { return this.copyFrom(address, source, offset, length); }
  prepareWrite(address, length) {
    const status = this.checkRange(address, length, 'write'); if (status < 0) return status;
    for (const [at, n] of this.#pieces(address, length)) { const result = this.inner.prepareWrite(at, n); if (result < 0) return result; }
    return 0;
  }
  written(address, length) { if (length) for (const [at, n] of this.#pieces(address, length)) this.inner.written(at, n); }

  // scalars: one chunk through the inner handle, a chunk-crossing one through bytes
  #read(address, length) { const staging = new Uint8Array(length); return this.copyTo(address, staging, 0, length) < 0 ? null : new DataView(staging.buffer); }
  u32(address) { if (!this.range(address, 4)) return -14; const v = this.#read(address, 4); return v ? v.getUint32(0, true) : -14; }
  i32(address) { if (!this.range(address, 4)) return -14; const v = this.#read(address, 4); return v ? v.getInt32(0, true) : -14; }
  pair(address, out) {
    if (!this.range(address, 8)) return -14; if (!out || out.length < 2) return -22;
    const v = this.#read(address, 8); if (!v) return -14; out[0] = v.getUint32(0, true); out[1] = v.getUint32(4, true); return 0;
  }
  putU32(address, value) { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value, true); return this.copyFrom(address, bytes, 0, 4); }
  putPair(address, words) {
    if (!words || words.length < 2 || !Number.isInteger(words[0]) || !Number.isInteger(words[1]) || words[0] < 0 || words[1] < 0 || words[0] >= WORD || words[1] >= WORD) return -22;
    const bytes = new Uint8Array(8), view = new DataView(bytes.buffer); view.setUint32(0, words[0], true); view.setUint32(4, words[1], true);
    return this.copyFrom(address, bytes, 0, 8);
  }
  string(address, limit = 4096) {
    if (!this.range(address, 1)) return -14;
    if (!Number.isInteger(limit) || limit < 1 || limit > this.staging.length) return -22;
    const staging = this.staging, bytes = this.inner.bytes;
    for (let n = 0; n < limit; n++) {
      const at = address + n;
      if (n && at % PAGE === 0 && !this.range(at, 1)) return -14;
      const value = bytes[this.va.at(at, 1)];
      if (value === 0) return this.decoder.decode(staging, n, true);
      staging[n] = value;
    }
    return -36;
  }
  vectorShape(address, index, count, out) {
    if (!Number.isInteger(count) || count < 0 || count > 1024 || !Number.isInteger(index) || index < 0 || index >= count || !out || out.length < 2) return -22;
    if (!this.range(address, count * 16)) return -14;
    const v = this.#read(address + index * 16, 16); if (!v) return -14;
    const base = v.getUint32(4, true) * WORD + v.getUint32(0, true), length = v.getUint32(12, true) * WORD + v.getUint32(8, true);
    if (!Number.isSafeInteger(base) || !Number.isSafeInteger(length)) return -22;
    out[0] = base; out[1] = length; return 0;
  }
  vector(address, index, count, out) { const status = this.vectorShape(address, index, count, out); return status < 0 ? status : this.range(out[0], out[1]) ? 0 : -14; }
  vectors(address, count) {
    if (!Number.isInteger(count) || count < 0 || count > 1024) return -22;
    if (!count) return 0; if (!this.range(address, count * 16)) return -14;
    for (let index = 0; index < count; index++) { const status = this.vector(address, index, count, this.scratch); if (status < 0) return status; }
    return 0;
  }
}
