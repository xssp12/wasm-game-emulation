// VZEROUPPER and VZEROALL: each case loads 256-bit registers, clears, and stores the whole register, so the upper halves the
// clear writes are observed. Freestanding; build as the other guests with -mavx.   vzerox [N]   (N: case N only)
typedef unsigned long u64;
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, const u64 *v) { at = 0; text(name); for (int i = 0; i < 4; i++) { text(" "); hex(v[i]); } text("\n"); system_call(1, 1, (long)out, at); }

typedef u64 y256[4] __attribute__((aligned(32)));
static y256 A = {0x1111222233334444ul, 0x5555666677778888ul, 0x99990000aaaabbbbul, 0xccccddddeeeeff00ul};
static y256 B = {0x0102030405060708ul, 0x1112131415161718ul, 0x2122232425262728ul, 0x3132333435363738ul};

// One register image after `code`, which loads from %1 (A) and %2 (B) and leaves its result in the register it stores to %0.
#define CASE(name, code, clobbers...) { y256 r; __asm__ volatile(code : "=m"(r) : "m"(A), "m"(B) : clobbers); line(name, r); }
static int run(unsigned n) {
  switch (n) {
  case 0: CASE("upper", "vmovdqa %1, %%ymm0\n\tvzeroupper\n\tvmovdqu %%ymm0, %0", "xmm0"); return 1;
  case 1: CASE("all", "vmovdqa %1, %%ymm1\n\tvzeroall\n\tvmovdqu %%ymm1, %0", "xmm0", "xmm1"); return 1;
#ifdef __x86_64__
  case 2: CASE("high", "vmovdqa %2, %%ymm15\n\tvzeroupper\n\tvmovdqu %%ymm15, %0", "xmm15"); return 1;
#else
  case 2: return 1;
#endif
  // the 256-bit load and the clear in different blocks
  case 3: CASE("split", "vmovdqa %1, %%ymm3\n\txor %%eax, %%eax\n\ttest %%eax, %%eax\n\tjz 1f\n\tnop\n1:\tvzeroupper\n\tvmovdqu %%ymm3, %0",
               "xmm3", "rax", "cc"); return 1;
  // an upper-half write after the clear
  case 4: CASE("insert", "vmovdqa %1, %%ymm4\n\tvzeroupper\n\tvinsertf128 $1, %2, %%ymm4, %%ymm4\n\tvmovdqu %%ymm4, %0", "xmm4"); return 1;
  case 5: CASE("vex128", "vmovdqa %1, %%ymm5\n\tvzeroupper\n\tvpaddq %2, %%xmm5, %%xmm5\n\tvmovdqu %%ymm5, %0", "xmm5"); return 1;
  case 6: CASE("control", "vmovdqa %1, %%ymm6\n\tvmovdqu %%ymm6, %0", "xmm6"); return 1;    // no clear: the upper half survives
  // VZEROALL keeps no register: ymm7 loaded before it reads back zero after an upper-half insert
  case 7: CASE("all.insert", "vmovdqa %1, %%ymm7\n\tvzeroall\n\tvinsertf128 $1, %2, %%ymm7, %%ymm7\n\tvmovdqu %%ymm7, %0",
               "xmm0", "xmm7"); return 1;
  // A VEX memory operand needs no alignment: VINSERTF128 from B + 1
#ifdef __x86_64__
  case 8: { y256 r; __asm__ volatile("vmovdqa %1, %%ymm8\n\tvinsertf128 $1, %2, %%ymm8, %%ymm8\n\tvmovdqu %%ymm8, %0"
                                     : "=m"(r) : "m"(A), "m"(*(char (*)[16])((char *)B + 1)) : "xmm8"); line("insert.unaligned", r); } return 1;
#else
  case 8: return 1;
#endif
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
