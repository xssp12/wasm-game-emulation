// The x87 part of the x86-64 signal frame: what the frame's legacy image holds (FCW, FSW, abridged
// FTW, the TOP-rotated register stack), the x87 state a handler starts with, and what sigreturn brings back. The interrupted code sets FCW
// 0x0b7f (round up), pushes 2.5, 3 and 1 and compares (C0 set), then is interrupted: by a kill (cases 0..4, 7..9), a #DE (5) or a load from
// address 8 (6). The handler leaves its own x87 state behind (FCW 0x077f, round down; one value pushed: TOP 7, FTW 0x80), distinct from every value
// the cases expect; sigreturn must replace it. After the return the
// interrupted code reads its state with FXSAVE and rounds 2.5 to an integer (FISTP: 3 under round up). Handler edits of the frame: 1 st0 = 7
// and FCW 0x0f7f (round toward zero); 2 XSTATE_BV without x87; 3 the software xfeatures without x87; 4 as 1 with a wrong FP_XSTATE_MAGIC1 (the
// legacy image only); 9 FSW with TOP 6. Case 7 fills all eight registers (one is popped before the rounding), case 8 frees st1 (FFREE) before the kill; case 9 also sets FTW
// to registers 6 and 7. Case 10 sets XCOMP_BV, so sigreturn fails and SIGSEGV (handled) follows: Linux resets the FP state first, so its
// frame and the interrupted code after it have the initial x87 state. Every value is exact in
// 64-bit precision. The x87 pointers and opcode (FOP, FIP, FDP) are not printed. Freestanding; build as the other guests.   x87frame [N]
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
static void hex(u64 v, int digits) { for (int n = 4 * digits - 4; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void flush(void) { out[at++] = '\n'; system_call(1, 1, (long)out, at); at = 0; }
static u32 word(const unsigned char *p) { return (u32)p[0] | (u32)p[1] << 8 | (u32)p[2] << 16 | (u32)p[3] << 24; }
static u64 quad(const unsigned char *p) { return (u64)word(p) | (u64)word(p + 4) << 32; }
static void put(unsigned char *p, u64 v, int n) { for (int byte = 0; byte < n; byte++) p[byte] = (unsigned char)(v >> (8 * byte)); }
// One FXSAVE-format image: FCW, FSW, abridged FTW, then the first `count` registers (sign and exponent, significand); with count 0 the OR
// of all eight registers' 80-bit images instead (zero in the initial state).
static void image(const char *name, const unsigned char *fp, int count) {
  text(name); text(" fcw "); hex(word(fp) & 0xffff, 4); text(" fsw "); hex(word(fp + 2) & 0xffff, 4); text(" ftw "); hex(fp[4], 2);
  if (count == 0) {
    u64 any = 0; for (int reg = 0; reg < 8; reg++) any |= quad(fp + 32 + 16 * reg) | (word(fp + 40 + 16 * reg) & 0xffff);
    text(" regs|"); hex(any, 16);
  }
  for (int reg = 0; reg < count; reg++) { text(" st"); hex((u64)reg, 1); text(" "); hex(word(fp + 40 + 16 * reg) & 0xffff, 4); text("."); hex(quad(fp + 32 + 16 * reg), 16); }
  flush();
}

struct kernel_sigaction { void (*handler)(int, void *, void *); unsigned long flags; void (*restorer)(void); unsigned long mask; };
extern void restore_rt(void);
__asm__(".globl restore_rt\nrestore_rt:\n\tmov $15, %eax\n\tsyscall\n");
static unsigned char frame_copy[512], segv_copy[512], entry_state[512] __attribute__((aligned(16))), after[512] __attribute__((aligned(16)));
static volatile unsigned mode, skip; static volatile u64 xstate_bv; static volatile int handler_round, after_round;
static const double HALF = 2.5; static const int THREE = 3; static const int MORE[5] = {4, 5, 6, 7, 8};
static const unsigned short CW_UP = 0x0b7f, CW_ZERO = 0x0f7f, CW_DOWN = 0x077f;
static void handler(int signal, void *info, void *context) {
  (void)info;
  unsigned char *uc = context, *fp = (unsigned char *)quad(uc + 224);       // uc_mcontext.fpregs
  if (signal == 11 && mode == 10) { for (int slot = 0; slot < 512; slot++) segv_copy[slot] = fp[slot]; return; }   // the failed sigreturn's SIGSEGV
  for (int slot = 0; slot < 512; slot++) frame_copy[slot] = fp[slot];
  xstate_bv = quad(fp + 512);
  int r;
  __asm__ volatile("fxsave %0\n\tfldl %2\n\tfistpl %1" : "=m"(entry_state), "=m"(r) : "m"(HALF));   // the handler's own x87 state
  handler_round = r;
  switch (mode) {
  case 1: case 4:
    put(fp + 32, 0xe000000000000000ul, 8); put(fp + 40, 0x4001, 2);        // st0 = 7
    put(fp, CW_ZERO, 2);
    if (mode == 4) put(fp + 464, 0, 4);                                       // not FP_XSTATE_MAGIC1
    break;
  case 2: put(fp + 512, quad(fp + 512) & ~1ul, 8); break;                     // XSTATE_BV without x87
  case 3: put(fp + 472, quad(fp + 472) & ~1ul, 8); break;                     // xfeatures without x87
  case 9: put(fp + 2, 0x3100, 2); fp[4] = 0xc0; break;                       // FSW: TOP 6, C0; FTW: registers 6 and 7
  case 10: put(fp + 520, 1, 8); break;                                       // XCOMP_BV: sigreturn fails (SIGSEGV)
  }
  put(uc + 168, quad(uc + 168) + skip, 8);                                    // a fault: past the faulting instruction
  __asm__ volatile("fldcw %0\n\tfld1" :: "m"(CW_DOWN));                       // left behind: sigreturn replaces it
}
static void install(int signal) { struct kernel_sigaction a = {handler, 0x04000004ul, restore_rt, 0}; system_call6(13, signal, (long)&a, 0, 8, 0, 0); }
static int run(unsigned n) {
  if (n > 10) return 0;
  long pid = system_call(39, 0, 0, 0);
  mode = n; skip = 0; install(n == 5 ? 8 : n == 6 ? 11 : 10); if (n == 10) install(11);
  __asm__ volatile("fninit\n\tfldcw %0\n\tfldl %1\n\tfildl %2\n\tfld1\n\tfcom %%st(1)" :: "m"(CW_UP), "m"(HALF), "m"(THREE));
  if (n == 7) __asm__ volatile("fildl (%0)\n\tfildl 4(%0)\n\tfildl 8(%0)\n\tfildl 12(%0)\n\tfildl 16(%0)" :: "r"(MORE) : "memory");
  if (n == 8) __asm__ volatile("ffree %st(1)");
  if (n == 5) { skip = 2; __asm__ volatile("xor %%eax, %%eax\n\txor %%edx, %%edx\n\txor %%ecx, %%ecx\n\tdiv %%ecx" ::: "rax", "rcx", "rdx"); }
  else if (n == 6) { skip = 2; __asm__ volatile("mov $8, %%rax\n\tmov (%%rax), %%ecx" ::: "rax", "rcx", "memory"); }
  else system_call(62, pid, 10, 0);
  int r;
  __asm__ volatile("fxsave %0" : "=m"(after));
  if (n == 7) __asm__ volatile("fstp %st(0)");                                // a free register for the rounding below
  __asm__ volatile("fldl %1\n\tfistpl %0\n\tfninit" : "=m"(r) : "m"(HALF));
  after_round = r;
  const int count = n == 7 ? 8 : 3, init = n == 2 || n == 3 || n == 10;
  at = 0; text("case "); hex(n, 1); text(" xstate_bv&1 "); hex(xstate_bv & 1, 1); flush();
  image("frame", frame_copy, count);
  if (n == 10) image("segv", segv_copy, 0);
  if (n == 0) { image("handler", entry_state, 0); at = 0; text("handler round2.5 "); hex((u64)handler_round, 8); flush(); }
  image("after", after, init ? 0 : n == 9 ? 2 : count);
  at = 0; text("after round2.5 "); hex((u64)after_round, 8); flush();
  return 1;
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
