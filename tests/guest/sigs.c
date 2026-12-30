// Signals that are not faults: a signal sent to the process itself (kill) runs its handler before kill returns; a blocked
// signal stays pending until sigprocmask unblocks it; SIGALRM from setitimer interrupts a loop that makes no system call; a handler's
// return restores every register (sigreturn); a child's kill reaches a computing parent; SIGALRM's default action kills (last case).
// Freestanding; build as the other guests.   sigs [N]   (N: case N only)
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
static volatile u64 got[65], order, spins;
static void handler(int signal, void *info, void *context) {
  (void)context; got[signal] = ++order; got[0] = (u64)*(int *)((char *)info + 8);   // si_code
  // clobber registers the interrupted code may hold: sigreturn must restore them
  __asm__ volatile("mov $0x1111, %%rbx\n\tmov $0x2222, %%r12\n\tmov $0x3333, %%r13" ::: "rbx", "r12", "r13");
}
static void install(int signal) { struct kernel_sigaction a = {handler, 0x04000004ul, restore_rt, 0}; system_call6(13, signal, (long)&a, 0, 8, 0, 0); }
static long self(void) { return system_call(39, 0, 0, 0); }   // getpid
static int run(unsigned n) {
  for (int i = 0; i < 65; i++) got[i] = 0;
  order = 0;
  switch (n) {
  case 0: install(10); system_call(62, self(), 10, 0); line("kill.usr1", got[10], got[0]); return 1;          // SI_USER = 0
  case 1: { install(12); u64 set = 1ul << 11; system_call6(14, 0, (long)&set, 0, 8, 0, 0);                   // block SIGUSR2
          system_call(62, self(), 12, 0); u64 before = got[12];
          system_call6(14, 1, (long)&set, 0, 8, 0, 0);                                                        // unblock: delivered now
          line("blocked.usr2", before, got[12]); } return 1;
  // SIGALRM after 20 ms into a loop with no system call; the loop polls the flag
  case 2: { install(14); long timer[4] = {0, 0, 0, 20000}; system_call(38, 0, (long)timer, 0);                 // setitimer(ITIMER_REAL)
          u64 spins = 0; while (!got[14]) { spins++; __asm__ volatile("" ::: "memory"); }
          line("alarm.loop", got[14], got[0]); (void)spins; } return 1;
  // registers live across a handler: set, signal, compare
  case 3: { install(10); u64 rbx, r12, r13;
          __asm__ volatile("mov $0xaaaa, %%rbx\n\tmov $0xbbbb, %%r12\n\tmov $0xcccc, %%r13\n\t"
                           "mov $62, %%eax\n\tmov %3, %%rdi\n\tmov $10, %%esi\n\tsyscall\n\t"
                           "mov %%rbx, %0\n\tmov %%r12, %1\n\tmov %%r13, %2"
                           : "=r"(rbx), "=r"(r12), "=r"(r13) : "r"(self()) : "rax", "rdi", "rsi", "rcx", "r11", "rbx", "r12", "r13", "memory");
          line("kept.rbx.r12", rbx, r12); line("kept.r13", r13, got[10]); } return 1;
  // another process (a child) sends SIGUSR1 while this one computes
  case 4: { install(10); long parent = self(), child = system_call(57, 0, 0, 0);
          if (child == 0) { system_call(62, parent, 10, 0); system_call(60, 0, 0, 0); }
          while (!got[10]) __asm__ volatile("" ::: "memory");
          int status = 0; system_call6(61, child, (long)&status, 0, 0, 0, 0); line("child.kill", got[10], (u64)(unsigned)status); } return 1;
  // SIGALRM with the default action while computing: the process dies by the signal ("after" never printed)
  case 5: { struct kernel_sigaction none = {0, 0x04000000ul, restore_rt, 0}; system_call6(13, 14, (long)&none, 0, 8, 0, 0);
          line("default.before", 0, 0);                                          // printed first: the timer may fire before a later write
          long timer[4] = {0, 0, 0, 20000}; system_call(38, 0, (long)timer, 0);
          for (;;) spins++; }   // a loop of more than one instruction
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
