import {OPEN} from '../abi/consts.mjs';

// File capabilities own transfer effects; the caller has already prepared output ranges.
export function vectorStreamTransfer(kernel, call, description, table, count, actual, requested, write) {
  const task = call.task, mem = task.mem, vectors = task.vectors;
  if (write && description.file.kind === 'socket' && description.file.type !== 1 && requested > 262144) return -90;
  const progress = write ? kernel.progress[task.index] : 0;
  const size = Math.min(actual - progress, mem.staging.length);
  let skip = progress, at = 0;
  if (write) for (let index = 0; index < count && at < size; index++) {
    vectors.vectorShape(table, index, count, mem.scratch);
    const base = mem.scratch[0], length = mem.scratch[1];
    if (skip >= length) {skip -= length; continue;}
    const used = Math.min(length - skip, size - at);
    mem.copyTo(base + skip, mem.staging, at, used); at += used; skip = 0;
  }
  const bytes = mem.staging.subarray(0, size);
  const got = write ? description.file.write(bytes) : description.file.read(bytes);
  if (got === -11 && !(description.flags & OPEN.NONBLOCK)) {
    return kernel.park(call, [[description.file.source, write ? 4 | 8 : 1 | 16, description]]);
  }
  if (got < 0) {kernel.progress[task.index] = 0; return progress || got;}
  if (!write) {
    let copied = 0;
    for (let index = 0; index < count && copied < got; index++) {
      vectors.vectorShape(table, index, count, mem.scratch);
      const used = Math.min(mem.scratch[1], got - copied);
      if (used) mem.copyFrom(mem.scratch[0], bytes, copied, used);
      copied += used;
    }
  }
  if (write && !(description.flags & OPEN.NONBLOCK) && description.file.kind === 'pipe' &&
      progress + got < requested) {
    kernel.progress[task.index] = progress + got;
    return kernel.park(call, [[description.file.source, 4 | 8, description]]);
  }
  kernel.progress[task.index] = 0; return progress + got;
}

export function vectorFileTransfer(task, description, table, count, actual, offset, positional, write) {
  const mem = task.mem; let total = 0;
  for (let index = 0; index < count && total < actual; index++) {
    task.vectors.vectorShape(table, index, count, mem.scratch);
    const base = mem.scratch[0], length = Math.min(mem.scratch[1], actual - total);
    if (!length) continue;
    const window = mem.window(base, length, write ? 'read' : 'write'), bytes = window.bytes;
    const position = description.flags & OPEN.APPEND ? description.file.size : offset;
    const got = write ? description.file.writeAt ? description.file.writeAt(position, bytes) :
      description.file.write(bytes) : description.file.readAt ? description.file.readAt(offset, bytes) :
        description.file.read(bytes);
    if (got < 0) return total || got;
    if (!write) { if (got > 0) window.commit(got); mem.written(base, got); }
    total += got; offset += got;
    if (got < length) break;
  }
  if (!positional && description.file.seekable) description.offset = offset;
  return total;
}
