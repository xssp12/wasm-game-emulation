// Linux's x86-64 rt_sigframe for the chain's registered CPU model. The chain assembly installs it (entry/chain-assembly.mjs); every other kernel keeps frame.mjs.
// WHAT LINUX DOES (seen on Linux 7, no tracer): the frame sits below the interrupted rsp minus the 128-byte red zone; the FP state first
// (round_down(sp - size, 64)), then the 440-byte frame (round_down(buf - 440, 16) - 8): pretcode at frame, ucontext at +8, siginfo at +312, FP state at +456. The kernel writes only the fields it owns: a plain handler (no SA_SIGINFO)
// leaves the siginfo bytes alone, the sigcontext reserved words, the 4 bytes after ss_flags, the alignment gap and the FXSAVE area's reserved bytes 416..463 keep what the stack held, and nothing at or above sp - 128 changes.
// uc_flags carries UC_SIGCONTEXT_SS | UC_STRICT_RESTORE_SS (+ UC_FP_XSTATE on a CPU with XSAVE); SS (0x2b) is saved next to CS; uc_stack.ss_flags is the task's STORED flags (0 for a process that never called sigaltstack, what the last
// sigaltstack call passed otherwise), not the "on the stack" state; oldmask equals uc_sigmask; err, trapno and cr2 of an asynchronous signal are 0.
// THE REGISTERED CPU MODEL: the chain registers no CPUID table and no XCR0 (descriptor `pending`: production CPUID profile), CPUID / XGETBV / XSAVE / XRSTOR / FXSAVE / FXRSTOR are no accepted instruction class,
// and the pinned busybox holds none of them (objdump linear sweep: 0 hits). So the model's answer is XSAVE = 0, OSXSAVE = 0: the FP state is the 512-byte FXSAVE image, UC_FP_XSTATE is not set. A model that advertises XSAVE needs the
// XSAVE format (header, extended components, magic2); this class REFUSES it at construction instead of writing a wrong frame.
// NOT CHANGED (pre-existing, listed in KNOWN-GAPS): fault deliveries (`fault: true`) are built by frame.mjs unchanged, because the generic-data read-block fault path plans and verifies that layout; the siginfo carries signal, code and sender /
// address only. The FXSAVE image's x87 part is the live x87 state (x87-image.mjs), faults included; FOP, FIP and FDP are zero (the engine keeps none).
import {SignalFrame} from './frame.mjs';
import {selectorOf, SELECTOR_AT, CS32} from '../../thread/segment-instructions.mjs';   // s29
import {kernelToFrame, frameToKernel} from '../mm/frame-memory.mjs';   // guest accesses through fmem (frame-memory.mjs)
import {saveX87 as writeX87Image, loadX87 as readX87Image, initX87, x87LayoutAt, roundingCell} from './x87-image.mjs';

export const FXSAVE_ONLY_MODEL = Object.freeze({xsave: false, osxsave: false, fxsr: true, fxsaveBytes: 512});
// The CPU advertises XSAVE, OSXSAVE and AVX with XCR0 = 7; the standard-format area is 832 bytes (AVX at 576)
export const CHAIN_CPU_MODEL = Object.freeze({xsave: true, osxsave: true, fxsr: true, fxsaveBytes: 512, xcr0: 7, xstateBytes: 832});
export const FP_XSTATE_MAGIC1 = 0x46505853, FP_XSTATE_MAGIC2 = 0x46505845, XSAVE_HEADER_AT = 512, AVX_AT = 576, XSTATE_MIN = 576;
// The AVX upper halves in the CPU state (16 x 16 bytes): the descriptor's cpuState.avxHigh; a descriptor without it has no XSAVE frame.
export function avxHighAt(cfg) {
  if (!Number.isSafeInteger(cfg.avxHigh) || cfg.avxHigh < 0 || cfg.avxHigh + 256 > cfg.size) throw new TypeError('UNBOUND_AVX_HIGH_LAYOUT: the CPU state declares no AVX-high area');
  return cfg.avxHigh;
}
// The translator's rounding-mode cell (thread block: MXCSR bits 13..15, what conversions read), or -1 when the
// descriptor has none. The kernel sets it whenever it changes MXCSR, as LDMXCSR does.
export function roundingCellAt(cpu) {
  const cell = cpu.descriptor?.cells?.roundingMode;
  return cell && cell.size === 4 && Number.isSafeInteger(cell.offset) ? cpu.tb + cell.offset : -1;
}
const same = (model, known) => Object.keys(known).length === Object.keys(model).length && Object.keys(known).every(key => model[key] === known[key]);
export const UC_FP_XSTATE = 1, UC_SIGCONTEXT_SS = 2, UC_STRICT_RESTORE_SS = 4;
export const FRAME_BYTES = 440, UC_AT = 8, INFO_AT = 312, FXSAVE_BYTES = 512, RED_ZONE = 128, FP_RESERVED_AT = 416, FP_SW_AT = 464;
export const USER_CS = 0x33, USER_SS = 0x2b, SA_SIGINFO = 0x4, SA_ONSTACK = 0x08000000, CLONE_VM = 256, CLONE_VFORK = 16384, SS_DISABLE = 2;
const REGISTERS = Object.freeze([8, 9, 10, 11, 12, 13, 14, 15, 7, 6, 5, 3, 2, 0, 1, 4]);

export class LinuxSignalFrame extends SignalFrame {
  constructor(model = CHAIN_CPU_MODEL) {
    super();
    if (model === null || typeof model !== 'object' || !(same(model, FXSAVE_ONLY_MODEL) || same(model, CHAIN_CPU_MODEL))) {
      throw new TypeError('UNBOUND_CPU_MODEL_FRAME: only the FXSAVE-only model and the XSAVE model of XCR0 7 (832-byte area) have a frame format');
    }
    this.model = model;
    this.fpBytes = model.xsave ? model.xstateBytes + 4 : FXSAVE_BYTES;                          // the XSAVE area and FP_XSTATE_MAGIC2
  }
  // The same contract as SignalFrame.build; a fault delivery keeps the frame.mjs layout.
  // uc_mcontext.cs is the thread's code segment; the handler runs in `handlerSelector(cpu)` (0x33; installLinuxSignalFrame gives
  // a 32-bit image's threads 0x23). For a 64-bit thread both are 0x33, so its frame is the bytes it was.
  handlerSelector() { return USER_CS; }
  build(cpu, action, info, options = {}) {
    const cs = selectorOf(cpu, 'cs') || USER_CS, status = this.#buildFrame(cpu, action, info, options);
    if (status === 0) { (cpu.fmem ?? cpu.mem).view.setUint16(this.uc + 40 + 18 * 8, cs, true); cpu.view.setUint16(cpu.base + SELECTOR_AT.cs, this.handlerSelector(cpu), true); }
    return status;
  }
  #buildFrame(cpu, action, info, options = {}) {
    if (options.fault) return super.build(cpu, action, info, options);
    const {handler, restorer, flags, mask} = action;
    const {alternate = {sp: 0, size: 0, flags: SS_DISABLE}, blocked = [0, 0], deliveryMask = blocked, result = 0, number = 0, restart = false, preserveCpu = false} = options;
    const kmem = cpu.mem, mem = cpu.fmem ?? kmem, oldSp = cpu.number(4);
    const onStack = value => value > alternate.sp && value - alternate.sp <= alternate.size;      // Linux on_sig_stack: no stack (size 0) is never "on" it
    const nested = onStack(oldSp);
    let sp = oldSp - RED_ZONE, entering = false;
    if ((flags & SA_ONSTACK) && alternate.size !== 0 && !onStack(sp)) { sp = alternate.sp + alternate.size; entering = true; }   // sas_ss_flags(sp) == 0
    if ((nested || entering) && !onStack(sp - FRAME_BYTES)) return -14;
    const fp = Math.floor((sp - this.fpBytes) / 64) * 64, frame = Math.floor((fp - FRAME_BYTES) / 16) * 16 - 8, uc = frame + UC_AT, si = frame + INFO_AT;
    if ((nested || entering) && !onStack(frame)) return -14;
    if (!Number.isSafeInteger(frame) || frame < 0 || !mem.range(frame, fp + this.fpBytes - frame)) return -14;
    // the frame address is guest-chosen (rsp): the WRITE-direction admission by the guest-pointer handle (a read-only or r-x page and a kernel record answer -14) and the registry's prepare hook come BEFORE the first store; `written` follows the last.
    const guest = cpu.guest ?? mem, span = fp + this.fpBytes - frame, prepared = guest.prepareWrite(frame, span);
    if (prepared < 0) return prepared;
    // the siginfo first (a failure later cannot leave a half-built frame the caller trusts: the caller kills the process on a negative status)
    if (flags & SA_SIGINFO) {
      mem.bytes.fill(0, si, si + 128);
      mem.putU32(si, info.signal); mem.putU32(si + 8, info.code ?? 0);
      mem.putU32(si + 16, info.sender ?? 0); mem.putU32(si + 20, info.uid ?? 1000);
    }
    // FXSAVE image: header, x87 state (s27: the live one, saveX87), XMM; bytes 416..463 are not touched; the software-reserved bytes 464..511 are written zero (the XSAVE descriptor of an XSAVE-less model; not checked on such a processor)
    mem.bytes.fill(0, fp, fp + FP_RESERVED_AT);
    mem.putU32(fp + 24, kmem.u32(cpu.base + cpu.cfg.mxcsr)); mem.putU32(fp + 28, 65535);
    kernelToFrame(cpu, cpu.base + cpu.cfg.xmm, fp + 160, 256);
    if (this.model.xsave) this.saveExtended(cpu, fp, uc); else { this.saveX87(cpu, fp); mem.bytes.fill(0, fp + FP_SW_AT, fp + FXSAVE_BYTES); }
    // ucontext
    this.write64(mem, uc, UC_SIGCONTEXT_SS | UC_STRICT_RESTORE_SS | (this.model.xsave ? UC_FP_XSTATE : 0));
    this.write64(mem, uc + 8, 0);
    this.write64(mem, uc + 16, alternate.sp, Math.floor(alternate.sp / 4294967296));
    mem.putU32(uc + 24, alternate.sasFlags ?? 0);
    this.write64(mem, uc + 32, alternate.size, Math.floor(alternate.size / 4294967296));
    for (let n = 0; n < 16; n++) { cpu.reg(REGISTERS[n], this.pair); this.write64(mem, uc + 40 + n * 8, this.pair[0], this.pair[1]); }
    cpu.rip(this.pair);
    if (!preserveCpu) { cpu.reg(1, this.pair); if (restart) { if (this.pair[0] < 2) this.pair[1] = (this.pair[1] - 1) >>> 0; this.pair[0] = (this.pair[0] - 2) >>> 0; } }
    this.write64(mem, uc + 40 + 16 * 8, this.pair[0], this.pair[1]);
    this.write64(mem, uc + 40 + 17 * 8, cpu.rflags());
    this.write64(mem, uc + 40 + 18 * 8, USER_CS, USER_SS << 16);                                   // cs, gs = 0, fs = 0, ss
    if (!preserveCpu) { const value = restart ? number : result, high = Math.floor(value / 4294967296), low = (value - high * 4294967296) >>> 0; this.write64(mem, uc + 40 + 13 * 8, low, high >>> 0); }
    this.write64(mem, uc + 40 + 19 * 8, 0);                                                         // err
    this.write64(mem, uc + 40 + 20 * 8, 0);                                                         // trapno
    this.write64(mem, uc + 40 + 21 * 8, blocked[0], blocked[1]);                                    // oldmask
    this.write64(mem, uc + 40 + 22 * 8, 0);                                                         // cr2
    this.write64(mem, uc + 40 + 23 * 8, fp >>> 0, Math.floor(fp / 4294967296));                                                        // fpstate
    this.write64(mem, uc + 296, blocked[0], blocked[1]);                                            // uc_sigmask
    // the handler's state
    kmem.putU32(cpu.base + cpu.cfg.mxcsr, 8064); kmem.bytes.fill(0, cpu.base + cpu.cfg.xmm, cpu.base + cpu.cfg.xmm + 256); this.resetExtended(cpu);
    this.write64(mem, frame, restorer[0], restorer[1]);
    cpu.setNumber(4, frame); cpu.setNumber(7, info.signal); cpu.setNumber(6, si); cpu.setNumber(2, uc); cpu.setNumber(0, 0); cpu.setRip(handler[0], handler[1]); cpu.setRflags(cpu.rflags() & ~1024);
    const word = info.signal <= 32 ? 0 : 1, bit = 1 << ((info.signal - 1) & 31);
    this.mask[0] = (deliveryMask[0] | mask[0]) >>> 0; this.mask[1] = (deliveryMask[1] | mask[1]) >>> 0;
    if (!(flags & 0x40000000)) this.mask[word] |= bit;
    this.mask[0] &= ~262400;
    this.uc = uc; this.info = si; this.fp = fp; this.frame = frame;
    guest.written(frame, span);
    return 0;
  }
  // after the legacy image (fault frames too, through frame.mjs): the software words, the XSAVE header, the AVX upper halves, MAGIC2.
  // XSTATE_BV is XCR0 without the AVX bit when every upper half is zero (as the engine's XSAVE); uc_flags carries
  // UC_FP_XSTATE (a fault frame's is written here).
  // first the legacy image's x87 part, for either model.
  saveExtended(cpu, fp, uc) {
    this.saveX87(cpu, fp);
    if (!this.model.xsave) return;
    const mem = cpu.fmem ?? cpu.mem, size = this.model.xstateBytes;
    mem.bytes.fill(0, fp + FP_SW_AT, fp + AVX_AT);
    mem.putU32(fp + FP_SW_AT, FP_XSTATE_MAGIC1); mem.putU32(fp + FP_SW_AT + 4, size + 4); this.write64(mem, fp + FP_SW_AT + 8, this.model.xcr0); mem.putU32(fp + FP_SW_AT + 16, size);
    const high = cpu.base + avxHighAt(cpu.cfg), bytes = cpu.mem.bytes; let upper = 0;
    for (let i = high; i < high + 256 && !upper; i++) upper = bytes[i];
    this.write64(mem, fp + XSAVE_HEADER_AT, upper ? this.model.xcr0 : this.model.xcr0 & ~4);
    kernelToFrame(cpu, cpu.base + avxHighAt(cpu.cfg), fp + AVX_AT, 256);
    mem.putU32(fp + size, FP_XSTATE_MAGIC2);
    this.write64(mem, uc, UC_FP_XSTATE | UC_SIGCONTEXT_SS | UC_STRICT_RESTORE_SS);
  }
  saveX87(cpu, fp) { writeX87Image(cpu.mem, cpu.base, x87LayoutAt(cpu.cfg), fp, cpu.fmem ?? cpu.mem); }
  resetExtended(cpu) {
    initX87(cpu.mem, cpu.base, x87LayoutAt(cpu.cfg));                                          // Linux starts a handler in the initial x87 state
    this.syncRounding(cpu);                                                                    // MXCSR 0x1f80 and FCW 0x37f here: the rounding cell follows
    if (!this.model.xsave) return;
    const high = cpu.base + avxHighAt(cpu.cfg);
    cpu.mem.bytes.fill(0, high, high + 256);
  }
  // Linux's sigreturn with XSAVE (check_xstate_in_sigframe, then XRSTOR with RFBM = the software xfeatures & XCR0): the legacy image as
  // frame.mjs restores it; the AVX upper halves from the frame only when MAGIC1, the sizes and MAGIC2 hold and RFBM and XSTATE_BV both
  // have AVX, zero otherwise; XMM zero when RFBM or XSTATE_BV lack SSE; a header XRSTOR refuses (#GP) or a misaligned area fails the
  // sigreturn. MXCSR stays the legacy image's (measured: also when the frame lacks AVX or the magic) unless RFBM lacks SSE: 0x1f80.
  syncRounding(cpu) {
    const at = roundingCellAt(cpu);
    if (at >= 0) cpu.mem.putU32(at, roundingCell(cpu.mem.u32(cpu.base + cpu.cfg.mxcsr), cpu.mem.view.getUint16(cpu.base + x87LayoutAt(cpu.cfg).fcw, true)));   // MXCSR and FCW
  }
  // the x87 state comes from the legacy image #restoreState names in x87From (Linux's FXRSTOR / XRSTOR of the x87 component), or is the
  // initial state (x87From 0: no FP state, a failed restore, or x87 not in XSTATE_BV and RFBM).
  // CS from the frame (Linux: sc.cs | 3); a value that is no user code segment fails the sigreturn.
  restore(cpu) {
    const uc = cpu.number(4), status = this.#restoreFrame(cpu);
    if (!this.restored) return status;
    const cs = (cpu.fmem ?? cpu.mem).view.getUint16(uc + 40 + 18 * 8, true) | 3;
    if (cs !== CS32 && cs !== USER_CS) return status === 0 ? -14 : status;
    cpu.view.setUint16(cpu.base + SELECTOR_AT.cs, cs, true);
    return status;
  }
  #restoreFrame(cpu) {
    this.x87From = 0;
    const status = this.#restoreState(cpu);
    if (this.restored) {
      const layout = x87LayoutAt(cpu.cfg);
      if (this.x87From) readX87Image(cpu.mem, cpu.base, layout, this.x87From, cpu.fmem ?? cpu.mem); else initX87(cpu.mem, cpu.base, layout);
      this.syncRounding(cpu);                                                                  // MXCSR and FCW as restored (or reset): the rounding cell follows
    }
    return status;
  }
  #restoreState(cpu) {
    if (!this.model.xsave) {
      const uc = cpu.number(4), status = super.restore(cpu);
      if (status === 0) { (cpu.fmem ?? cpu.mem).pair(uc + 40 + 23 * 8, this.pair); this.x87From = this.pair[1] * 4294967296 + this.pair[0]; }
      return status;
    }
    const kmem = cpu.mem, mem = cpu.fmem ?? kmem, guest = cpu.guest ?? mem, uc = cpu.number(4), high = cpu.base + avxHighAt(cpu.cfg);
    const status = super.restore(cpu);
    if (!this.restored) return status;                                                       // the ucontext was not readable: nothing restored
    kmem.bytes.fill(0, high, high + 256);
    if (status !== 0) return status;
    mem.pair(uc + 40 + 23 * 8, this.pair); const fp = this.pair[1] * 4294967296 + this.pair[0];   // (a box space: frame.mjs refused a high word)
    if (!fp) return 0;
    this.x87From = fp;                                                                       // the legacy image unless XRSTOR's rules say otherwise
    const size = mem.u32(fp + FP_SW_AT + 16);
    if (mem.u32(fp + FP_SW_AT) !== FP_XSTATE_MAGIC1 || size < XSTATE_MIN || size > this.model.xstateBytes || size > mem.u32(fp + FP_SW_AT + 4)) return 0;
    if (!guest.range(fp, size + 4)) return this.#failed(cpu);
    if (mem.u32(fp + size) !== FP_XSTATE_MAGIC2) return 0;
    const header = fp + XSAVE_HEADER_AT, present = mem.u32(header);
    if ((fp & 63) || mem.u32(header + 4) || (present & ~this.model.xcr0) || mem.u32(header + 8) || mem.u32(header + 12) || mem.u32(header + 16) || mem.u32(header + 20)) return this.#failed(cpu);
    const requested = mem.u32(fp + FP_SW_AT + 8) & this.model.xcr0, restored = requested & present;
    if (!(restored & 1)) this.x87From = 0;
    if (!(restored & 2)) kmem.bytes.fill(0, cpu.base + cpu.cfg.xmm, cpu.base + cpu.cfg.xmm + 256);
    if (!(requested & 2)) kmem.putU32(cpu.base + cpu.cfg.mxcsr, 8064);
    if (restored & 4) frameToKernel(cpu, fp + AVX_AT, high, 256);
    return 0;
  }
  #failed(cpu) {                                                                              // as frame.mjs's failed FP state: the initial state, rax 0
    this.x87From = 0;
    cpu.mem.bytes.fill(0, cpu.base + cpu.cfg.xmm, cpu.base + cpu.cfg.xmm + 256); cpu.mem.putU32(cpu.base + cpu.cfg.mxcsr, 8064); cpu.setNumber(0, 0);
    return -14;
  }
}

// Installs the frame on a kernel and records the flags a sigaltstack call stores (the frame reports them). Called once by createChainKernel.
export function installLinuxSignalFrame(kernel, model = CHAIN_CPU_MODEL) {
  const signals = kernel.signals, tasks = kernel.taskService, stackCall = signals.stackCall, cloneMetadata = tasks.cloneMetadata;
  signals.frame = new LinuxSignalFrame(model);
  signals.frame.handlerSelector = cpu => { for (const task of kernel.tasks.values()) if (task.cpu === cpu) return task.process?.space?.mode32 === true ? CS32 : USER_CS; return USER_CS; };   // s29
  signals.stackCall = function(task, next, old, rsp) {
    const flags = next && task.mem.range(next, 24) ? task.mem.u32(next + 8) : null;
    const status = stackCall.call(this, task, next, old, rsp);
    if (status === 0 && flags !== null) task.alternate.sasFlags = flags;                      // a successful call stores what it was given
    return status;
  };
  tasks.cloneMetadata = function(parent, child, flags, ...rest) {                             // a fork child inherits the stored flags through Object.assign; a new thread has no stack (Linux sas_ss_reset)
    const outcome = cloneMetadata.call(this, parent, child, flags, ...rest);
    if ((flags & CLONE_VM) && !(flags & CLONE_VFORK)) child.alternate.sasFlags = SS_DISABLE;
    return outcome;
  };
  return kernel;
}
