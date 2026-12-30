// Signal frames of 32-bit programs (Linux's sigframe_ia32 and rt_sigframe_ia32), and the way back from them.
//   rt:  return address, signal, *siginfo, *ucontext, siginfo (128), ucontext (20 + 88 + 8), code (8)
//   old: return address, signal, sigcontext (88), unused (624), second half of the mask, code (8)
// Above it lies the floating-point state: the FSAVE form (112 bytes) followed by the FXSAVE form (512 bytes, 64-byte aligned).
import {saveX87, loadX87, initX87} from '../services/signals/x87-image.mjs';
export const CALL32 = 3268;              // CPU block: the i386 number of the system call that is running
const ORDER = [7, 6, 5, 4, 3, 2, 1, 0], AX = 0, CX = 1, DX = 2, SP = 4, UNBLOCKABLE = 262400, CS32 = 0x23, DS = 0x2b, OLD_SIGRETURN = 119;
const selector = (cpu, at) => cpu.view.getUint16(cpu.base + at, true);

export function installFrame32(signals) {
  const frame = signals.frame, build = frame.build.bind(frame), restore = frame.restore.bind(frame);
  const small = cpu => frame.handlerSelector(cpu) === CS32;       // by the program, not by the code that happens to run
  frame.build = (cpu, action, info, options) => small(cpu) ? build32(frame, cpu, action, info, options) : build(cpu, action, info, options);
  frame.restore = cpu => small(cpu) ? restore32(frame, cpu) : restore(cpu);
}
function context(view, at, cpu, info, {result, restart, fault, preserveCpu, blocked}, fp) {
  const pair = [0, 0], reg = n => (cpu.reg(n, pair), pair[0]), called = !fault && !preserveCpu;
  [968, 970, 960, 966].forEach((from, n) => view.setUint32(at + 4 * n, selector(cpu, from), true));                 // gs fs es ds
  ORDER.forEach((n, k) => view.setUint32(at + 16 + 4 * k, reg(n), true));
  if (called) view.setUint32(at + 44, restart ? cpu.view.getUint32(cpu.base + CALL32, true) : result >>> 0, true);
  view.setUint32(at + 48, fault ? info.trap ?? 14 : 0, true); view.setUint32(at + 52, fault ? info.error ?? 4 : 0, true);
  cpu.rip(pair); view.setUint32(at + 56, called && restart ? pair[0] - 2 >>> 0 : pair[0], true); view.setUint32(at + 60, CS32, true);
  view.setUint32(at + 64, cpu.rflags() | (fault ? 65536 : 0), true); view.setUint32(at + 68, reg(SP), true); view.setUint32(at + 72, DS, true);
  view.setUint32(at + 76, fp, true); view.setUint32(at + 80, blocked[0], true); view.setUint32(at + 84, fault && info.signal === 11 ? info.addressLo ?? info.address ?? 0 : 0, true);
}
function build32(frame, cpu, {handler, restorer, flags, mask}, info, options) {
  const {alternate, blocked, deliveryMask = blocked, fault} = options, mem = cpu.mem, guest = cpu.guest ?? mem, oldSp = cpu.number(SP), rt = !!(flags & 4); let top = oldSp;
  if (flags & 0x08000000 && !(alternate.flags & 2) && !(oldSp >= alternate.sp && oldSp < alternate.sp + alternate.size)) top = alternate.sp + alternate.size;
  const fx = Math.floor((top - 512) / 64) * 64, fp = fx - 112, size = rt ? 16 + 128 + 116 + 8 : 8 + 88 + 624 + 4 + 8, at = Math.floor((fp - size + 4) / 16) * 16 - 4;
  if (at < 4096 || !mem.range(at, top - at)) return -14;
  const prepared = guest.prepareWrite(at, top - at); if (prepared < 0) return prepared;
  mem.bytes.fill(0, at, top); const view = mem.view, base = cpu.base, cfg = cpu.cfg, word = (to, value) => view.setUint32(to, value, true);
  // floating-point state
  saveX87(mem, base, cfg, fx); word(fx + 24, mem.u32(base + cfg.mxcsr)); word(fx + 28, 65535); mem.bytes.copyWithin(fx + 160, base + cfg.xmm, base + cfg.xmm + 128);
  word(fp, view.getUint16(fx, true) | 0xffff0000); word(fp + 4, view.getUint16(fx + 2, true) | 0xffff0000);
  { const used = mem.bytes[fx + 4]; let tags = 0; for (let n = 0; n < 8; n++) if (!(used >> n & 1)) tags |= 3 << 2 * n; word(fp + 8, tags | 0xffff0000); }
  for (let n = 0; n < 8; n++) mem.bytes.copyWithin(fp + 28 + 10 * n, fx + 32 + 16 * n, fx + 42 + 16 * n);
  view.setUint16(fp + 108, view.getUint16(fx + 2, true), true); view.setUint16(fp + 110, 0, true);
  // the frame
  const code = rt ? at + 16 + 128 + 116 : at + 8 + 88 + 624 + 4, back = flags & 0x04000000 ? restorer[0] : code;
  word(at, back); word(at + 4, info.signal); let siginfo = 0, uc = 0, sc;
  if (rt) {
    siginfo = at + 16; uc = siginfo + 128; sc = uc + 20; word(at + 8, siginfo); word(at + 12, uc);
    word(siginfo, info.signal); word(siginfo + 8, info.code ?? 0);
    if (fault || info.signal === 11) word(siginfo + 12, info.addressLo ?? info.address ?? 0); else { word(siginfo + 12, info.sender ?? 0); word(siginfo + 16, info.uid ?? 1000); }
    word(uc + 8, alternate.sp); word(uc + 12, alternate.flags); word(uc + 16, alternate.size); word(uc + 108, blocked[0]); word(uc + 112, blocked[1]);
    mem.bytes.set([0xb8, 173, 0, 0, 0, 0xcd, 0x80, 0], code);
  } else { sc = at + 8; word(at + 8 + 88 + 624, blocked[1]); mem.bytes.set([0x58, 0xb8, 119, 0, 0, 0, 0xcd, 0x80], code); }
  context(view, sc, cpu, info, options, fp);
  // the handler's registers
  initX87(mem, base, cfg); mem.putU32(base + cfg.mxcsr, 8064); mem.bytes.fill(0, base + cfg.xmm, base + cfg.xmm + 256);
  cpu.setReg(SP, at, 0); cpu.setReg(AX, info.signal, 0); cpu.setReg(DX, siginfo, 0); cpu.setReg(CX, uc, 0); cpu.setRip(handler[0], 0); cpu.setRflags(cpu.rflags() & ~1024);
  for (const to of [960, 966, 964]) view.setUint16(base + to, DS, true);
  const which = info.signal <= 32 ? 0 : 1; frame.mask[0] = (deliveryMask[0] | mask[0]) >>> 0; frame.mask[1] = (deliveryMask[1] | mask[1]) >>> 0;
  if (!(flags & 0x40000000)) frame.mask[which] |= 1 << ((info.signal - 1) & 31); frame.mask[0] &= ~UNBLOCKABLE;
  frame.uc = uc; frame.info = siginfo; frame.fp = fp; frame.frame = at; guest.written(at, top - at); return 0;
}
function restore32(frame, cpu) {
  frame.restored = false; const mem = cpu.mem, guest = cpu.guest ?? mem, base = cpu.base, cfg = cpu.cfg, sp = cpu.number(SP), old = mem.u32(base + CALL32) === OLD_SIGRETURN;
  const at = old ? sp - 8 : sp - 4, sc = old ? at + 8 : at + 16 + 128 + 20, end = old ? at + 724 : sc + 96;
  if (at < 4096 || !guest.range(at, end - at)) return -14;
  const word = from => mem.u32(from), fp = word(sc + 76);
  if (old) { frame.mask[0] = word(sc + 80); frame.mask[1] = word(at + 720); } else { frame.mask[0] = word(sc + 88); frame.mask[1] = word(sc + 92); }
  frame.mask[0] &= ~UNBLOCKABLE;
  ORDER.forEach((n, k) => cpu.setReg(n, word(sc + 16 + 4 * k), 0)); cpu.setRip(word(sc + 56), 0); cpu.setRflags(word(sc + 64));
  frame.restored = true; frame.uc = old ? 0 : at + 16 + 128;
  initX87(mem, base, cfg); mem.bytes.fill(0, base + cfg.xmm, base + cfg.xmm + 128); mem.putU32(base + cfg.mxcsr, 8064);
  if (fp) {
    const fx = fp + 112; if (!guest.range(fp, 624) || word(fx + 24) & 4294901760) return -14;
    loadX87(mem, base, cfg, fx); mem.bytes.copyWithin(base + cfg.xmm, fx + 160, fx + 288); mem.putU32(base + cfg.mxcsr, word(fx + 24));
  }
  return 0;
}
