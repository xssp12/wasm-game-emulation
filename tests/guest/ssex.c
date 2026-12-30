// SSE3, SSSE3, SSE4.1 and SSE4.2: one case per instruction on fixed 128-bit inputs, each printed as
// two 64-bit halves (or a scalar). Each case is its own function, so a refused instruction names its case. Freestanding; build as the other
// guests but with -msse4.2.   ssex [N]   (N: run case N only)
typedef unsigned long u64;
typedef long long v2di __attribute__((vector_size(16)));
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, v2di v) { at = 0; text(name); text(" "); hex((u64)v[0]); text(" "); hex((u64)v[1]); text("\n"); system_call(1, 1, (long)out, at); }
static void scalar(const char *name, u64 v) { at = 0; text(name); text(" "); hex(v); text("\n"); system_call(1, 1, (long)out, at); }

static const v2di A = {0x0123456789abcdefll, (long long)0xfedcba9876543210ull}, B = {0x1122334455667788ll, (long long)0x8877665544332211ull};
static const v2di F = {0x3ff8000040490fdbll, 0x40000000bf800000ll};       // floats: 3.1415927, 1.9375 (as bits) .. mixed lanes
static const v2di D = {0x400921fb54442d18ll, (long long)0xc005bf0a8b145769ull}; // doubles: pi, -e

#define OP2(name, insn) static void name(void) { v2di x = A, y = B; __asm__ volatile(insn " %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP2F(name, insn) static void name(void) { v2di x = F, y = A; __asm__ volatile(insn " %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP2D(name, insn) static void name(void) { v2di x = D, y = F; __asm__ volatile(insn " %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP2I(name, insn, imm) static void name(void) { v2di x = A, y = B; __asm__ volatile(insn " $" #imm ", %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP2FI(name, insn, imm) static void name(void) { v2di x = F, y = D; __asm__ volatile(insn " $" #imm ", %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
// SSE3
OP2F(addsubps, "addsubps") OP2D(addsubpd, "addsubpd") OP2F(haddps, "haddps") OP2D(haddpd, "haddpd") OP2F(hsubps, "hsubps")
OP2(movddup, "movddup") OP2(movshdup, "movshdup") OP2(movsldup, "movsldup")
// SSSE3
OP2(pshufb, "pshufb") OP2I(palignr, "palignr", 5) OP2(phaddw, "phaddw") OP2(phaddd, "phaddd") OP2(phsubw, "phsubw") OP2(pmaddubsw, "pmaddubsw")
OP2(pmulhrsw, "pmulhrsw") OP2(pabsb, "pabsb") OP2(pabsw, "pabsw") OP2(pabsd, "pabsd") OP2(psignb, "psignb") OP2(psignw, "psignw") OP2(psignd, "psignd")
// SSE4.1
OP2I(pblendw, "pblendw", 0xa5) OP2(pminsb, "pminsb") OP2(pminsd, "pminsd") OP2(pminuw, "pminuw") OP2(pminud, "pminud") OP2(pmaxsb, "pmaxsb")
OP2(pmaxsd, "pmaxsd") OP2(pmaxuw, "pmaxuw") OP2(pmaxud, "pmaxud") OP2(pmulld, "pmulld") OP2(pmuldq, "pmuldq") OP2(pcmpeqq, "pcmpeqq")
OP2(packusdw, "packusdw") OP2(pmovzxbw, "pmovzxbw") OP2(pmovsxbw, "pmovsxbw") OP2(pmovzxdq, "pmovzxdq") OP2(pmovsxwd, "pmovsxwd")
OP2(packuswb, "packuswb") OP2(pmovzxbd, "pmovzxbd") OP2(pmovsxbq, "pmovsxbq") OP2(pmovzxwq, "pmovzxwq") OP2(pmovsxdq, "pmovsxdq")
OP2FI(roundps, "roundps", 1) OP2FI(roundpd, "roundpd", 2) OP2FI(blendps, "blendps", 5) OP2FI(blendpd, "blendpd", 2) OP2FI(insertps, "insertps", 0x51)
OP2FI(dpps, "dpps", 0xf1)
OP2FI(insertps90, "insertps", 0x90) OP2FI(insertps30, "insertps", 0x30)   /* source and destination lanes differ */
static void pblendvb(void) { v2di x = A, y = B; register v2di m __asm__("xmm0") = (v2di){(long long)0xff00ff0080000000ull, 0x00ff00ff7fffffffll}; __asm__ volatile("pblendvb %%xmm0, %1, %0" : "+x"(x) : "x"(y), "x"(m)); line("pblendvb", x); }
static void ptest(void) { v2di x = A, y = B; u64 z, c; __asm__ volatile("ptest %2, %3\n\tsetz %b0\n\tsetc %b1" : "=r"(z), "=r"(c) : "x"(y), "x"(x)); scalar("ptest", (z & 1) << 4 | (c & 1)); }
static void pextrd(void) { v2di x = A; u64 r; __asm__ volatile("pextrd $3, %1, %k0" : "=r"(r) : "x"(x)); scalar("pextrd", r & 0xffffffff); }
static void pinsrq(void) { v2di x = A; u64 v = 0x5555aaaa5555aaaaull; __asm__ volatile("pinsrq $1, %1, %0" : "+x"(x) : "r"(v)); line("pinsrq", x); }
static void phminposuw(void) { v2di x = A, r; __asm__ volatile("phminposuw %1, %0" : "=x"(r) : "x"(x)); line("phminposuw", r); }
// SSE4.2
OP2(pcmpgtq, "pcmpgtq")
static void crc32(void) { u64 c = 0xffffffff, v = 0x0123456789abcdefull; __asm__ volatile("crc32q %1, %0\n\tcrc32b %b1, %0" : "+r"(c) : "r"(v)); scalar("crc32", c); }
static void pcmpistri(void) { v2di x = A, y = B; u64 i; __asm__ volatile("pcmpistri $0x0c, %2, %1\n\tmovl %%ecx, %k0" : "=r"(i) : "x"(x), "x"(y) : "rcx", "cc"); scalar("pcmpistri", i); }

// The rest of SSE3/SSSE3/SSE4.1 and edge cases: halfway values for the rounding modes (and MXCSR round-down for the
// rounding-control path), saturation, ties and zero signs, and the memory forms.
static const v2di H = {(long long)0xc020000040200000ull, (long long)0xbf0000003fc00000ull};   // floats 2.5, -2.5, 1.5, -0.5
static const v2di HD = {0x4004000000000000ll, (long long)0xbfe0000000000000ull};              // doubles 2.5, -0.5
static const v2di W8 = {0x7fff000080008000ll, (long long)0x8000ffff00001234ull};              // words with 0x8000 and zeros
static const v2di U8 = {-1ll, -1ll}, S7 = {0x7f7f7f7f7f7f7f7fll, 0x7f7f7f7f7f7f7f7fll};
static const v2di TIE = {0x0003000500030009ll, 0x0007000300080004ll};                         // minimum 3 at words 1, 3 and 6
static v2di aligned16 __attribute__((aligned(16))) = {0x0123456789abcdefll, (long long)0xfedcba9876543210ull};
static unsigned char unaligned[33] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24};
#define OP2V(name, insn, a, b) static void name(void) { v2di x = a, y = b; __asm__ volatile(insn " %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP2VI(name, insn, imm, a, b) static void name(void) { v2di x = a, y = b; __asm__ volatile(insn " $" #imm ", %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define MXCSR_DOWN(name, body) static void name(void) { unsigned old, down; __asm__ volatile("stmxcsr %0" : "=m"(old)); down = (old & ~0x6000u) | 0x2000u; \
  v2di x = H, y = H; __asm__ volatile("ldmxcsr %2\n\t" body "\n\tldmxcsr %3" : "+x"(x) : "x"(y), "m"(down), "m"(old)); line(#name, x); }
OP2VI(roundps_h0, "roundps", 0, H, H) OP2VI(roundps_h1, "roundps", 1, H, H) OP2VI(roundps_h2, "roundps", 2, H, H) OP2VI(roundps_h3, "roundps", 3, H, H)
OP2VI(roundps_h4, "roundps", 4, H, H) OP2VI(roundpd_h0, "roundpd", 0, HD, HD) OP2VI(roundpd_h3, "roundpd", 3, HD, HD)
OP2VI(roundss_h1, "roundss", 1, A, H) OP2VI(roundsd_h2, "roundsd", 2, A, HD)
MXCSR_DOWN(roundps_down, "roundps $4, %1, %0") MXCSR_DOWN(cvtps2dq_down, "cvtps2dq %1, %0")
OP2V(pmulhrsw_min, "pmulhrsw", W8, W8) OP2V(psignw_zero, "psignw", A, W8) OP2V(psignb_zero, "psignb", A, W8) OP2V(pmaddubsw_sat, "pmaddubsw", U8, S7)
static void phminposuw_tie(void) { v2di x = TIE, r; __asm__ volatile("phminposuw %1, %0" : "=x"(r) : "x"(x)); line("phminposuw_tie", r); }
OP2V(phaddsw, "phaddsw", W8, A) OP2V(phsubsw, "phsubsw", W8, A) OP2V(phsubd, "phsubd", A, B) OP2V(hsubpd, "hsubpd", D, HD)
static void blendvps(void) { v2di x = A, y = B; register v2di m __asm__("xmm0") = (v2di){(long long)0x8000000000000000ull, 0x0000000080000000ll}; __asm__ volatile("blendvps %%xmm0, %1, %0" : "+x"(x) : "x"(y), "x"(m)); line("blendvps", x); }
static void blendvpd(void) { v2di x = A, y = B; register v2di m __asm__("xmm0") = (v2di){0, (long long)0x8000000000000000ull}; __asm__ volatile("blendvpd %%xmm0, %1, %0" : "+x"(x) : "x"(y), "x"(m)); line("blendvpd", x); }
OP2VI(dppd31, "dppd", 0x31, D, HD) OP2VI(dpps71, "dpps", 0x71, F, H) OP2VI(dpps5a, "dpps", 0x5a, F, H) OP2VI(mpsadbw5, "mpsadbw", 5, A, B) OP2VI(mpsadbw2, "mpsadbw", 2, A, B)
static void extractps(void) { v2di x = F; u64 r; __asm__ volatile("extractps $2, %1, %k0" : "=r"(r) : "x"(x)); scalar("extractps", r & 0xffffffff); }
static void pextrb(void) { v2di x = A; u64 r; __asm__ volatile("pextrb $13, %1, %k0" : "=r"(r) : "x"(x)); scalar("pextrb", r); }
static void pinsrb(void) { v2di x = A; u64 v = 0x5a; __asm__ volatile("pinsrb $11, %k1, %0" : "+x"(x) : "r"(v)); line("pinsrb", x); }
static void pinsrd(void) { v2di x = A; u64 v = 0x5a5aa5a5; __asm__ volatile("pinsrd $2, %k1, %0" : "+x"(x) : "r"(v)); line("pinsrd", x); }
static void ptest_zf(void) { v2di x = A, y = (v2di){0, 0}; u64 z, c; __asm__ volatile("ptest %2, %3\n\tsetz %b0\n\tsetc %b1" : "=r"(z), "=r"(c) : "x"(y), "x"(x)); scalar("ptest_zf", (z & 1) << 4 | (c & 1)); }
static void ptest_cf(void) { v2di x = A, y = (v2di){0x0103000000000001ll, 0}; u64 z, c; __asm__ volatile("ptest %2, %3\n\tsetz %b0\n\tsetc %b1" : "=r"(z), "=r"(c) : "x"(y), "x"(x)); scalar("ptest_cf", (z & 1) << 4 | (c & 1)); }
static void lddqu(void) { v2di x; __asm__ volatile("lddqu %1, %0" : "=x"(x) : "m"(*(char (*)[16])(unaligned + 3))); line("lddqu", x); }
static void movntdqa(void) { v2di x; __asm__ volatile("movntdqa %1, %0" : "=x"(x) : "m"(aligned16)); line("movntdqa", x); }
static void pshufb_mem(void) { v2di x = A; __asm__ volatile("pshufb %1, %0" : "+x"(x) : "m"(aligned16)); line("pshufb_mem", x); }   /* legacy SSE m128: aligned */
static void mxcsr_rt(void) { unsigned old, set, got; __asm__ volatile("stmxcsr %0" : "=m"(old)); set = old | 0x6000u;   /* LDMXCSR then STMXCSR in one unit */
  __asm__ volatile("ldmxcsr %1\n\tstmxcsr %0\n\tldmxcsr %2" : "=m"(got) : "m"(set), "m"(old)); scalar("mxcsr_rt", got & 0xffc0); }   /* control bits only: the emulator keeps no exception flags */

// The cases by number. A switch, not a table of function pointers: nothing relocates data in this static PIE.
static int run(unsigned n) {
  switch (n) {
  case 0: addsubps(); return 1;
  case 1: addsubpd(); return 1;
  case 2: haddps(); return 1;
  case 3: haddpd(); return 1;
  case 4: hsubps(); return 1;
  case 5: movddup(); return 1;
  case 6: movshdup(); return 1;
  case 7: movsldup(); return 1;
  case 8: pshufb(); return 1;
  case 9: palignr(); return 1;
  case 10: phaddw(); return 1;
  case 11: phaddd(); return 1;
  case 12: phsubw(); return 1;
  case 13: pmaddubsw(); return 1;
  case 14: pmulhrsw(); return 1;
  case 15: pabsb(); return 1;
  case 16: pabsw(); return 1;
  case 17: pabsd(); return 1;
  case 18: psignb(); return 1;
  case 19: psignw(); return 1;
  case 20: psignd(); return 1;
  case 21: pblendw(); return 1;
  case 22: pminsb(); return 1;
  case 23: pminsd(); return 1;
  case 24: pminuw(); return 1;
  case 25: pminud(); return 1;
  case 26: pmaxsb(); return 1;
  case 27: pmaxsd(); return 1;
  case 28: pmaxuw(); return 1;
  case 29: pmaxud(); return 1;
  case 30: pmulld(); return 1;
  case 31: pmuldq(); return 1;
  case 32: pcmpeqq(); return 1;
  case 33: packusdw(); return 1;
  case 34: pmovzxbw(); return 1;
  case 35: pmovsxbw(); return 1;
  case 36: pmovzxdq(); return 1;
  case 37: pmovsxwd(); return 1;
  case 38: roundps(); return 1;
  case 39: roundpd(); return 1;
  case 40: blendps(); return 1;
  case 41: blendpd(); return 1;
  case 42: insertps(); return 1;
  case 43: dpps(); return 1;
  case 44: pblendvb(); return 1;
  case 45: ptest(); return 1;
  case 46: pextrd(); return 1;
#ifdef __x86_64__
  case 47: pinsrq(); return 1;
#else
  case 47: return 1;
#endif
  case 48: phminposuw(); return 1;
  case 49: pcmpgtq(); return 1;
#ifdef __x86_64__
  case 50: crc32(); return 1;
#else
  case 50: return 1;
#endif
  case 51: pcmpistri(); return 1;
  case 52: packuswb(); return 1;
  case 53: pmovzxbd(); return 1;
  case 54: pmovsxbq(); return 1;
  case 55: pmovzxwq(); return 1;
  case 56: pmovsxdq(); return 1;
  case 57: insertps90(); return 1;
  case 58: insertps30(); return 1;
  case 59: roundps_h0(); return 1;
  case 60: roundps_h1(); return 1;
  case 61: roundps_h2(); return 1;
  case 62: roundps_h3(); return 1;
  case 63: roundps_h4(); return 1;
  case 64: roundpd_h0(); return 1;
  case 65: roundpd_h3(); return 1;
  case 66: roundss_h1(); return 1;
  case 67: roundsd_h2(); return 1;
  case 68: roundps_down(); return 1;
  case 69: cvtps2dq_down(); return 1;
  case 70: pmulhrsw_min(); return 1;
  case 71: psignw_zero(); return 1;
  case 72: psignb_zero(); return 1;
  case 73: pmaddubsw_sat(); return 1;
  case 74: phminposuw_tie(); return 1;
  case 75: phaddsw(); return 1;
  case 76: phsubsw(); return 1;
  case 77: phsubd(); return 1;
  case 78: hsubpd(); return 1;
  case 79: blendvps(); return 1;
  case 80: blendvpd(); return 1;
  case 81: dppd31(); return 1;
  case 82: dpps71(); return 1;
  case 83: dpps5a(); return 1;
  case 84: mpsadbw5(); return 1;
  case 85: mpsadbw2(); return 1;
  case 86: extractps(); return 1;
  case 87: pextrb(); return 1;
  case 88: pinsrb(); return 1;
  case 89: pinsrd(); return 1;
  case 90: ptest_zf(); return 1;
  case 91: ptest_cf(); return 1;
  case 92: lddqu(); return 1;
  case 93: movntdqa(); return 1;
  case 94: pshufb_mem(); return 1;
  case 95: mxcsr_rt(); return 1;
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
