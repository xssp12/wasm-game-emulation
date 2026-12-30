// AVX floating point: the 256-bit packed float and double operations and the VEX-128 forms that zero the upper half.
// Each case runs one instruction on ymm registers loaded from fixed data (signed zeros, a NaN with a payload, large and tiny values) and
// prints the 256-bit result, or a mask or flags where the instruction gives those. Freestanding; build as the other guests with -mavx.
//   avxfp [N]   (N: case N only)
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
// floats: 1.5 -2.25 3 100 0.1 -0 7 1e10 | 0.5 4 -3 0.25 0.3 0 NaN(payload 1) -1e-10
static y256 FA = {0xc01000003fc00000ul, 0x42c8000040400000ul, 0x800000003dcccccdul, 0x501502f940e00000ul};
static y256 FB = {0x408000003f000000ul, 0x3e800000c0400000ul, 0x000000003e99999aul, 0xaedbe6ff7fc00001ul};
// doubles: 1.5 -2.25 1e300 -0 | 0.25 4 1e10 NaN(payload 1)
static y256 DA = {0x3ff8000000000000ul, 0xc002000000000000ul, 0x7e37e43c8800759cul, 0x8000000000000000ul};
static y256 DB = {0x3fd0000000000000ul, 0x4010000000000000ul, 0x4202a05f20000000ul, 0x7ff8000000000001ul};
// 32-bit integers for the conversions
static y256 IA = {0x00000001fffffff0ul, 0x7fffffff80000000ul, 0x0000000300000064ul, 0xfffffffe00000007ul};

// ymm0 = a, ymm1 = b, ymm2 = a; `code` leaves its result in ymm2, which is printed whole (a VEX-128 form must zero its upper half).
#define Y(name, a, b, code) { y256 r; __asm__ volatile("vmovdqu %1, %%ymm0\n\tvmovdqu %2, %%ymm1\n\tvmovdqu %1, %%ymm2\n\t" code \
  "\n\tvmovdqu %%ymm2, %0\n\tvzeroupper" : "=m"(r) : "m"(a), "m"(b) : "xmm0", "xmm1", "xmm2"); line(name, r); }
// ymm0 = a, ymm1 = b; `code` leaves a 64-bit result in rax (a mask or flags), printed as the first word.
#define R(name, a, b, code) { y256 r = {0, 0, 0, 0}; greg v; __asm__ volatile("vmovdqu %2, %%ymm0\n\tvmovdqu %3, %%ymm1\n\txor %%eax, %%eax\n\t" \
  code "\n\tvzeroupper" : "=&a"(v), "=m"(r) : "m"(a), "m"(b) : "xmm0", "xmm1", "cc"); r[0] = v; line(name, r); }

static int arithmetic(unsigned n) {
  switch (n) {
  case 0: Y("vaddps", FA, FB, "vaddps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 1: Y("vsubps", FA, FB, "vsubps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 2: Y("vmulps", FA, FB, "vmulps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 3: Y("vdivps", FA, FB, "vdivps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 4: Y("vaddpd", DA, DB, "vaddpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 5: Y("vsubpd", DA, DB, "vsubpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 6: Y("vmulpd", DA, DB, "vmulpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 7: Y("vdivpd", DA, DB, "vdivpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 8: Y("vsqrtps", FA, FB, "vsqrtps %%ymm0, %%ymm2"); return 1;
  case 9: Y("vsqrtpd", DA, DB, "vsqrtpd %%ymm0, %%ymm2"); return 1;
  case 10: Y("vmaxps", FA, FB, "vmaxps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 11: Y("vminps", FA, FB, "vminps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 12: Y("vmaxpd", DA, DB, "vmaxpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 13: Y("vminpd", DA, DB, "vminpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 14: Y("vandps", FA, FB, "vandps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 15: Y("vorpd", DA, DB, "vorpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 16: Y("vxorps", FA, FB, "vxorps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 17: Y("vandnpd", DA, DB, "vandnpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 18: Y("vcmpps.lt", FA, FB, "vcmpps $1, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 19: Y("vcmpps.unord", FA, FB, "vcmpps $3, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 20: Y("vcmppd.gt", DA, DB, "vcmppd $0x0e, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 21: Y("vcmpps.neq_us", FA, FB, "vcmpps $0x14, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 22: Y("vcmppd.true", DA, DB, "vcmppd $0x0f, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 23: Y("vcmpps.ge_oq", FA, FB, "vcmpps $0x1d, %%ymm1, %%ymm0, %%ymm2"); return 1;
  default: return 0;
  }
}

static int arrangement(unsigned n) {
  switch (n) {
  case 24: Y("vblendps", FA, FB, "vblendps $0xa5, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 25: Y("vblendvpd", DA, DB, "vblendvpd %%ymm0, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 26: Y("vhaddps", FA, FB, "vhaddps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 27: Y("vhsubpd", DA, DB, "vhsubpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 28: Y("vaddsubps", FA, FB, "vaddsubps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 29: Y("vroundps.floor", FA, FB, "vroundps $1, %%ymm0, %%ymm2"); return 1;
  case 30: Y("vroundpd.trunc", DA, DB, "vroundpd $3, %%ymm0, %%ymm2"); return 1;
  case 31: Y("vdpps", FA, FB, "vdpps $0xf1, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 32: Y("vshufps", FA, FB, "vshufps $0x1b, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 33: Y("vshufpd", DA, DB, "vshufpd $0x5, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 34: Y("vunpcklpd", DA, DB, "vunpcklpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 35: Y("vunpckhps", FA, FB, "vunpckhps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 36: Y("vmovddup", DA, DB, "vmovddup %%ymm0, %%ymm2"); return 1;
  case 37: Y("vmovshdup", FA, FB, "vmovshdup %%ymm0, %%ymm2"); return 1;
  case 38: Y("vmovsldup", FA, FB, "vmovsldup %%ymm0, %%ymm2"); return 1;
  case 39: Y("vpermilps.imm", FA, FB, "vpermilps $0x1b, %%ymm0, %%ymm2"); return 1;
  case 40: Y("vpermilpd.var", DA, IA, "vpermilpd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 41: Y("vpermilps.var", FA, IA, "vpermilps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 42: Y("vcvtps2pd", FA, FB, "vcvtps2pd %%xmm0, %%ymm2"); return 1;
  case 43: Y("vcvtpd2ps", DA, DB, "vcvtpd2ps %%ymm0, %%xmm2"); return 1;
  case 44: Y("vcvtdq2ps", IA, FB, "vcvtdq2ps %%ymm0, %%ymm2"); return 1;
  case 45: Y("vcvttps2dq", FA, FB, "vcvttps2dq %%ymm0, %%ymm2"); return 1;
  case 46: Y("vcvtps2dq", FA, FB, "vcvtps2dq %%ymm0, %%ymm2"); return 1;
  case 47: Y("vcvtdq2pd", IA, FB, "vcvtdq2pd %%xmm0, %%ymm2"); return 1;
  case 48: Y("vcvttpd2dq", DA, DB, "vcvttpd2dq %%ymm0, %%xmm2"); return 1;
  case 49: R("vmovmskps", FA, FB, "vmovmskps %%ymm0, %%eax"); return 1;
  case 50: R("vmovmskpd", DA, DB, "vmovmskpd %%ymm0, %%eax"); return 1;
  case 51: R("vtestps", FA, FB, "vtestps %%ymm1, %%ymm0\n\tsetz %%al\n\tsetc %%ah"); return 1;
  case 52: R("vtestpd", DA, DA, "vtestpd %%ymm1, %%ymm0\n\tsetz %%al\n\tsetc %%ah"); return 1;
  default: return 0;
  }
}

static int lanes(unsigned n) {
  switch (n) {
  // VEX-128 forms: the upper half of the destination becomes zero (ymm2 starts as the whole of a)
  case 53: Y("vex128.addps", FA, FB, "vaddps %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 54: Y("vex128.movss", FA, FB, "vmovss %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 55: Y("vex128.movaps.load", FA, FB, "vmovaps %2, %%xmm2"); return 1;
  case 56: Y("vex128.sqrtsd", DA, DB, "vsqrtsd %%xmm1, %%xmm0, %%xmm2"); return 1;
#ifdef __x86_64__
  case 57: Y("vex128.cvtsi2sd", DA, DB, "mov $-7, %%rax\n\tvcvtsi2sdq %%rax, %%xmm0, %%xmm2"); return 1;
#else
  case 57: return 1;
#endif
  case 58: Y("vex128.extractf128", FA, FB, "vextractf128 $1, %%ymm0, %%xmm2"); return 1;
  case 59: Y("vbroadcastss", FA, FB, "vbroadcastss %2, %%ymm2"); return 1;
  case 60: Y("vbroadcastsd", DA, DB, "vbroadcastsd %2, %%ymm2"); return 1;
  case 61: Y("vbroadcastf128", FA, FB, "vbroadcastf128 %2, %%ymm2"); return 1;
  case 62: Y("vinsertf128", FA, FB, "vinsertf128 $1, %%xmm1, %%ymm0, %%ymm2"); return 1;
  case 63: Y("vperm2f128", FA, FB, "vperm2f128 $0x21, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 64: Y("vperm2f128.zero", FA, FB, "vperm2f128 $0x83, %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 65: Y("vaddps.mem", FA, FB, "vaddps %2, %%ymm0, %%ymm2"); return 1;
  case 66: Y("vmovaps.reg", FA, FB, "vmovaps %%ymm0, %%ymm2"); return 1;
  // VEX scalar conversions with distinct sources: the low element from the second source, the rest from the first
  case 67: Y("vex128.cvtss2sd", DA, FB, "vcvtss2sd %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 68: Y("vex128.cvtsd2ss", FA, DB, "vcvtsd2ss %%xmm1, %%xmm0, %%xmm2"); return 1;
  default: return 0;
  }
}

static int run(unsigned n) { return n < 24 ? arithmetic(n) : n < 53 ? arrangement(n) : lanes(n); }
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
