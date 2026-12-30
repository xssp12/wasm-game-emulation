// A handful of system calls around the engine, enough for static test programs. For measuring and testing the compiler alone; the real
// kernel is not involved. Runs in node and in a page's Worker.
import {Engine, STATUS, PAGE, Pages, CTX} from '../engine.mjs';
const MiB = 1 << 20, text = s => new TextEncoder().encode(s);
export class Mini {
  constructor(mods, {size = 1024 * MiB, options = {}, out = () => {}} = {}) {
    this.memory = new WebAssembly.Memory({initial: size / 65536, maximum: 65536, shared: true});
    this.u8 = new Uint8Array(this.memory.buffer); this.view = new DataView(this.memory.buffer);
    this.cpu = size - 4 * MiB; this.pages = size - 8 * MiB + 65536; this.stackTop = size - 16 * MiB; this.next = 0x20000000; this.out = out; this.exit = null; this.calls = {};
    this.mods = mods; this.options = options;
  }
  map(at, length, rights) {   // rights: PAGE.READ | PAGE.WRITE | PAGE.EXEC, 0 = unmapped
    (this.table ??= new Pages(this.memory, this.pages)).set(at >>> 12, Math.ceil((at + length) / 4096), () => rights);
  }
  reg(n) { return Number(this.view.getBigUint64(this.cpu + CTX.GPR + 8 * n, true)); }
  setReg(n, v) { this.view.setBigInt64(this.cpu + CTX.GPR + 8 * n, BigInt(v), true); }
  start(elf, argv, env = ['PATH=/bin']) {   // elf: the program's bytes
    const v = new DataView(elf.buffer, elf.byteOffset, elf.length), wide = elf[4] === 2;
    if (!wide) return this.start32(elf, v, argv, env);
    const entry = Number(v.getBigUint64(24, true)), phoff = Number(v.getBigUint64(32, true)), phsize = v.getUint16(54, true), count = v.getUint16(56, true); let end = 0, base = 0;
    if (v.getUint16(16, true) === 3) base = 0x400000;
    for (let n = 0; n < count; n++) {
      const p = phoff + n * phsize; if (v.getUint32(p, true) !== 1) continue;
      const flags = v.getUint32(p + 4, true), off = Number(v.getBigUint64(p + 8, true)), at = base + Number(v.getBigUint64(p + 16, true)), fsz = Number(v.getBigUint64(p + 32, true)), msz = Number(v.getBigUint64(p + 40, true));
      this.u8.set(elf.subarray(off, off + fsz), at); this.map(at & ~4095, msz + (at & 4095), (flags & 4 ? 1 : 0) | (flags & 2 ? 2 : 0) | (flags & 1 ? 4 : 0)); end = Math.max(end, at + msz);
    }
    this.brk0 = this.brk = Math.ceil(end / 4096) * 4096 + 4096;
    this.map(this.stackTop - 8 * MiB, 8 * MiB + 4096, 3);
    let sp = this.stackTop - 4096; const put = s => { const b = text(s + '\0'); sp -= b.length; this.u8.set(b, sp); return sp; };
    const args = argv.map(put), envs = env.map(put); sp &= ~15; sp -= 16; const random = sp; this.u8.set(text('0123456789abcdef'), sp);
    const aux = [[3, base + phoff + this.#phBase(v, phoff, phsize, count)], [4, phsize], [5, count], [6, 4096], [9, base + entry], [25, random], [16, 0], [23, 0], [0, 0]];
    const words = [args.length, ...args, 0, ...envs, 0, ...aux.flat()]; sp -= 8 * words.length; sp &= ~15; words.forEach((w, n) => this.view.setBigUint64(sp + 8 * n, BigInt(w), true));
    this.engine = new Engine({modules: this.mods, memory: this.memory, cpu: this.cpu, pages: this.pages, syscall: () => this.syscall(), ...this.options});
    this.setReg(4, sp); this.engine.rip = base + entry; this.view.setUint32(this.cpu + 972, 0x1F80, true); this.view.setUint16(this.cpu + 1200, 0x37F, true);
  }
  start32(elf, v, argv, env) {
    const entry = v.getUint32(24, true), phoff = v.getUint32(28, true), phsize = v.getUint16(42, true), count = v.getUint16(44, true); let end = 0;
    for (let n = 0; n < count; n++) {
      const p = phoff + n * phsize; if (v.getUint32(p, true) !== 1) continue;
      const [off, at, , fsz, msz, flags] = [4, 8, 12, 16, 20, 24].map(o => v.getUint32(p + o, true));
      this.u8.set(elf.subarray(off, off + fsz), at); this.map(at & ~4095, msz + (at & 4095), (flags & 4 ? 1 : 0) | (flags & 2 ? 2 : 0) | (flags & 1 ? 4 : 0)); end = Math.max(end, at + msz);
    }
    this.brk0 = this.brk = Math.ceil(end / 4096) * 4096 + 4096; this.map(this.stackTop - 8 * MiB, 8 * MiB + 4096, 3); this.bits = 32;
    let sp = this.stackTop - 4096; const put = s => { const b = text(s + '\0'); sp -= b.length; this.u8.set(b, sp); return sp; };
    const args = argv.map(put), envs = env.map(put), words = [args.length, ...args, 0, ...envs, 0, 6, 4096, 9, entry, 0, 0]; sp -= 4 * words.length; sp &= ~15; words.forEach((w, n) => this.view.setUint32(sp + 4 * n, w, true));
    this.engine = new Engine({modules: this.mods, memory: this.memory, cpu: this.cpu, pages: this.pages, bits: 32, syscall: () => this.syscall32(), ...this.options});
    this.setReg(4, sp); this.engine.rip = entry; this.view.setUint32(this.cpu + 972, 0x1F80, true); this.view.setUint16(this.cpu + 1200, 0x37F, true);
  }
  syscall32() {
    const r32 = n => this.view.getUint32(this.cpu + CTX.GPR + 8 * n, true), nr = r32(0), a = [3, 1, 2, 6, 7].map(r32), rip = this.engine.rip; let r = -38;
    if (nr === 4) { this.out(this.u8.slice(a[1], a[1] + a[2])); r = a[2]; } else if (nr === 45) { if (a[0] >= this.brk0) { if (a[0] > this.brk) this.map(this.brk0, a[0] - this.brk0, 3); this.brk = a[0]; } r = this.brk; }
    else if (nr === 125) { this.map(a[0], a[1], a[2] & 7); r = 0; } else if (nr === 252 || nr === 1) { this.exit = a[0] & 255; return false; } else this.unknownCall = nr;
    this.view.setUint32(this.cpu + CTX.GPR, r, true); this.engine.rip = rip + 2; return true;
  }
  #phBase(v, phoff, phsize, count) { for (let n = 0; n < count; n++) { const p = phoff + n * phsize; if (v.getUint32(p, true) === 1 && Number(v.getBigUint64(p + 8, true)) === 0) return Number(v.getBigUint64(p + 16, true)); } return 0; }
  syscall() {
    const nr = this.reg(0), a = [7, 6, 2, 10, 8, 9].map(n => this.reg(n)), rip = this.engine.rip; let r = -38;
    this.calls[nr] = (this.calls[nr] ?? 0) + 1;
    switch (nr) {
      case 1: this.out(this.u8.slice(a[1], a[1] + a[2])); r = a[2]; break;
      case 20: r = 0; for (let n = 0; n < a[2]; n++) { const p = Number(this.view.getBigUint64(a[1] + 16 * n, true)), l = Number(this.view.getBigUint64(a[1] + 16 * n + 8, true)); this.out(this.u8.slice(p, p + l)); r += l; } break;
      case 12: if (a[0] >= this.brk0) { if (a[0] > this.brk) this.map(this.brk0, a[0] - this.brk0, 3); this.brk = a[0]; } r = this.brk; break;
      case 9: { let at = this.next; this.next += Math.ceil(a[1] / 65536) * 65536 + 65536; if (a[3] & 16) at = a[0]; if (!(a[3] & 32)) { r = -19; break; } this.u8.fill(0, at, at + a[1]); this.map(at, a[1], a[2] & 7); r = at; break; }
      case 11: this.map(a[0], a[1], 0); r = 0; break;
      case 10: this.map(a[0], a[1], a[2] & 7); r = 0; break;
      case 158: if (a[0] === 0x1002) { this.view.setBigUint64(this.cpu + 1000, BigInt(a[1]), true); r = 0; } else r = -22; break;
      case 218: r = 100; break; case 39: case 186: r = 100; break;
      case 273: case 13: case 14: case 302: case 28: case 131: r = 0; break;
      case 318: for (let n = 0; n < a[1]; n++) this.u8[a[0] + n] = n * 7 + 1; r = a[1]; break;
      case 228: { const t = performance.now(); this.view.setBigUint64(a[1], BigInt(Math.floor(t / 1000)), true); this.view.setBigUint64(a[1] + 8, BigInt(Math.floor(t % 1000 * 1e6)), true); r = 0; break; }
      case 96: { const t = Date.now(); this.view.setBigUint64(a[0], BigInt(Math.floor(t / 1000)), true); this.view.setBigUint64(a[0] + 8, BigInt(t % 1000 * 1000), true); r = 0; break; }
      case 16: r = -25; break; case 5: case 262: r = -9; break; case 267: r = -2; break;
      case 60: case 231: this.exit = a[0] & 255; return false;
      default: this.unknownCall = nr;
    }
    this.setReg(1, rip + 2); this.setReg(11, this.engine.flags() | 0x202); this.setReg(0, r); this.engine.rip = rip + 2;
    return true;
  }
  run() {
    for (;;) {
      const s = this.engine.run();
      if (this.exit !== null) return this.exit;
      if (s === 0) continue;
      if (s === STATUS.DENIED && this.engine.step() !== null) {
        const stored = this.engine.stored;
        if (stored) { for (let p = Math.floor(stored[0] / 4096); p * 4096 < stored[1]; p++) this.table.dropCode(p); this.engine.clear(Math.floor(stored[0] / 4096) * 4096, Math.ceil(stored[1] / 4096) * 4096); }
        continue;
      }
      return this.failed = {status: this.engine.status, rip: this.engine.rip.toString(16), fault: this.engine.fault, bytes: [...this.u8.slice(this.engine.rip, this.engine.rip + 12)].map(x => x.toString(16).padStart(2, '0')).join('')};
    }
  }
}
