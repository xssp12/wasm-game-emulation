// The devices of a Linux text console, as far as a full-screen program needs them:
//   /dev/fb0            a frame buffer of 32-bit pixels (blue in the low byte), mapped with MAP_SHARED or written with write()
//   /dev/tty0           the console's own terminal: only the text / graphics mode switch
//   /dev/input/event0   a keyboard that reports `struct input_event` records (evdev)
// There is one of each. The host reads the picture with `frame()` and gives key events with `key()`.
// A mapped frame buffer lives in the guest's own memory: drawing costs no system call, and `frame()` copies the pixels from there. The newest
// mapping is the one that is shown.
import {WatchSource} from '../../core/watch-index.mjs';
import {MemoryContent} from '../vfs/content.mjs';

const EFAULT = -14, EINVAL = -22, ENOTTY = -25, EAGAIN = -11;
const FBIOGET_VSCREENINFO = 0x4600, FBIOPUT_VSCREENINFO = 0x4601, FBIOGET_FSCREENINFO = 0x4602, FBIOPAN_DISPLAY = 0x4606, FBIOBLANK = 0x4611;
const KDSETMODE = 0x4b3a, KDGETMODE = 0x4b3b;
const EV_SYN = 0, EV_KEY = 1, EV_REP = 0x14, KEY_COUNT = 0x300, EVENT_BYTES = 24, QUEUE_LIMIT = 1024;
const NODES = {fb0: ['/dev/fb0', 29 << 8], tty0: ['/dev/tty0', 4 << 8], event0: ['/dev/input/event0', 13 << 8 | 64]};

const charStat = rdev => () => ({mode: 0o20660, size: 0, nlink: 1, ino: 0, dev: 2049, rdev, mtime: [0, 0]});

export class ConsoleDevices {
  #info; #content; #view = null; #mode = 0; #queue = []; #down = new Set(); #keyboard = new WatchSource(); #opened = {fb0: 0, event0: 0};
  constructor(kernel, {width = 640, height = 400, onMapped = null} = {}) {
    this.onMapped = onMapped;                          // (memory, address): where a mapped picture lies, for a host that shows it itself
    this.#info = Object.freeze({width, height, stride: width * 4, bytes: width * 4 * height});
    this.#content = new MemoryContent(); this.#content.truncate(this.#info.bytes);
    kernel.tree.mkdirp('/dev/input', true);
    for (const [path, rdev] of Object.values(NODES)) {
      const node = kernel.tree.create(path, 'char', 0o660, kernel.tree.root, null, true);
      if (typeof node === 'number') throw new Error('console devices: ' + path + ' could not be made (' + node + ')');
      node.rdev = rdev;
      kernel.charServers.set(node, () => this.open(path));
    }
  }
  get info() { return this.#info; }
  get opened() { return {...this.#opened}; }

  open(path) {
    if (path === NODES.fb0[0]) return this.#frameBuffer();
    if (path === NODES.tty0[0]) return this.#terminal();
    if (path === NODES.event0[0]) return this.#events();
    return undefined;
  }

  // ---- the host's side ----
  // A copy of the picture as it is now, into `into` (width * height * 4 bytes: blue, green, red, unused) or into new bytes.
  frame(into = new Uint8Array(this.#info.bytes)) {
    const {bytes} = this.#info, v = this.#view;
    if (!v || v.process.zombie) { this.#content.readAt(0, into); return into; }
    const memory = new Uint8Array(v.space.memory.buffer);
    let at = 0;
    for (const [from, length] of v.space.va ? v.space.va.backedRanges(v.address, bytes) : [[v.address, bytes]]) { into.set(memory.subarray(from, from + length), at); at += length; }
    return into;
  }
  // A key of the host went down (1) or up (0); `code` is Linux's key code. Each change is one EV_KEY record and one EV_SYN record.
  key(code, value) {
    if (!Number.isInteger(code) || code < 1 || code >= KEY_COUNT || (value !== 0 && value !== 1)) return false;
    if ((value === 1) === this.#down.has(code)) return false;
    if (value) this.#down.add(code); else this.#down.delete(code);
    if (this.#queue.length + 2 > QUEUE_LIMIT) return false;
    const ms = Math.floor(performance.timeOrigin + performance.now());
    this.#queue.push([ms, EV_KEY, code, value], [ms, EV_SYN, 0, 0]);
    this.#keyboard.change(1);
    return true;
  }

  // ---- the guest's side ----
  #frameBuffer() {
    const device = this, {bytes} = this.#info; this.#opened.fb0++;
    return {kind: 'char', source: new WatchSource(), seekable: true, statusFlags: 32768, procPath: NODES.fb0[0], size: bytes, mmapSource: this.#content,
      mapped: (process, space, address, length) => { if (length >= bytes) { device.#view = {process, space, address}; device.onMapped?.(space.memory, address); } },
      readAt: (offset, into) => device.#content.readAt(offset, into),
      writeAt(offset, from) { if (offset >= bytes) return -28; device.#view = null; return device.#content.writeAt(offset, from.subarray(0, Math.min(from.length, bytes - offset))); },
      ioctl: (op, ptr, mem) => device.#frameBufferControl(op, ptr, mem), pollMask: () => 5, stat: charStat(NODES.fb0[1]), release() {}};
  }
  #frameBufferControl(op, ptr, mem) {
    const {width, height, stride, bytes} = this.#info;
    if (op === FBIOGET_VSCREENINFO || op === FBIOPUT_VSCREENINFO || op === FBIOPAN_DISPLAY) {   // there is one mode: a change request is answered with it
      const words = new Uint32Array(40);
      words.set([width, height, width, height, 0, 0, 32, 0, 16, 8, 0, 8, 8, 0, 0, 8, 0, 24, 8, 0]);   // resolution, depth, then offset / length / msb of red, green, blue, alpha
      words[22] = words[23] = 0xffffffff;                                                          // the picture's size in millimetres: unknown
      return mem.range(ptr, 160) ? mem.copyFrom(ptr, new Uint8Array(words.buffer)) : EFAULT;
    }
    if (op === FBIOGET_FSCREENINFO) {
      const out = new Uint8Array(80), view = new DataView(out.buffer);
      out.set(new TextEncoder().encode('canvas')); view.setUint32(24, bytes, true); view.setUint32(36, 2, true); view.setUint32(48, stride, true);   // id, smem_len, FB_VISUAL_TRUECOLOR, line_length
      return mem.range(ptr, 80) ? mem.copyFrom(ptr, out) : EFAULT;
    }
    return op === FBIOBLANK ? 0 : ENOTTY;
  }
  #terminal() {
    const device = this;
    return {kind: 'char', source: new WatchSource(), seekable: false, statusFlags: 32768, procPath: NODES.tty0[0], read: () => EAGAIN, write: from => from.length, pollMask: () => 4, stat: charStat(NODES.tty0[1]), release() {},
      ioctl(op, ptr, mem) {
        if (op === KDGETMODE) return mem.range(ptr, 4) ? mem.putU32(ptr, device.#mode) : EFAULT;
        if (op === KDSETMODE) { if (ptr > 1) return EINVAL; device.#mode = ptr; return 0; }
        return ENOTTY;
      }};
  }
  #events() {
    const device = this; this.#opened.event0++;
    return {kind: 'char', source: this.#keyboard, seekable: false, statusFlags: 32768, procPath: NODES.event0[0], write: () => EINVAL, pollMask: () => device.#queue.length ? 1 : 0, stat: charStat(NODES.event0[1]), release() {},
      read(into) {
        if (into.length < EVENT_BYTES) return EINVAL;
        if (!device.#queue.length) return EAGAIN;
        const n = Math.min(device.#queue.length, Math.floor(into.length / EVENT_BYTES)), out = new Uint8Array(n * EVENT_BYTES), view = new DataView(out.buffer);
        device.#queue.splice(0, n).forEach(([ms, type, code, value], k) => {
          const at = k * EVENT_BYTES, seconds = Math.floor(ms / 1000);
          view.setUint32(at, seconds, true); view.setUint32(at + 8, (ms % 1000) * 1000, true);
          view.setUint16(at + 16, type, true); view.setUint16(at + 18, code, true); view.setInt32(at + 20, value, true);
        });
        into.set(out); return out.length;
      },
      ioctl(op, ptr, mem) {
        const type = op >>> 8 & 0xff, number = op & 0xff, size = op >>> 16 & 0x3fff;
        if (type !== 0x45) return ENOTTY;
        const answer = bytes => { const n = Math.min(size, bytes.length); if (!mem.range(ptr, n)) return EFAULT; const status = mem.copyFrom(ptr, bytes.subarray(0, n)); return status < 0 ? status : n; };
        const bits = list => { const out = new Uint8Array(Math.ceil(KEY_COUNT / 8)); for (const n of list) out[n >> 3] |= 1 << (n & 7); return out; };
        if (op === 0x80044501) return answer(Uint8Array.of(1, 0, 1, 0)) < 0 ? EFAULT : 0;   // EVIOCGVERSION: 1.0.1
        if (number === 0x06) return answer(new TextEncoder().encode('Browser keyboard\0'));   // EVIOCGNAME
        if (number === 0x18) return answer(bits(device.#down));                               // EVIOCGKEY: the keys that are down
        if (number === 0x20) return answer(bits([EV_SYN, EV_KEY, EV_REP]).subarray(0, 4));    // EVIOCGBIT(0): the kinds of events
        if (number === 0x20 + EV_KEY) return answer(bits(Array.from({length: 127}, (_, k) => k + 1)));   // EVIOCGBIT(EV_KEY): the keys it has
        if (number === 0x90) return 0;                                                        // EVIOCGRAB: there is no one else
        return EINVAL;
      }};
  }
}
