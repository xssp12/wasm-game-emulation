// The handle that signal frames are built and restored through in a TRANSLATED space. The frame code
// (frame.mjs, frame-linux-v1.mjs, x87-image.mjs) reached the guest's frame by VA and the CPU block by box address through one handle,
// `cpu.mem`. Found by the all-translated test: on a stack whose box chunks are not its VAs, the frame was written at the VA as a box offset.
// An address alone cannot say which it is (a guest VA may equal the CPU block's box address; a program may reserve the low 2 GiB
// with MAP_FIXED), so the two are separate handles: while a frame is built or restored, `cpu.fmem` is this handle (every address a guest
// VA, mapped through the VA layer to one chunk or to box pieces that are contiguous), which the frame code's guest accesses name
// (`cpu.fmem ?? cpu.mem`); `cpu.mem` stays the kernel handle (the CPU state's own methods use it). A box space has no fmem and runs the
// calls it ran before. Values written into
// the frame are untouched (pointers stored there stay VAs). Ambiguity ends typed: box pieces that are not contiguous (PT_SPLIT), an
// access to a VA without contents (PT_UNBACKED); `range` over such a VA is false, as for an unmapped frame in a box space.
import {VaTranslationError} from './va-layer.mjs';
const WIDTH = {Int8: 1, Uint8: 1, Int16: 2, Uint16: 2, Int32: 4, Uint32: 4, Float32: 4, Float64: 8, BigInt64: 8, BigUint64: 8};

export function frameMemory(inner, va) {
  // the box address of a guest VA range, or null when a part has no contents
  const boxOf = (a, n) => {
    const ranges = va.boxRanges(a, n);
    if (!ranges) return null;
    for (let k = 1; k < ranges.length; k++) if (ranges[k][0] !== ranges[k - 1][0] + ranges[k - 1][1]) throw new VaTranslationError('PT_SPLIT', 'a signal frame across box chunks that are not adjacent', {address: a, length: n});
    return ranges[0][0];
  };
  const map = (a, n = 1) => {
    if (!Number.isSafeInteger(a) || a < 0) throw new VaTranslationError('PT_UNBACKED', 'a signal frame access at no guest address', {address: a, length: n});
    const at = boxOf(a, Math.max(1, n));
    if (at === null) throw new VaTranslationError('PT_UNBACKED', 'a signal frame access at a VA without contents', {address: a, length: n});
    return at;
  };
  const raw = array => { if (array === bytes) throw new VaTranslationError('PT_FRAME_ALIAS', 'a frame-to-frame copy through the frame handle'); return array; };
  const index = key => typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key);
  const bytes = new Proxy(inner.bytes, {
    get(target, key) {
      const b = inner.bytes;
      if (index(key)) return b[map(Number(key))];
      if (key === 'fill') return (value, start, end) => { if (end > start) { const at = map(start, end - start); b.fill(value, at, at + (end - start)); } return bytes; };
      if (key === 'set') return (array, offset = 0) => { if (array.length) b.set(array, map(offset, array.length)); };
      if (key === 'subarray' || key === 'slice') return (start, end) => { const at = map(start, end - start); return b[key](at, at + (end - start)); };
      throw new VaTranslationError('PT_FRAME_ALIAS', 'a frame handle byte view member without VA meaning: ' + String(key));
    },
    set(target, key, value) {
      if (!index(key)) throw new VaTranslationError('PT_FRAME_ALIAS', 'a frame handle byte view member without VA meaning: ' + String(key));
      inner.bytes[map(Number(key))] = value; return true;
    }
  });
  const view = new Proxy(inner.view, {
    get(target, key) {
      const kind = typeof key === 'string' && /^(get|set)(.+)$/.exec(key);
      if (!kind || !WIDTH[kind[2]]) throw new VaTranslationError('PT_FRAME_ALIAS', 'a frame handle data view member without VA meaning: ' + String(key));
      return (at, ...rest) => inner.view[key](map(at, WIDTH[kind[2]]), ...rest);
    }
  });
  return Object.freeze({
    bytes, view, frameMemory: true,
    range: (a, n, direction) => {
      if (!Number.isSafeInteger(a) || a < 0 || !Number.isSafeInteger(n) || n < 0) return false;
      const at = boxOf(a, Math.max(1, n));
      return at !== null && inner.range(at, n, direction);
    },
    u32: a => inner.u32(map(a, 4)), i32: a => inner.i32(map(a, 4)),
    putU32: (a, value) => inner.putU32(map(a, 4), value),
    pair: (a, out) => inner.pair(map(a, 8), out), putPair: (a, words) => inner.putPair(map(a, 8), words),
    // copies between the frame (VA `a`) and a kernel byte array (the kernel handle's bytes at a box offset)
    copyTo: (a, destination, offset = 0, length = destination?.length ?? 0) => inner.copyTo(map(a, length), raw(destination), offset, length),
    copyFrom: (a, source, offset = 0, length = source?.length ?? 0) => inner.copyFrom(map(a, length), raw(source), offset, length),
  });
}
// Runs `action` with cpu.fmem the frame handle when the CPU's guest handle is a translated space's (VaUserMem, `.va`); otherwise (a box
// space) runs it as before.
export function withFrameMemory(cpu, action) {
  const va = cpu.guest?.va;
  if (!va || cpu.fmem) return action();
  cpu.fmem = frameMemory(cpu.mem, va);
  try { return action(); } finally { cpu.fmem = undefined; }
}
// The kernel-to-frame and frame-to-kernel copies of the frame code (XMM, the AVX upper halves): in a box space the calls it made before.
export function kernelToFrame(cpu, kernelAt, frameAt, length) {
  return cpu.fmem ? cpu.fmem.copyFrom(frameAt, cpu.mem.bytes, kernelAt, length) : cpu.mem.copyTo(kernelAt, cpu.mem.bytes, frameAt, length);
}
export function frameToKernel(cpu, frameAt, kernelAt, length) {
  return (cpu.fmem ?? cpu.mem).copyTo(frameAt, cpu.mem.bytes, kernelAt, length);
}
