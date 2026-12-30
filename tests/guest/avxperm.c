// AVX and AVX2 lane movement: the cross-lane permutes (VPERMD/Q/PS/PD, VPERM2F128/I128), broadcasts from registers and
// memory, 128-bit inserts and extracts, element inserts and extracts, the VEX-128 moves that zero the upper half, and the 256-bit
// non-temporal and unaligned loads and stores. Freestanding; build as the other guests with -mavx2.   avxperm [N]   (N: case N only)
typedef unsigned long u64;
typedef unsigned long greg;                       // a general register (32 bits in the 32-bit build)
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
static y256 A = {0x0706050403020100ul, 0x0f0e0d0c0b0a0908ul, 0x1716151413121110ul, 0x1f1e1d1c1b1a1918ul};
static y256 B = {0xa7a6a5a4a3a2a1a0ul, 0xafaeadacabaaa9a8ul, 0xb7b6b5b4b3b2b1b0ul, 0xbfbebdbcbbbab9b8ul};
// dword indices for VPERMD/VPERMPS: 7 0 5 2 3 6 1 4, with bits above the low three set in some
static y256 P = {0x0000000000000007ul, 0xfffffff2000000f5ul, 0x0000000600000003ul, 0x8000000400000001ul};
static unsigned char wide[64] __attribute__((aligned(32), nonstring)) = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!?";

// ymm0 = a, ymm1 = b, ymm2 = a; `code` leaves its result in ymm2, which is printed whole.
#define Y(name, a, b, code) { y256 r; __asm__ volatile("vmovdqu %1, %%ymm0\n\tvmovdqu %2, %%ymm1\n\tvmovdqu %1, %%ymm2\n\t" code \
  "\n\tvmovdqu %%ymm2, %0\n\tvzeroupper" : "=m"(r) : "m"(a), "m"(b) : "xmm0", "xmm1", "xmm2", "rax", "cc"); line(name, r); }
// ymm0 = a, ymm1 = b; `code` stores to %0 (32 bytes that start as 0xee) or leaves a value in rax, which goes to the last word.
#define S(name, a, b, code) { y256 r = {~0ul / 255 * 0xee, ~0ul / 255 * 0xee, ~0ul / 255 * 0xee, 0}; greg v; \
  __asm__ volatile("vmovdqu %3, %%ymm0\n\tvmovdqu %4, %%ymm1\n\txor %%eax, %%eax\n\t" code "\n\tvzeroupper" \
  : "=m"(r), "=&a"(v) : "m"(r), "m"(a), "m"(b) : "xmm0", "xmm1", "cc"); r[3] ^= v; line(name, r); }

static int permutes(unsigned n) {
  switch (n) {
  case 0: Y("vpermd", A, P, "vpermd %%ymm0, %%ymm1, %%ymm2"); return 1;
  case 1: Y("vpermps", B, P, "vpermps %%ymm0, %%ymm1, %%ymm2"); return 1;
  case 2: Y("vpermq", A, B, "vpermq $0x1b, %%ymm0, %%ymm2"); return 1;
  case 3: Y("vpermpd", A, B, "vpermpd $0x4e, %%ymm0, %%ymm2"); return 1;
  case 4: Y("vpermq.inplace", A, B, "vpermq $0xd8, %%ymm0, %%ymm0\n\tvmovdqa %%ymm0, %%ymm2"); return 1;
  case 5: Y("vperm2i128", A, B, "vperm2i128 $0x31, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 6: Y("vperm2i128.zero", A, B, "vperm2i128 $0x08, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 7: Y("vperm2f128.mem", A, B, "vperm2f128 $0x20, %2, %%ymm0, %%ymm2"); return 1;
  case 8: Y("vpermd.mem", A, P, "vpermd %1, %%ymm1, %%ymm2"); return 1;
  case 9: Y("vinserti128", A, B, "vinserti128 $0, %%xmm1, %%ymm0, %%ymm2"); return 1;
  case 10: Y("vinserti128.mem", A, B, "vinserti128 $1, %2, %%ymm0, %%ymm2"); return 1;
  case 11: Y("vextracti128", A, B, "vextracti128 $1, %%ymm0, %%xmm2"); return 1;
  case 12: S("vextracti128.store", A, B, "vextracti128 $1, %%ymm0, %0"); return 1;
  case 13: S("vextractf128.store", A, B, "vextractf128 $0, %%ymm1, %0"); return 1;
  default: return 0;
  }
}

static int broadcasts(unsigned n) {
  switch (n) {
  case 14: Y("vpbroadcastb", B, A, "vpbroadcastb %%xmm0, %%ymm2"); return 1;
  case 15: Y("vpbroadcastw.mem", A, B, "vpbroadcastw %2, %%ymm2"); return 1;
  case 16: Y("vpbroadcastd", B, A, "vpbroadcastd %%xmm0, %%ymm2"); return 1;
  case 17: Y("vpbroadcastq.mem", A, B, "vpbroadcastq %2, %%ymm2"); return 1;
  case 18: Y("vbroadcasti128", A, B, "vbroadcasti128 %2, %%ymm2"); return 1;
  case 19: Y("vbroadcastss.reg", B, A, "vbroadcastss %%xmm0, %%ymm2"); return 1;
  case 20: Y("vbroadcastsd.reg", B, A, "vbroadcastsd %%xmm0, %%ymm2"); return 1;
  case 21: Y("vex128.pbroadcastd", B, A, "vpbroadcastd %%xmm0, %%xmm2"); return 1;
  default: return 0;
  }
}

static int elements(unsigned n) {
  switch (n) {
  case 22: Y("vinsertps", A, B, "vinsertps $0x9c, %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 23: S("vextractps", A, B, "vextractps $3, %%xmm0, %%eax"); return 1;
#ifdef __x86_64__
  case 24: S("vpextrq", A, B, "vpextrq $1, %%xmm1, %%rax"); return 1;
#else
  case 24: return 1;
#endif
  case 25: S("vpextrb", A, B, "vpextrb $13, %%xmm1, %%eax"); return 1;
#ifdef __x86_64__
  case 26: Y("vpinsrq", A, B, "mov $0x1122334455667788, %%rax\n\tvpinsrq $1, %%rax, %%xmm0, %%xmm2"); return 1;
#else
  case 26: return 1;
#endif
  case 27: Y("vpinsrd.mem", A, B, "vpinsrd $2, %2, %%xmm0, %%xmm2"); return 1;
  case 28: Y("vpinsrw", A, B, "mov $0xbeef, %%eax\n\tvpinsrw $5, %%eax, %%xmm0, %%xmm2"); return 1;
  case 29: Y("vmovd.gpr", A, B, "mov $0x12345678, %%eax\n\tvmovd %%eax, %%xmm2"); return 1;
  case 30: Y("vmovq.reg", A, B, "vmovq %%xmm1, %%xmm2"); return 1;
  case 31: Y("vmovhps.mem", A, B, "vmovhps %2, %%xmm0, %%xmm2"); return 1;
  case 32: Y("vmovlpd.mem", A, B, "vmovlpd %2, %%xmm0, %%xmm2"); return 1;
  case 33: Y("vmovsd.mem", A, B, "vmovsd %2, %%xmm2"); return 1;
  case 34: S("vmovss.store", A, B, "vmovss %%xmm1, %0"); return 1;
  case 35: S("vmovhpd.store", A, B, "vmovhpd %%xmm1, %0"); return 1;
  default: return 0;
  }
}

static int memory(unsigned n) {
  switch (n) {
  case 36: Y("vmovntdqa", A, B, "vmovntdqa %2, %%ymm2"); return 1;
  case 37: S("vmovntdq", A, B, "vmovntdq %%ymm1, %0\n\tsfence"); return 1;
  case 38: S("vmovntps", A, B, "vmovntps %%ymm0, %0\n\tsfence"); return 1;
  case 39: Y("vlddqu", A, B, "vlddqu %2, %%ymm2"); return 1;
  case 40: { y256 r; __asm__ volatile("vmovdqu %1, %%ymm2\n\tvmovdqu %%ymm2, %0\n\tvzeroupper" : "=m"(r) : "m"(*(unsigned char (*)[32])(wide + 7)) : "xmm2");
             line("vmovdqu.unaligned", r); } return 1;
  case 41: { y256 r; __asm__ volatile("vmovdqu %1, %%ymm2\n\tvmovups %%ymm2, %0\n\tvzeroupper" : "=m"(*(unsigned char (*)[32])(wide + 29)) : "m"(A) : "xmm2");
             for (int i = 0; i < 4; i++) { r[i] = 0; for (int b = 7; b >= 0; b--) r[i] = r[i] << 8 | wide[25 + 8 * i + b]; } line("vmovups.store.unaligned", r); } return 1;
  default: return 0;
  }
}

static int run(unsigned n) { return n < 14 ? permutes(n) : n < 22 ? broadcasts(n) : n < 36 ? elements(n) : memory(n); }
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
