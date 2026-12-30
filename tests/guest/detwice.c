// Repeated #DE: divisions by zero, one after another and in a loop, each caught by a SIGFPE SA_SIGINFO handler that counts
// it and resumes after the 3-byte DIV (RIP in the signal context + 3). Every fault must arrive with a fresh record and the right address
// (si_addr is the faulting instruction for #DE). Freestanding; build as the other guests.   detwice [N]   (N: case N only)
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
__asm__(".globl restore_rt\nrestore_rt:\n\tmov $15, %eax\n\tsyscall\n");
static volatile u64 caught, sameAddress;
static void handler(int signal, void *info, void *context) {
  u64 *rip = (u64 *)((char *)context + 168);                      // uc_mcontext.gregs[REG_RIP]
  u64 address = *(u64 *)((char *)info + 16);
  caught += (u64)(signal == 8 && *(int *)((char *)info + 8) == 1); // SIGFPE, FPE_INTDIV
  sameAddress += (u64)(address == *rip);
  *rip += 3;                                                        // past `div %rcx` (48 f7 f1)
}
static u64 divide(u64 dividend, u64 divisor) {
  u64 quotient;
  __asm__ volatile("xor %%edx, %%edx\n\tdiv %%rcx" : "=a"(quotient) : "a"(dividend), "c"(divisor) : "rdx", "cc");
  return quotient;
}
static int run(unsigned n) {
  caught = sameAddress = 0;
  switch (n) {
  case 0: { u64 a = divide(10, 0), b = divide(20, 0); line("twice", caught, sameAddress); line("  values", a, b); } return 1;
  case 1: { u64 sum = 0; for (u64 d = 0; d < 6; d++) sum += divide(60, d % 3); line("loop", caught, sameAddress); line("  sum", sum, 0); } return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  struct kernel_sigaction action = {handler, 0x04000004ul, restore_rt, 0};          // SA_SIGINFO | SA_RESTORER
  system_call6(13, 8, (long)&action, 0, 8, 0, 0);                                  // rt_sigaction(SIGFPE)
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
