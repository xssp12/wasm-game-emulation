// XSAVE's write set and the fault precision of XSAVE and XRSTOR. Part one: for each requested-feature bitmap, the
// standard-format area (832 bytes for x87, SSE and AVX) is filled with one byte, saved, filled with another and saved again from the same
// register state; a byte is written when either save changed it. Printed as ranges, with every component away from its initial state
// (busy) and in its initial state (rest). Part two: the area straddles two pages of a shared mapping, one of them protected; a child does
// the access and dies of any fault (no handler), and the parent prints the wait status and how many accessible bytes changed.
// Freestanding; build as the other guests with -mavx -mxsave.   xsavemap [N]   (N: case N only)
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

enum { SIZE = 832 };
typedef u64 y256[4] __attribute__((aligned(32)));
static y256 W = {0x0102030405060708ul, 0x1112131415161718ul, 0x2122232425262728ul, 0x3132333435363738ul};
// Every component away from its initial state: an x87 value and control word, XMM/YMM registers with nonzero upper halves, MXCSR with
// a rounding mode.
static void busy(void) {
  __asm__ volatile("fninit\n\tsub $8, %%rsp\n\tmovw $0x027f, (%%rsp)\n\tfldcw (%%rsp)\n\tfld1\n\t"
                   "movl $0x3f80, 4(%%rsp)\n\tvldmxcsr 4(%%rsp)\n\tadd $8, %%rsp\n\t"
                   "vmovdqu %0, %%ymm0\n\tvmovdqu %0, %%ymm5\n\tvmovdqu %0, %%ymm15" :: "m"(W) : "xmm0", "xmm5", "xmm15");
}
// Every component in its initial state: FNINIT, MXCSR 0x1f80, every vector register zero.
static void rest(void) {
  __asm__ volatile("fninit\n\tsub $8, %%rsp\n\tmovl $0x1f80, (%%rsp)\n\tvldmxcsr (%%rsp)\n\tadd $8, %%rsp\n\tvzeroall" ::: "memory");
}
static unsigned char area[SIZE + 64] __attribute__((aligned(64))), once[SIZE];
static void save(unsigned char *where, unsigned mask) { __asm__ volatile("xsave %0" : "+m"(*(unsigned char (*)[SIZE])where) : "a"(mask), "d"(0)); }

// Part one: the written ranges of one save (start and end inclusive), one line each, then the count of written bytes.
static void map(const char *name, int state, unsigned mask) {
  for (int k = 0; k < SIZE; k++) area[k] = 0x5a;
  if (state) busy(); else rest();
  save(area, mask);
  for (int k = 0; k < SIZE; k++) { once[k] = area[k]; area[k] = 0xa5; }
  if (state) busy(); else rest();
  save(area, mask);
  int count = 0;
  for (int k = 0; k < SIZE;) {
    if (once[k] == 0x5a && area[k] == 0xa5) { k++; continue; }
    int end = k; while (end + 1 < SIZE && !(once[end + 1] == 0x5a && area[end + 1] == 0xa5)) end++;
    line(name, (u64)k, (u64)end); count += end - k + 1; k = end + 1;
  }
  line(name, 0xfffful, (u64)count);
}

enum { SAVE, RESTORE };
// Part two: bytes [0, split) of the area on the first page, the rest on the second; `page` (0 or 1) gets `protection`. A restore's area
// is a save with every component requested, its header made valid, and `bv` as XSTATE_BV.
static void probe(const char *name, int kind, unsigned mask, int split, int page, int protection, unsigned bv) {
  unsigned char *pages = (unsigned char *)system_call6(9, 0, 8192, 3, 0x21, -1, 0);              // mmap RW, shared anonymous
  for (int k = 0; k < 8192; k++) pages[k] = 0x5a;
  unsigned char *where = pages + 4096 - split;
  busy();
  if (kind == RESTORE) {                                                                        // prepared aligned, then copied
    save(area, 7); area[512] = (unsigned char)bv; for (int k = 513; k < 576; k++) area[k] = 0;
    for (int k = 0; k < SIZE; k++) where[k] = area[k];
  }
  unsigned char *open = pages + (page ? 0 : 4096);                                              // the accessible page
  unsigned char before[4096]; for (int k = 0; k < 4096; k++) before[k] = open[k];
  system_call(10, (long)(pages + 4096 * page), 4096, protection);                               // mprotect
  long child = system_call(57, 0, 0, 0);                                                        // fork
  if (child == 0) {
    if (kind == SAVE) save(where, mask);
    else __asm__ volatile("xrstor %0" :: "m"(*(unsigned char (*)[SIZE])where), "a"(mask), "d"(0));
    system_call(60, 0, 0, 0);
  }
  int status = 0; system_call6(61, child, (long)&status, 0, 0, 0, 0);                            // wait4
  u64 changed = 0; for (int k = 0; k < 4096; k++) changed += open[k] != before[k];
  line(name, (u64)(unsigned)status & ~0x80ul, changed);                                          // without the core-dump bit
  system_call(11, (long)pages, 8192, 0);
}

static int run(unsigned n) {
  // names built at run time: a freestanding static-pie has no relocations, so no arrays of pointers
  if (n < 16) { char name[8] = {n < 8 ? 'b' : 'r', n < 8 ? 'u' : 'e', 's', n < 8 ? 'y' : 't', '.', (char)('0' + n % 8), 0, 0};
    map(name, n < 8, n % 8); return 1; }
  switch (n) {
  // the AVX region (576..831) on a read-only second page
  case 16: probe("save.3.avx-ro", SAVE, 3, 576, 1, 1, 0); return 1;
  case 17: probe("save.7.avx-ro", SAVE, 7, 576, 1, 1, 0); return 1;
  case 18: probe("save.4.avx-ro", SAVE, 4, 576, 1, 1, 0); return 1;
  // the header (512..575) and the AVX region on a read-only second page
  case 19: probe("save.0.header-ro", SAVE, 0, 512, 1, 1, 0); return 1;
  case 20: probe("save.4.header-ro", SAVE, 4, 512, 1, 1, 0); return 1;
  // bytes 0..127 (FCW..ST5, MXCSR at 24) on a read-only first page
  case 21: probe("save.1.low-ro", SAVE, 1, 128, 0, 1, 0); return 1;
  case 22: probe("save.2.low-ro", SAVE, 2, 128, 0, 1, 0); return 1;
  case 23: probe("save.4.low-ro", SAVE, 4, 128, 0, 1, 0); return 1;
  // XRSTOR with the AVX region on an inaccessible second page
  case 24: probe("restore.3.avx-none", RESTORE, 3, 576, 1, 0, 7); return 1;
  case 25: probe("restore.7.avx-none", RESTORE, 7, 576, 1, 0, 7); return 1;
  case 26: probe("restore.7.avx-none.bv3", RESTORE, 7, 576, 1, 0, 3); return 1;
  // XRSTOR with bytes 0..127 on an inaccessible first page
  case 27: probe("restore.4.low-none", RESTORE, 4, 128, 0, 0, 7); return 1;
  case 28: probe("restore.1.low-none.bv6", RESTORE, 1, 128, 0, 0, 6); return 1;
  // controls: both pages writable
  case 29: probe("save.7.rw", SAVE, 7, 576, 1, 3, 0); return 1;
  case 30: probe("restore.7.rw", RESTORE, 7, 576, 1, 3, 7); return 1;
  // nothing requested, bytes 0..127 read-only or inaccessible: only the header is accessed
  case 31: probe("save.0.low-ro", SAVE, 0, 128, 0, 1, 0); return 1;
  case 32: probe("restore.0.low-none", RESTORE, 0, 128, 0, 0, 7); return 1;
  // an area 16 bytes off 64-byte alignment (both pages writable): #GP, delivered as SIGSEGV
  case 33: probe("save.7.unaligned", SAVE, 7, 576 + 16, 1, 3, 0); return 1;
  case 34: probe("restore.7.unaligned", RESTORE, 7, 576 + 16, 1, 3, 7); return 1;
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
