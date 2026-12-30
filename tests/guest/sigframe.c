// The x86-64 signal frame's FP state when the CPU has XSAVE: uc_flags, the FP state's alignment, the software
// words at +464 (FP_XSTATE_MAGIC1, extended size, xfeatures, xstate size), XSTATE_BV at +512, an AVX upper half at +576, FP_XSTATE_MAGIC2
// after the XSAVE area; and what sigreturn restores (MXCSR and YMM0's upper half of the interrupted code) when the handler changed the frame:
// case 1 a wrong FP_XSTATE_MAGIC1 (the legacy image only), 2 XSTATE_BV without AVX, 3 the software xfeatures without AVX, 4 a new upper
// half in the frame; 5 and 6 the same frame for a page fault and a #DE that the handler skips; 7 the software xfeatures without SSE;
// 8 a nonzero XCOMP_BV, which sigreturn refuses (the process dies by SIGSEGV; last). Case 0 also reads YMM0's upper half at handler entry, and
// rounds 2.7 to an integer (CVTSD2SI) at handler entry and after sigreturn: the handler's rounding is Linux's default, the interrupted code's
// its own (round down) whatever the handler set. The interrupted code runs with MXCSR 0x3f80, the handler sets 0x5f80, Linux's default is
// 0x1f80. Freestanding; build as the other guests with -mavx.   sigframe [N]
typedef unsigned long u64; typedef unsigned u32;
static long system_call6(long number, long first, long second, long third, long fourth, long fifth, long sixth) {
  long result; register long r10 __asm__("r10") = fourth, r8 __asm__("r8") = fifth, r9 __asm__("r9") = sixth;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third), "r"(r10), "r"(r8), "r"(r9)
                   : "rcx", "r11", "memory");
  return result;
}
static long system_call(long number, long first, long second, long third) { return system_call6(number, first, second, third, 0, 0, 0); }
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, u64 a, u64 b) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text("\n"); system_call(1, 1, (long)out, at); }

struct kernel_sigaction { void (*handler)(int, void *, void *); unsigned long flags; void (*restorer)(void); unsigned long mask; };
extern void restore_rt(void);
__asm__(".globl restore_rt\nrestore_rt:\n\tmov $15, %eax\n\tsyscall\n");
typedef u64 y256[4] __attribute__((aligned(32)));
static volatile u64 seen[14]; static const double D = 2.7; static volatile unsigned mode, skip;
static u32 word(const unsigned char *p) { return (u32)p[0] | (u32)p[1] << 8 | (u32)p[2] << 16 | (u32)p[3] << 24; }
static u64 quad(const unsigned char *p) { return (u64)word(p) | (u64)word(p + 4) << 32; }
static void put(unsigned char *p, u64 v, int n) { for (int i = 0; i < n; i++) p[i] = (unsigned char)(v >> (8 * i)); }
static void handler(int signal, void *info, void *context) {
  (void)signal; (void)info;
  unsigned char *uc = context;
  unsigned char *fp = (unsigned char *)quad(uc + 224);                       // uc_mcontext.fpregs
  seen[0] = quad(uc);                                                         // uc_flags
  seen[1] = (u64)fp & 63;                                                     // the FP state's alignment
  seen[2] = word(fp + 464); seen[3] = word(fp + 468); seen[4] = quad(fp + 472); seen[5] = word(fp + 480);   // magic1, extended size, xfeatures, xstate size
  seen[6] = quad(fp + 512) & 7;                                               // XSTATE_BV, x87/SSE/AVX bits
  seen[7] = quad(fp + 576);                                                   // YMM0's upper half, low 8 bytes
  seen[8] = word(fp + seen[5]);                                               // FP_XSTATE_MAGIC2 after the area
  seen[9] = word(fp + 24);                                                    // MXCSR in the legacy image
  { y256 entry_state; __asm__ volatile("vmovdqu %%ymm0, %0" : "=m"(entry_state)); seen[10] = entry_state[2]; seen[11] = entry_state[3]; }   // the handler's own
  { long r; __asm__ volatile("cvtsd2si %1, %0" : "=r"(r) : "m"(D)); seen[12] = (u64)r; }                       // the handler's rounding
  switch (mode) {
  case 1: put(fp + 464, 0, 4); break;                                         // not FP_XSTATE_MAGIC1
  case 2: put(fp + 512, quad(fp + 512) & ~4ul, 8); break;                     // XSTATE_BV without AVX
  case 3: put(fp + 472, 3, 8); break;                                         // xfeatures x87 | SSE
  case 4: put(fp + 576, 0x5555555555555555ul, 8); put(fp + 584, 0x6666666666666666ul, 8); break;
  case 7: put(fp + 472, 5, 8); break;                                         // xfeatures x87 | AVX
  case 8: put(fp + 520, 1, 8); break;                                         // XCOMP_BV
  }
  put(uc + 168, quad(uc + 168) + skip, 8);                                    // a fault: past the faulting instruction
  // change YMM0's upper half and MXCSR in the handler: sigreturn must bring the interrupted values back
  unsigned handler_mxcsr = 0x5f80;
  __asm__ volatile("vpcmpeqd %%ymm0, %%ymm0, %%ymm0\n\tldmxcsr %0" :: "m"(handler_mxcsr) : "xmm0");
}
static y256 Y = {0x1111111111111111ul, 0x2222222222222222ul, 0x3333333333333333ul, 0x4444444444444444ul};
static void install(int signal) { struct kernel_sigaction a = {handler, 0x04000004ul, restore_rt, 0}; system_call6(13, signal, (long)&a, 0, 8, 0, 0); }
// YMM0 = Y and MXCSR 0x3f80, then a kill (cases 0..4, 7, 8), a load from address 8 (5) or a division by zero (6); YMM0 and MXCSR after
static void interrupted(unsigned n, y256 after, unsigned *mxcsr) {
  unsigned before = 0x3f80, standard = 0x1f80; long pid = system_call(39, 0, 0, 0);
  mode = n; skip = 0;
  if (n == 5) { install(11); skip = 2;
    __asm__ volatile("vmovdqu %2, %%ymm0\n\tldmxcsr %3\n\tmov $8, %%rax\n\tmov (%%rax), %%ecx\n\tstmxcsr %1\n\tvmovdqu %%ymm0, %0\n\tldmxcsr %4"
                     : "=m"(*(y256 *)after), "=m"(*mxcsr) : "m"(Y), "m"(before), "m"(standard) : "rax", "rcx", "xmm0", "memory");
  } else if (n == 6) { install(8); skip = 2;
    __asm__ volatile("vmovdqu %2, %%ymm0\n\tldmxcsr %3\n\txor %%eax, %%eax\n\txor %%edx, %%edx\n\txor %%ecx, %%ecx\n\tdiv %%ecx\n\tstmxcsr %1\n\t"
                     "vmovdqu %%ymm0, %0\n\tldmxcsr %4"
                     : "=m"(*(y256 *)after), "=m"(*mxcsr) : "m"(Y), "m"(before), "m"(standard) : "rax", "rcx", "rdx", "xmm0", "memory");
  } else { install(10);
    if (n == 8) { struct kernel_sigaction none = {0, 0x04000000ul, restore_rt, 0}; system_call6(13, 11, (long)&none, 0, 8, 0, 0); }   // SIGSEGV default (case 5 set a handler)
    __asm__ volatile("vmovdqu %2, %%ymm0\n\tldmxcsr %3\n\tmov $62, %%eax\n\tmov %5, %%rdi\n\tmov $10, %%esi\n\tsyscall\n\tstmxcsr %1\n\t"
                     "cvtsd2si %6, %%rax\n\tmov %%rax, %7\n\tvmovdqu %%ymm0, %0\n\tldmxcsr %4"
                     : "=m"(*(y256 *)after), "=m"(*mxcsr) : "m"(Y), "m"(before), "m"(standard), "r"(pid), "m"(D), "m"(seen[13]) : "rax", "rdi", "rsi", "rcx", "r11", "xmm0", "memory");
  }
}
static int run(unsigned n) {
  if (n > 8) return 0;
  for (int k = 0; k < 14; k++) seen[k] = 0;
  y256 after; unsigned mxcsr = 0;
  if (n == 8) line("xcomp.before", 0, 0);                                     // printed first: sigreturn kills the process
  interrupted(n, after, &mxcsr);
  if (n == 0 || n == 5 || n == 6) {
    line("uc_flags.align", seen[0], seen[1]);
    line("magic1.extended=size+4", seen[2], seen[3] == seen[5] + 4);          // host-independent: the sizes follow the CPU's XCR0
    line("xfeatures&7.size", seen[4] & 7, seen[5] >= 832);
    line("xstate_bv.ymmh0", seen[6], seen[7]);
    line("magic2.mxcsr", seen[8], seen[9]);
  }
  if (n == 0) line("handler.ymmh0", seen[10], seen[11]);                     // Linux starts a handler with the AVX state initial
  line(n == 0 ? "ymm0.after" : n == 1 ? "magic1.bad" : n == 2 ? "bv.noavx" : n == 3 ? "xfeatures.noavx" : n == 4 ? "frame.ymmh0"
       : n == 5 ? "pagefault" : n == 6 ? "divide" : n == 7 ? "xfeatures.nosse" : "xcomp.after", after[2], after[3]);
  line("mxcsr.after", mxcsr, after[1]);
  if (n == 7) line("xmm0.after", after[0], after[1]);
  if (n == 0) line("round2.7.handler.after", seen[12], seen[13]);               // nearest in the handler, down after sigreturn
  return 1;
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
