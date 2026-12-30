// The information part of an OSS mixer device; it depends on nothing but the watch interface.
import {WatchSource} from '../../core/watch-index.mjs';

const SYSINFO = 0x84e05801;
const AUDIOINFO = 0xc49c5807;
const ENGINEINFO = 0xc49c580c;
const READ_PREFIX = 0x80044d;
const WRITE_PREFIX = 0xc0044d;
const SYS_BYTES = 1248;
const AUDIO_BYTES = 1180;
const FULL_VOLUME = 100 | (100 << 8);
const EFAULT = -14;
const EINVAL = -22;
const POLL_READY = 0x145;

// All unspecified bytes, including string terminators, retain zero.
function information(size, words, strings) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  for (const [offset, value] of words) view.setInt32(offset, value, true);
  for (const [offset, text] of strings) {
    for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index);
  }
  return bytes;
}

export class MixerDevices {
  #system;
  #audio;
  constructor(kernel) {
    this.#system = information(SYS_BYTES, [
      [64, 0x040200], [196, 1], [244, 1], [280, 1], [284, 1]
    ], [[0, 'Browser audio'], [32, '4.2']]);
    this.#audio = information(AUDIO_BYTES, [
      [72, -1], [76, 0x20000], [84, 0xd018], [172, 1],
      [180, 8000], [184, 192000], [188, 1], [192, kernel.ossCh === 2 ? 2 : 8]
    ], [[4, 'Browser audio'], [404, '/dev/dsp']]);
  }
  open(path) {
    if (path !== '/dev/mixer') return undefined;
    const provider = this;
    return {
      kind:'char', source:new WatchSource(), seekable:false, statusFlags:32768,
      ioctl(op, ptr, mem, call) { return provider.#ioctl(op, ptr, mem); },
      read(into) { return EINVAL; },
      write(from) { return EINVAL; },
      pollMask() { return POLL_READY; },
      stat() { return {mode:8630, size:0, nlink:1, ino:0, dev:2049, rdev:3584, mtime:[0,0]}; },
      release() {}
    };
  }
  #ioctl(op, ptr, mem) {
    let bytes;
    if (op === SYSINFO) bytes = this.#system;
    else if (op === AUDIOINFO || op === ENGINEINFO) bytes = this.#audio;
    else if ((op >>> 8) === READ_PREFIX) {
      if (!mem.range(ptr, 4)) return EFAULT;
      return mem.putU32(ptr, FULL_VOLUME);
    } else if ((op >>> 8) === WRITE_PREFIX) {
      if (ptr === 0 || !mem.range(ptr, 4)) return EFAULT;
      const value = mem.u32(ptr);
      return value < 0 ? value : 0;
    } else return EINVAL;
    if (!mem.range(ptr, bytes.length)) return EFAULT;
    return mem.copyFrom(ptr, bytes);
  }
}
