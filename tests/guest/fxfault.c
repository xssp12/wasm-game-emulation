// FXSAVE and FXRSTOR on a 512-byte area whose tail is not accessible. A child process does the access on a shared mapping and
// dies of the fault (no handler); the parent prints how the child ended and how many bytes before the inaccessible page changed. Hardware
// checks the whole 512-byte operand before writing anything: the child is killed by SIGSEGV and no byte changes, even when only the bytes
// the processor never writes (464..511) are inaccessible. Freestanding; build as the other guests.   fxfault [N]   (N: case N only)
typedef unsigned long u64;
static long system_call6(long number, long a, long b, long c, long d, long e, long f) {
  long result; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return result;
}
static long system_call(long number, long a, long b, long c) { return system_call6(number, a, b, c, 0, 0, 0); }
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, u64 a, u64 b) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text("\n"); system_call(1, 1, (long)out, at); }

enum { SAVE, RESTORE };
// The area starts `readable` bytes before the second page; the second page gets `protection`. Prints the child's wait status and the
// number of changed bytes on the first page.
static void probe(const char *name, int kind, int readable, int protection) {
  unsigned char *page = (unsigned char *)system_call6(9, 0, 8192, 3, 0x21, -1, 0);               // mmap RW, shared anonymous
  for (int n = 0; n < 8192; n++) page[n] = 0x5a;
  unsigned char *area = page + 4096 - readable;
  if (kind == RESTORE) __asm__ volatile("fxsave %0" : "+m"(*(unsigned char (*)[512])area));
  for (int n = 0; n < 4096 - readable; n++) page[n] = 0x5a;
  unsigned char before[512]; for (int n = 0; n < readable; n++) before[n] = area[n];
  system_call(10, (long)(page + 4096), 4096, protection);                                       // mprotect the second page
  long child = system_call(57, 0, 0, 0);                                                        // fork
  if (child == 0) {
    if (kind == SAVE) __asm__ volatile("fxsave %0" : "+m"(*(unsigned char (*)[512])area));
    else __asm__ volatile("fxrstor %0" :: "m"(*(unsigned char (*)[512])area));
    system_call(60, 0, 0, 0);
  }
  int status = 0; system_call6(61, child, (long)&status, 0, 0, 0, 0);                            // wait4
  u64 changed = 0; for (int n = 0; n < readable; n++) changed += area[n] != before[n];
  line(name, (u64)(unsigned)status & ~0x80ul, changed);                                          // without the core-dump bit
  system_call(11, (long)page, 8192, 0);
}

static int run(unsigned n) {
  switch (n) {
  case 0: probe("save.ro400", SAVE, 400, 1); return 1;        // bytes 0..415 are written: the last 16 on the read-only page
  case 1: probe("save.ro464", SAVE, 464, 1); return 1;        // only the never-written tail is read-only
  case 2: probe("save.rw", SAVE, 400, 3); return 1;           // control: both pages writable, the child exits 0
  case 3: probe("restore.none464", RESTORE, 464, 0); return 1;
  case 4: probe("restore.rw", RESTORE, 400, 3); return 1;     // control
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
