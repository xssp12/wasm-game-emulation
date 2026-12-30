// One-instruction self-loops: `jmp .` (eb fe) is what `for (;;);` compiles to. SIGALRM from setitimer
// interrupts the loop; the handler moves the saved RIP past the loop instruction, so sigreturn resumes after it.
// Freestanding; build as the other guests.   selfloop [N]   (N: case N only)
//   0: jmp . (eb fe), the handler skips it    1: jnz . (75 fe) with ZF clear    2: jmp . in a 32-bit form (e9 fb ff ff ff)
//   3: jmp . with SIGALRM's default action: the process dies by the signal ("after" never printed)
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
static volatile u64 got, skip, loopAt, sawAt;
// the saved RIP is gregs[REG_RIP] of the ucontext's mcontext (offset 168)
static void handler(int signal, void *info, void *context) {
  (void)info; got = (u64)signal;
  u64 *rip = (u64 *)((char *)context + 168);
  sawAt = *rip; if (*rip == loopAt) *rip += skip;
}
static void arm(int install) {
  struct kernel_sigaction a = {install ? handler : 0, 0x04000004ul, restore_rt, 0}; system_call6(13, 14, (long)&a, 0, 8, 0, 0);
  long timer[4] = {0, 0, 0, 20000}; system_call(38, 0, (long)timer, 0);   // setitimer(ITIMER_REAL, 20 ms)
}
static int run(unsigned n) {
  got = 0; sawAt = 0;
  switch (n) {
  case 0: { u64 at0; __asm__ volatile("lea 1f(%%rip), %0" : "=r"(at0)); loopAt = at0; skip = 2; arm(1);
          __asm__ volatile("1: jmp 1b" ::: "memory");
          line("jmp.self", got, sawAt == loopAt); } return 1;
  case 1: { u64 at1; __asm__ volatile("lea 1f(%%rip), %0" : "=r"(at1)); loopAt = at1; skip = 2; arm(1);
          __asm__ volatile("or $1, %%eax\n1: jnz 1b" ::: "rax", "cc", "memory");
          line("jnz.self", got, sawAt == loopAt); } return 1;
  case 2: { u64 at2; __asm__ volatile("lea 1f(%%rip), %0" : "=r"(at2)); loopAt = at2; skip = 5; arm(1);
          __asm__ volatile("1: .byte 0xe9, 0xfb, 0xff, 0xff, 0xff" ::: "memory");
          line("jmp32.self", got, sawAt == loopAt); } return 1;
  case 3: line("default.before", 0, 0); arm(0); __asm__ volatile("1: jmp 1b" ::: "memory"); line("default.after", 0, 0); return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
