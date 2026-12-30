// Shift counts with upper bits set: a per-element or xmm count is the whole element
// or the whole low quadword, so a count whose low bits are small but whose upper bits are set is past the width (logical: 0; arithmetic:
// the sign). VPSLLVQ, VPSRLVQ, VPSLLVD, VPSRLVD, VPSRAVD with counts 0x0000003f00000000, 0x0000000100000001, 0x8000000000000002; PSLLQ,
// PSRLQ, PSRAD, PSLLD and PSRLW with an xmm count 0x0000000100000001; one case per line, the 128- or 256-bit result whole.
// Freestanding; build as the other guests with -mavx2.   vshiftx [N]
typedef unsigned long long u64;                      // 64 bits in the 32-bit build too (m32.py)
typedef u64 y256[4] __attribute__((aligned(32)));
static long system_call(long number, long first, long second, long third) {
  long result; __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[512]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, const y256 r, int quads) { at = 0; text(name); for (int q = 0; q < quads; q++) { text(" "); hex(r[q]); } text("\n"); system_call(1, 1, (long)out, at); }
static const y256 A = {0x80ff7f0102fe7e81ull, 0x8000ffff7fff0001ull, 0xfffffff0000000f1ull, 0x7fffffffffffffffull};
static const y256 QCOUNT = {0x0000003f00000000ull, 0x0000000100000001ull, 0x8000000000000002ull, 0x0000000000000003ull};
static const y256 DCOUNT = {0x0000000280000001ull, 0x00000003ffffffe1ull, 0x0000002000000001ull, 0x7fffffff00000004ull};
static const y256 XCOUNT = {0x0000000100000001ull, 0, 0, 0};
#define V(name, count, code) { y256 r; __asm__ volatile("vmovdqa %1, %%ymm0\n\tvmovdqa %2, %%ymm1\n\t" code "\n\tvmovdqa %%ymm2, %0\n\tvzeroupper" \
  : "=m"(r) : "m"(A), "m"(count) : "xmm0", "xmm1", "xmm2"); line(name, r, 4); }
#define X(name, code) { y256 r = {0, 0, 0, 0}; __asm__ volatile("movdqa %1, %%xmm2\n\tmovdqa %2, %%xmm1\n\t" code "\n\tmovdqa %%xmm2, %0" \
  : "=m"(*(u64 (*)[2])r) : "m"(*(const u64 (*)[2])A), "m"(*(const u64 (*)[2])XCOUNT) : "xmm1", "xmm2"); line(name, r, 2); }
static int run(unsigned n) {
  switch (n) {
  case 0: V("vpsllvq", QCOUNT, "vpsllvq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 1: V("vpsrlvq", QCOUNT, "vpsrlvq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 2: V("vpsllvd", DCOUNT, "vpsllvd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 3: V("vpsrlvd", DCOUNT, "vpsrlvd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 4: V("vpsravd", DCOUNT, "vpsravd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 5: X("psllq", "psllq %%xmm1, %%xmm2"); return 1;
  case 6: X("psrlq", "psrlq %%xmm1, %%xmm2"); return 1;
  case 7: X("psrad", "psrad %%xmm1, %%xmm2"); return 1;
  case 8: X("pslld", "pslld %%xmm1, %%xmm2"); return 1;
  case 9: X("psrlw", "psrlw %%xmm1, %%xmm2"); return 1;
  }
  return 0;
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
