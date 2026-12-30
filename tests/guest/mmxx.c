// MMX and its SSE/SSE2 extensions on MMX registers: every instruction once on fixed inputs, its MMX result printed as a
// 64-bit value (or a scalar). The register file aliases the x87 stack: each case ends with EMMS, and the last cases check the x87 tag
// word around MMX use and an x87 operation after EMMS. Freestanding; build as the other guests (-msse4.2).   mmxx [N]   (N: case N only)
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
static void scalar(const char *name, u64 v) { at = 0; text(name); text(" "); hex(v); text("\n"); system_call(1, 1, (long)out, at); }
static void pair(const char *name, u64 a, u64 b) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text("\n"); system_call(1, 1, (long)out, at); }

static u64 A = 0x80ff7f017ffe8001ull, B = 0x7f01818080027fffull, K3 = 3, K17 = 17, K40 = 40;
static float F2[2] = {2.5f, -3.75f}; static double D2[2] = {-2.5, 7.75}; static int I2[2] = {7, -9};
static u64 memq = 0x0123456789abcdefull;

// Binary operations: mm0 = A, mm1 = B, mm0 op= mm1, result from mm0.
#define MM2(name, insn, a, b) static void name(void) { u64 r = a, s = b; \
  __asm__ volatile("movq %0, %%mm0\n\tmovq %1, %%mm1\n\t" insn " %%mm1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r) : "m"(s)); scalar(#name, r); }
#define MM2I(name, insn, imm, a, b) static void name(void) { u64 r = a, s = b; \
  __asm__ volatile("movq %0, %%mm0\n\tmovq %1, %%mm1\n\t" insn " $" #imm ", %%mm1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r) : "m"(s)); scalar(#name, r); }
#define MM1I(name, insn, imm, a) static void name(void) { u64 r = a; \
  __asm__ volatile("movq %0, %%mm0\n\t" insn " $" #imm ", %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r)); scalar(#name, r); }
#define MMM(name, insn, a) static void name(void) { u64 r = a; \
  __asm__ volatile("movq %0, %%mm0\n\t" insn " %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r) : "m"(memq)); scalar(#name, r); }

MM2(paddb, "paddb", A, B) MM2(paddw, "paddw", A, B) MM2(paddd, "paddd", A, B) MM2(paddq, "paddq", A, B)
MM2(psubb, "psubb", A, B) MM2(psubw, "psubw", A, B) MM2(psubd, "psubd", A, B) MM2(psubq, "psubq", A, B)
MM2(paddsb, "paddsb", A, B) MM2(paddsw, "paddsw", A, B) MM2(paddusb, "paddusb", A, B) MM2(paddusw, "paddusw", A, B)
MM2(psubsb, "psubsb", A, B) MM2(psubsw, "psubsw", A, B) MM2(psubusb, "psubusb", A, B) MM2(psubusw, "psubusw", A, B)
MM2(pmullw, "pmullw", A, B) MM2(pmulhw, "pmulhw", A, B) MM2(pmulhuw, "pmulhuw", A, B) MM2(pmaddwd, "pmaddwd", A, B) MM2(pmuludq, "pmuludq", A, B)
MM2(pcmpeqb, "pcmpeqb", A, A) MM2(pcmpeqw, "pcmpeqw", A, B) MM2(pcmpeqd, "pcmpeqd", A, A) MM2(pcmpgtb, "pcmpgtb", A, B) MM2(pcmpgtw, "pcmpgtw", A, B)
MM2(pcmpgtd, "pcmpgtd", A, B) MM2(packsswb, "packsswb", A, B) MM2(packssdw, "packssdw", A, B) MM2(packuswb, "packuswb", A, B)
MM2(punpcklbw, "punpcklbw", A, B) MM2(punpckhbw, "punpckhbw", A, B) MM2(punpcklwd, "punpcklwd", A, B) MM2(punpckhwd, "punpckhwd", A, B)
MM2(punpckldq, "punpckldq", A, B) MM2(punpckhdq, "punpckhdq", A, B)
MM2(pand, "pand", A, B) MM2(pandn, "pandn", A, B) MM2(por, "por", A, B) MM2(pxor, "pxor", A, B)
MM2(psllw3, "psllw", A, K3) MM2(psllw17, "psllw", A, K17) MM2(pslld3, "pslld", A, K3) MM2(pslld40, "pslld", A, K40) MM2(psllq3, "psllq", A, K3)
MM2(psrlw3, "psrlw", A, K3) MM2(psrld3, "psrld", A, K3) MM2(psrlq40, "psrlq", A, K40) MM2(psraw3, "psraw", A, K3) MM2(psraw17, "psraw", A, K17)
MM2(psrad3, "psrad", A, K3) MM2(psrad40, "psrad", A, K40)
MM1I(psllwi, "psllw", 5, A) MM1I(pslldi, "pslld", 9, A) MM1I(psllqi, "psllq", 33, A) MM1I(psrlwi, "psrlw", 5, A) MM1I(psrldi, "psrld", 9, A)
MM1I(psrlqi, "psrlq", 33, A) MM1I(psrawi, "psraw", 5, A) MM1I(psradi, "psrad", 9, A) MM1I(psrawi16, "psraw", 16, A)
// SSE's MMX extensions
MM2(pavgb, "pavgb", A, B) MM2(pavgw, "pavgw", A, B) MM2(pmaxsw, "pmaxsw", A, B) MM2(pmaxub, "pmaxub", A, B) MM2(pminsw, "pminsw", A, B)
MM2(pminub, "pminub", A, B) MM2(psadbw, "psadbw", A, B) MM2I(pshufw, "pshufw", 0x1b, A, B)
static void pmovmskb(void) { u64 r, s = A; __asm__ volatile("movq %1, %%mm0\n\tpmovmskb %%mm0, %k0\n\temms" : "=r"(r) : "m"(s)); scalar("pmovmskb", r); }
static void pextrw(void) { u64 r, s = A; __asm__ volatile("movq %1, %%mm0\n\tpextrw $2, %%mm0, %k0\n\temms" : "=r"(r) : "m"(s)); scalar("pextrw", r); }
static void pinsrw(void) { u64 r = A, v = 0x5a5a; __asm__ volatile("movq %0, %%mm0\n\tpinsrw $3, %k1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r) : "r"(v)); scalar("pinsrw", r); }
// moves
static void movd_in(void) { u64 r = A; unsigned v = 0x12345678; __asm__ volatile("movd %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "=m"(r) : "r"(v)); scalar("movd_in", r); }
static void movd_out(void) { u64 r, s = A; __asm__ volatile("movq %1, %%mm0\n\tmovd %%mm0, %k0\n\temms" : "=r"(r) : "m"(s)); scalar("movd_out", r); }
static void movq_r(void) { u64 r, s = A; __asm__ volatile("movq %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "=r"(r) : "r"(s)); scalar("movq_r", r); }
static void movq_mm(void) { u64 r, s = B; __asm__ volatile("movq %1, %%mm3\n\tmovq %%mm3, %%mm5\n\tmovq %%mm5, %0\n\temms" : "=m"(r) : "m"(s)); scalar("movq_mm", r); }
MMM(paddw_m, "paddw", A) MMM(pmullw_m, "pmullw", A) MMM(punpcklbw_m, "punpcklbw", A)
static void movntq(void) { u64 r = 0, s = A; __asm__ volatile("movq %1, %%mm0\n\tmovntq %%mm0, %0\n\tsfence\n\temms" : "=m"(r) : "m"(s)); scalar("movntq", r); }
static void movq2dq(void) { v2di x; u64 s = A; __asm__ volatile("movq %1, %%mm2\n\tmovq2dq %%mm2, %0\n\temms" : "=x"(x) : "m"(s)); pair("movq2dq", (u64)x[0], (u64)x[1]); }
static void movdq2q(void) { v2di x = {0x1111222233334444ll, 0x5555666677778888ll}; u64 r; __asm__ volatile("movdq2q %1, %%mm4\n\tmovq %%mm4, %0\n\temms" : "=m"(r) : "x"(x)); scalar("movdq2q", r); }
// conversions between MMX and SSE
static void cvtpi2ps(void) { v2di x = {0x0123456789abcdefll, 0x0fedcba987654321ll}; __asm__ volatile("cvtpi2ps %1, %0\n\temms" : "+x"(x) : "m"(I2)); pair("cvtpi2ps", (u64)x[0], (u64)x[1]); }
static void cvtps2pi(void) { u64 r; v2di x = {0, 0}; __builtin_memcpy(&x, F2, 8); __asm__ volatile("cvtps2pi %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "=m"(r) : "x"(x)); scalar("cvtps2pi", r); }
static void cvttps2pi(void) { u64 r; v2di x = {0, 0}; __builtin_memcpy(&x, F2, 8); __asm__ volatile("cvttps2pi %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "=m"(r) : "x"(x)); scalar("cvttps2pi", r); }
static void cvtpi2pd(void) { v2di x; __asm__ volatile("cvtpi2pd %1, %0\n\temms" : "=x"(x) : "m"(I2)); pair("cvtpi2pd", (u64)x[0], (u64)x[1]); }
static void cvtpd2pi(void) { u64 r; v2di x; __builtin_memcpy(&x, D2, 16); __asm__ volatile("cvtpd2pi %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "=m"(r) : "x"(x)); scalar("cvtpd2pi", r); }
static void cvttpd2pi(void) { u64 r; v2di x; __builtin_memcpy(&x, D2, 16); __asm__ volatile("cvttpd2pi %1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "=m"(r) : "x"(x)); scalar("cvttpd2pi", r); }
// the x87 alias: the abridged tag word (FXSAVE byte 4) after an MMX write and after EMMS, and x87 arithmetic after EMMS
static unsigned char fx[512] __attribute__((aligned(16)));
static void tags(void) { u64 s = A, before, during, after;
  __asm__ volatile("fxsave %0" : "=m"(fx)); before = fx[4];
  __asm__ volatile("movq %0, %%mm1" :: "m"(s)); __asm__ volatile("fxsave %0" : "=m"(fx)); during = fx[4] | (u64)(fx[2] & 0x38) << 8;   /* tags, TOP */
  __asm__ volatile("emms"); __asm__ volatile("fxsave %0" : "=m"(fx)); after = fx[4];
  scalar("tags", before << 32 | during << 16 | after); }
static void x87after(void) { u64 s = A; double a = 1.5, b = 2.25, r;
  __asm__ volatile("movq %0, %%mm7\n\tpaddw %%mm7, %%mm7\n\temms" :: "m"(s));
  __asm__ volatile("fldl %1\n\tfaddl %2\n\tfstpl %0" : "=m"(r) : "m"(a), "m"(b)); u64 bits; __builtin_memcpy(&bits, &r, 8); scalar("x87after", bits); }

#define C(n, f) case n: f(); return 1;
#ifdef __x86_64__
#define C64(n, f) C(n, f)
#else
#define C64(n, f) case n: return 1;                // a 64-bit-only case: skipped in the 32-bit build
#endif
static int run(unsigned n) {
  switch (n) {
  C(0, paddb) C(1, paddw) C(2, paddd) C(3, paddq) C(4, psubb) C(5, psubw) C(6, psubd) C(7, psubq) C(8, paddsb) C(9, paddsw)
  C(10, paddusb) C(11, paddusw) C(12, psubsb) C(13, psubsw) C(14, psubusb) C(15, psubusw) C(16, pmullw) C(17, pmulhw) C(18, pmulhuw)
  C(19, pmaddwd) C(20, pmuludq) C(21, pcmpeqb) C(22, pcmpeqw) C(23, pcmpeqd) C(24, pcmpgtb) C(25, pcmpgtw) C(26, pcmpgtd) C(27, packsswb)
  C(28, packssdw) C(29, packuswb) C(30, punpcklbw) C(31, punpckhbw) C(32, punpcklwd) C(33, punpckhwd) C(34, punpckldq) C(35, punpckhdq)
  C(36, pand) C(37, pandn) C(38, por) C(39, pxor) C(40, psllw3) C(41, psllw17) C(42, pslld3) C(43, pslld40) C(44, psllq3) C(45, psrlw3)
  C(46, psrld3) C(47, psrlq40) C(48, psraw3) C(49, psraw17) C(50, psrad3) C(51, psrad40) C(52, psllwi) C(53, pslldi) C(54, psllqi)
  C(55, psrlwi) C(56, psrldi) C(57, psrlqi) C(58, psrawi) C(59, psradi) C(60, psrawi16) C(61, pavgb) C(62, pavgw) C(63, pmaxsw)
  C(64, pmaxub) C(65, pminsw) C(66, pminub) C(67, psadbw) C(68, pshufw) C(69, pmovmskb) C(70, pextrw) C(71, pinsrw) C(72, movd_in)
  C(73, movd_out) C64(74, movq_r) C(75, movq_mm) C(76, paddw_m) C(77, pmullw_m) C(78, punpcklbw_m) C(79, movntq) C(80, movq2dq)
  C(81, movdq2q) C(82, cvtpi2ps) C(83, cvtps2pi) C(84, cvttps2pi) C(85, cvtpi2pd) C(86, cvtpd2pi) C(87, cvttpd2pi) C(88, tags) C(89, x87after)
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
