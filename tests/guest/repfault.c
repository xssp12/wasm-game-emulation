// Faults inside REP string instructions: STOSB, STOSQ and MOVSB run into a protected page; the SA_SIGINFO handler
// records the fault address, si_code and the interrupted RDI, RSI and RCX, opens the page and returns, and the instruction resumes from the
// faulting element. x86 delivers the fault at the first inaccessible element, with every earlier element done and RDI/RSI/RCX naming the
// faulting one. Each case prints the fault count, the fault's offset in the region and si_code, the registers at the fault (offsets in
// the region) and a checksum of the region afterwards. Freestanding; build as the other guests.   repfault [N]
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
static volatile u64 faults, lastOffset, lastCode, atRdi, atRsi, atRcx;
// The interrupted registers are in the ucontext's general registers: RDI at 104, RSI at 112, RCX at 152.
static void handler(int signal, void *info, void *context) {
  (void)signal;
  u64 address = *(u64 *)((char *)info + 16); int code = *(int *)((char *)info + 8);
  faults++; lastOffset = address - (u64)region; lastCode = (u64)code;
  atRdi = *(u64 *)((char *)context + 104) - (u64)region; atRsi = *(u64 *)((char *)context + 112) - (u64)region; atRcx = *(u64 *)((char *)context + 152);
  system_call(10, (long)(address & ~4095ul), 4096, 3);                   // open the faulting page read-write and return: the instruction resumes
}
static void arm(int page, int prot) {
  for (int i = 0; i < 4 * 4096; i++) region[i] = (unsigned char)(i * 7);
  system_call(10, (long)region, 4 * 4096, 3);
  system_call(10, (long)(region + page * 4096), 4096, prot); faults = 0; lastOffset = lastCode = atRdi = atRsi = atRcx = 0;
}
static void report(const char *name, int moves) {                       // RSI only for MOVS (STOS leaves it alone)
  u64 digest = 0;                                                         // a polynomial digest of the whole region
  for (int at = 0; at < 4 * 4096; at++) digest = digest * 31 + region[at];
  line(name, faults, digest); line("  at", lastOffset, lastCode); line("  rdi.rsi", atRdi, moves ? atRsi : 0); line("  rcx", atRcx, 0);
}
static void stosb(unsigned char *to, u64 count, unsigned char value) { __asm__ volatile("rep stosb" : "+D"(to), "+c"(count) : "a"(value) : "memory"); }
static void stosq(unsigned char *to, u64 count, u64 value) { __asm__ volatile("rep stosq" : "+D"(to), "+c"(count) : "a"(value) : "memory"); }
static void movsb(unsigned char *to, const unsigned char *from, u64 count) { __asm__ volatile("rep movsb" : "+D"(to), "+S"(from), "+c"(count) :: "memory"); }
static int run(unsigned n) {
  switch (n) {
  case 0: arm(1, 0); stosb(region + 4096 - 100, 300, 0xa5); report("stosb.none", 0); return 1;
  case 1: arm(1, 0); stosq(region + 4096 - 64, 40, 0x1122334455667788ul); report("stosq.none", 0); return 1;
  case 2: arm(2, 1); movsb(region + 2 * 4096 - 50, region + 100, 200); report("movsb.dst-readonly", 1); return 1;   // SEGV_ACCERR
  case 3: arm(3, 0); movsb(region + 100, region + 3 * 4096 - 30, 100); report("movsb.src-none", 1); return 1;
  // more than one 64-element chunk before the fault and after it
  case 4: arm(1, 0); stosb(region + 4096 - 1000, 2000, 0x3c); report("stosb.long", 0); return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  region = (unsigned char *)system_call6(9, 0, 4 * 4096, 3, 0x22, -1, 0);          // mmap RW, private anonymous
  struct kernel_sigaction action = {handler, 0x04000004ul, restore_rt, 0};          // SA_SIGINFO | SA_RESTORER
  system_call6(13, 11, (long)&action, 0, 8, 0, 0);                                 // rt_sigaction(SIGSEGV), an 8-byte signal set
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
