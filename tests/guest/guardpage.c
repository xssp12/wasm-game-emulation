// Guard pages: an access to a protected page raises SIGSEGV; the SA_SIGINFO handler records the fault address and code,
// opens the page (mprotect) and returns, and the faulting instruction runs again and completes. This is how growing stacks
// and many runtimes' lazy commits work. Each case prints the faults it took (address offset from the region, si_code) and the data it
// read or wrote; the last case has no handler and dies of SIGSEGV. Freestanding; build as the other guests.   guardpage [N]
typedef unsigned long u64;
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
__asm__(".globl restore_rt\nrestore_rt:\n\tmov $15, %eax\n\tsyscall\n");   // rt_sigreturn

static unsigned char *region;            // four pages
static volatile u64 faults, lastOffset, lastCode, protection = 3;
static void handler(int signal, void *info, void *context) {
  (void)signal; (void)context;
  u64 address = *(u64 *)((char *)info + 16); int code = *(int *)((char *)info + 8);
  faults++; lastOffset = address - (u64)region; lastCode = (u64)code;
  system_call(10, (long)(address & ~4095ul), 4096, (long)protection);    // open the faulting page and return: the access runs again
}
static void arm(int prot) {                                              // every page closed with `prot`
  system_call(10, (long)region, 4 * 4096, prot); faults = 0; lastOffset = lastCode = 0;
}
static int run(unsigned n) {
  volatile unsigned char *r = region;
  switch (n) {
  case 0: arm(0); { u64 v = r[4096 + 5]; line("read.none", faults, v); line("  at", lastOffset, lastCode); } return 1;
  case 1: arm(0); r[2 * 4096 + 9] = 0x5a; line("write.none", faults, r[2 * 4096 + 9]); line("  at", lastOffset, lastCode); return 1;
  case 2: arm(1); r[3 * 4096] = 0x77; line("write.readonly", faults, r[3 * 4096]); line("  at", lastOffset, lastCode); return 1;   // SEGV_ACCERR
  // one access per page in turn: four faults, each opening its page
  case 3: arm(0); { u64 sum = 0; for (int p = 0; p < 4; p++) sum += r[p * 4096 + p]; line("walk.none", faults, sum); line("  at", lastOffset, lastCode); } return 1;
  // a 4-byte store across the boundary of an open page and a closed one: one fault, at the closed page
  case 4: arm(0); system_call(10, (long)region, 4096, 3); *(volatile unsigned *)(r + 4096 - 2) = 0x11223344u;
          line("cross.store", faults, *(volatile unsigned *)(r + 4096 - 2)); line("  at", lastOffset, lastCode); return 1;
  // no handler (SIG_DFL): the process dies of SIGSEGV, and "after" is never printed
  case 5: { struct kernel_sigaction none = {0, 0x04000000ul, restore_rt, 0}; system_call6(13, 11, (long)&none, 0, 8, 0, 0);
          arm(0); line("default.before", 0, 0); u64 v = r[5]; line("default.after", v, 0); } return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  region = (unsigned char *)system_call6(9, 0, 4 * 4096, 3, 0x22, -1, 0);          // mmap RW, private anonymous
  for (int i = 0; i < 4 * 4096; i++) region[i] = (unsigned char)(i & 0xff);
  struct kernel_sigaction action = {handler, 0x04000004ul, restore_rt, 0};          // SA_SIGINFO | SA_RESTORER
  system_call6(13, 11, (long)&action, 0, 8, 0, 0);                                 // rt_sigaction(SIGSEGV), an 8-byte signal set
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
