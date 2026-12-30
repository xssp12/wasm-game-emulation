// AVX2 integer: the 256-bit integer operations, each on ymm registers loaded from fixed data (bytes and words of both
// signs, saturating values, shift counts at and past the element width), printing the 256-bit result or a mask or flags.
// Freestanding; build as the other guests with -mavx2.   avxint [N]   (N: case N only)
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
static y256 IA = {0x80ff7f0102fe7e81ul, 0x8000ffff7fff0001ul, 0x00000001fffffff0ul, 0x7fffffffffffffffull};
static y256 IB = {0x7f017f8003fd0281ul, 0x7fff00018000ffffull, 0x80000000fffffffful, 0x8000000000000001ul};
// per-element shift counts: dwords 0, 1, 31, 32, 33, 255, 4, 16 | qwords 0, 63, 64, 1
static y256 SD = {0x0000000100000000ul, 0x000000200000001ful, 0x000000ff00000021ul, 0x0000001000000004ul};
static y256 SQ = {0x0000000000000000ul, 0x000000000000003ful, 0x0000000000000040ul, 0x0000000000000001ul};
// a byte shuffle control: indices, some with the high bit set (zero)
static y256 SB = {0x0f0e0d0c80030201ul, 0x0001020304058007ul, 0x0102030405060708ul, 0x8f0e0d0c0b0a0900ul};

// ymm0 = a, ymm1 = b, ymm2 = a; `code` leaves its result in ymm2, which is printed whole.
#define Y(name, a, b, code) { y256 r; __asm__ volatile("vmovdqu %1, %%ymm0\n\tvmovdqu %2, %%ymm1\n\tvmovdqu %1, %%ymm2\n\t" code \
  "\n\tvmovdqu %%ymm2, %0\n\tvzeroupper" : "=m"(r) : "m"(a), "m"(b) : "xmm0", "xmm1", "xmm2"); line(name, r); }
// ymm0 = a, ymm1 = b; `code` leaves a 64-bit result in rax (a mask or flags), printed as the first word.
#define R(name, a, b, code) { y256 r = {0, 0, 0, 0}; greg v; __asm__ volatile("vmovdqu %2, %%ymm0\n\tvmovdqu %3, %%ymm1\n\txor %%eax, %%eax\n\t" \
  code "\n\tvzeroupper" : "=&a"(v), "=m"(r) : "m"(a), "m"(b) : "xmm0", "xmm1", "cc"); r[0] = v; line(name, r); }

static int arithmetic(unsigned n) {
  switch (n) {
  case 0: Y("vpaddb", IA, IB, "vpaddb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 1: Y("vpaddw", IA, IB, "vpaddw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 2: Y("vpaddd", IA, IB, "vpaddd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 3: Y("vpaddq", IA, IB, "vpaddq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 4: Y("vpsubsb", IA, IB, "vpsubsb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 5: Y("vpaddusw", IA, IB, "vpaddusw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 6: Y("vpsubusb", IA, IB, "vpsubusb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 7: Y("vpmullw", IA, IB, "vpmullw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 8: Y("vpmulld", IA, IB, "vpmulld %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 9: Y("vpmuludq", IA, IB, "vpmuludq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 10: Y("vpmuldq", IA, IB, "vpmuldq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 11: Y("vpmulhw", IA, IB, "vpmulhw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 12: Y("vpmulhuw", IA, IB, "vpmulhuw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 13: Y("vpmulhrsw", IA, IB, "vpmulhrsw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 14: Y("vpmaddwd", IA, IB, "vpmaddwd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 15: Y("vpmaddubsw", IA, IB, "vpmaddubsw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 16: Y("vpsadbw", IA, IB, "vpsadbw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 17: Y("vpavgb", IA, IB, "vpavgb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 18: Y("vpminsd", IA, IB, "vpminsd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 19: Y("vpmaxub", IA, IB, "vpmaxub %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 20: Y("vpminuw", IA, IB, "vpminuw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 21: Y("vpmaxsb", IA, IB, "vpmaxsb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 22: Y("vpabsb", IA, IB, "vpabsb %%ymm0, %%ymm2"); return 1;
  case 23: Y("vpabsd", IA, IB, "vpabsd %%ymm0, %%ymm2"); return 1;
  case 24: Y("vpsignw", IA, IB, "vpsignw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 25: Y("vpcmpeqb", IA, IB, "vpcmpeqb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 26: Y("vpcmpgtw", IA, IB, "vpcmpgtw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 27: Y("vpcmpeqq", IA, IA, "vpcmpeqq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 28: Y("vpcmpgtq", IA, IB, "vpcmpgtq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 29: Y("vpand", IA, IB, "vpand %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 30: Y("vpandn", IA, IB, "vpandn %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 31: Y("vpor", IA, IB, "vpor %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 32: Y("vpxor", IA, IB, "vpxor %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 33: Y("vphaddd", IA, IB, "vphaddd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 34: Y("vphsubsw", IA, IB, "vphsubsw %%ymm1, %%ymm0, %%ymm2"); return 1;
  default: return 0;
  }
}

static int shifts(unsigned n) {
  switch (n) {
  case 35: Y("vpsllw.imm", IA, IB, "vpsllw $3, %%ymm0, %%ymm2"); return 1;
  case 36: Y("vpsrld.imm", IA, IB, "vpsrld $31, %%ymm0, %%ymm2"); return 1;
  case 37: Y("vpsraw.imm", IA, IB, "vpsraw $20, %%ymm0, %%ymm2"); return 1;
  case 38: Y("vpsrlq.imm64", IA, IB, "vpsrlq $64, %%ymm0, %%ymm2"); return 1;
  case 39: Y("vpsllq.xmm", IA, SQ, "vpsllq %%xmm1, %%ymm0, %%ymm2"); return 1;     // the count from the low quadword (0)
  case 40: Y("vpsrad.xmm", IA, SD, "vpsrad %%xmm1, %%ymm0, %%ymm2"); return 1;     // count 0x100000000: past 31
  case 41: Y("vpsllvd", IA, SD, "vpsllvd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 42: Y("vpsrlvd", IA, SD, "vpsrlvd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 43: Y("vpsravd", IA, SD, "vpsravd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 44: Y("vpsllvq", IA, SQ, "vpsllvq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 45: Y("vpsrlvq", IA, SQ, "vpsrlvq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 46: Y("vpslldq", IA, IB, "vpslldq $5, %%ymm0, %%ymm2"); return 1;
  case 47: Y("vpsrldq", IA, IB, "vpsrldq $11, %%ymm0, %%ymm2"); return 1;
  case 48: Y("vpalignr", IA, IB, "vpalignr $7, %%ymm1, %%ymm0, %%ymm2"); return 1;
  default: return 0;
  }
}

static int arrangement(unsigned n) {
  switch (n) {
  case 49: Y("vpshufb", IA, SB, "vpshufb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 50: Y("vpshufd", IA, IB, "vpshufd $0x1b, %%ymm0, %%ymm2"); return 1;
  case 51: Y("vpshufhw", IA, IB, "vpshufhw $0x4e, %%ymm0, %%ymm2"); return 1;
  case 52: Y("vpshuflw", IA, IB, "vpshuflw $0xb1, %%ymm0, %%ymm2"); return 1;
  case 53: Y("vpunpcklbw", IA, IB, "vpunpcklbw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 54: Y("vpunpckhwd", IA, IB, "vpunpckhwd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 55: Y("vpunpckldq", IA, IB, "vpunpckldq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 56: Y("vpunpckhqdq", IA, IB, "vpunpckhqdq %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 57: Y("vpacksswb", IA, IB, "vpacksswb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 58: Y("vpackuswb", IA, IB, "vpackuswb %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 59: Y("vpackssdw", IA, IB, "vpackssdw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 60: Y("vpackusdw", IA, IB, "vpackusdw %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 61: Y("vpmovsxbw", IA, IB, "vpmovsxbw %%xmm0, %%ymm2"); return 1;
  case 62: Y("vpmovzxwd", IA, IB, "vpmovzxwd %%xmm0, %%ymm2"); return 1;
  case 63: Y("vpmovsxdq", IA, IB, "vpmovsxdq %%xmm0, %%ymm2"); return 1;
  case 64: Y("vpmovzxbq", IA, IB, "vpmovzxbq %%xmm0, %%ymm2"); return 1;
  case 65: Y("vpmovsxbd.mem", IA, IB, "vpmovsxbd %2, %%ymm2"); return 1;
  case 66: Y("vpblendw", IA, IB, "vpblendw $0x96, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 67: Y("vpblendd", IA, IB, "vpblendd $0x5a, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 68: Y("vpblendvb", IA, IB, "vpblendvb %%ymm0, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 69: R("vpmovmskb", IA, IB, "vpmovmskb %%ymm0, %%eax"); return 1;
  case 70: R("vptest", IA, IB, "vptest %%ymm1, %%ymm0\n\tsetz %%al\n\tsetc %%ah"); return 1;
  case 71: R("vptest.self", IA, IA, "vptest %%ymm1, %%ymm0\n\tsetz %%al\n\tsetc %%ah"); return 1;
  case 72: Y("vex128.paddd", IA, IB, "vpaddd %%xmm1, %%xmm0, %%xmm2"); return 1;     // the upper half becomes zero
  case 73: Y("vex128.pshufb", IA, SB, "vpshufb %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 74: Y("vpaddq.mem", IA, IB, "vpaddq %2, %%ymm0, %%ymm2"); return 1;
  default: return 0;
  }
}

static int run(unsigned n) { return n < 35 ? arithmetic(n) : n < 49 ? shifts(n) : arrangement(n); }
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
