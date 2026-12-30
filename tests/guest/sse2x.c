// SSE and SSE2 register operations not covered by vecops/fpops: saturating and averaging arithmetic, the multiplies, packs and
// unpacks, shifts by a register count (counts at and past the element width, and a count whose upper bits are set), shuffles, float min/max
// and compares on NaN and signed zeros, square roots, bitwise float operations and the packed conversions. One case per function, printed as
// two 64-bit halves (or a scalar). Freestanding; build as the other guests (-msse4.1).   sse2x [N]   (N: run case N only)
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

// Integer inputs: A and B have bytes and words of both signs near the saturation bounds.
static const v2di A = {(long long)0x80ff7f017ffe8001ull, (long long)0x00fe81c0f0103f70ull};
static const v2di B = {(long long)0x7f01818080027fffull, (long long)0xff02c0817fff8000ull};
// Floats: FA = {1.5, -0.0, quiet NaN, 3.0}, FB = {2.5, +0.0, 1.0, quiet NaN} (lane 0 first).
static const v2di FA = {(long long)0x800000003fc00000ull, 0x404000007fc00000ll};
static const v2di FB = {0x0000000040200000ll, 0x7fc000003f800000ll};
// Doubles: DA = {1.5, quiet NaN}, DB = {-0.0, 2.0}.
static const v2di DA = {0x3ff8000000000000ll, 0x7ff8000000000000ll};
static const v2di DB = {(long long)0x8000000000000000ull, 0x4000000000000000ll};
// Conversions: FC = {2.5, -3.5, 1e10 (out of range for int32), -0.6}; DC = {2.5, -1e20}; IC = {7, -8, 0x7fffffff, -2^31} as int32.
static const v2di FC = {(long long)0xc060000040200000ull, (long long)0xbf19999a501502f9ull};
static const v2di DC = {0x4004000000000000ll, (long long)0xc415af1d78b58c40ull};
static const v2di IC = {(long long)0xfffffff800000007ull, (long long)0x800000007fffffffull};
// Shift counts in the low quadword (the upper quadword is ignored by the instruction).
static const v2di K3 = {3, -1}, K17 = {17, 0}, K40 = {40, 0}, K70 = {70, 0}, KHUGE = {0x100000003ll, 0};

#define OP2(name, insn, a, b) static void name(void) { v2di x = a, y = b; __asm__ volatile(insn " %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP2I(name, insn, imm, a, b) static void name(void) { v2di x = a, y = b; __asm__ volatile(insn " $" #imm ", %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define OP1I(name, insn, imm, a) static void name(void) { v2di x = a; __asm__ volatile(insn " $" #imm ", %0" : "+x"(x)); line(#name, x); }
#define MASK(name, insn, a) static void name(void) { v2di x = a; u64 r; __asm__ volatile(insn " %1, %k0" : "=r"(r) : "x"(x)); scalar(#name, r & 0xffffffff); }

// saturating and averaging arithmetic
OP2(paddsb, "paddsb", A, B) OP2(paddsw, "paddsw", A, B) OP2(paddusb, "paddusb", A, B) OP2(paddusw, "paddusw", A, B)
OP2(psubsb, "psubsb", A, B) OP2(psubsw, "psubsw", A, B) OP2(psubusb, "psubusb", A, B) OP2(psubusw, "psubusw", A, B)
OP2(pavgb, "pavgb", A, B) OP2(pavgw, "pavgw", A, B)
// lane arithmetic, min/max, multiplies
OP2(paddb, "paddb", A, B) OP2(paddw, "paddw", A, B) OP2(paddd, "paddd", A, B) OP2(paddq, "paddq", A, B)
OP2(psubb, "psubb", A, B) OP2(psubw, "psubw", A, B) OP2(psubd, "psubd", A, B) OP2(psubq, "psubq", A, B)
OP2(pminub, "pminub", A, B) OP2(pmaxub, "pmaxub", A, B) OP2(pminsw, "pminsw", A, B) OP2(pmaxsw, "pmaxsw", A, B)
OP2(pmullw, "pmullw", A, B) OP2(pmulhw, "pmulhw", A, B) OP2(pmulhuw, "pmulhuw", A, B) OP2(pmuludq, "pmuludq", A, B)
OP2(pmaddwd, "pmaddwd", A, B) OP2(psadbw, "psadbw", A, B)
// packs and unpacks
OP2(packsswb, "packsswb", A, B) OP2(packssdw, "packssdw", A, B) OP2(packuswb2, "packuswb", A, B)
OP2(punpcklbw, "punpcklbw", A, B) OP2(punpckhbw, "punpckhbw", A, B) OP2(punpcklwd, "punpcklwd", A, B) OP2(punpckhwd, "punpckhwd", A, B)
OP2(punpckldq, "punpckldq", A, B) OP2(punpckhdq, "punpckhdq", A, B) OP2(punpcklqdq, "punpcklqdq", A, B) OP2(punpckhqdq, "punpckhqdq", A, B)
// bitwise
OP2(pand, "pand", A, B) OP2(pandn, "pandn", A, B) OP2(por, "por", A, B) OP2(pxor, "pxor", A, B)
// shifts by a register count
OP2(psllw3, "psllw", A, K3) OP2(psllw17, "psllw", A, K17) OP2(pslld3, "pslld", A, K3) OP2(pslld40, "pslld", A, K40)
OP2(psllq3, "psllq", A, K3) OP2(psllq70, "psllq", A, K70) OP2(psrlw3, "psrlw", A, K3) OP2(psrlw17, "psrlw", A, K17)
OP2(psrld3, "psrld", A, K3) OP2(psrld40, "psrld", A, K40) OP2(psrlq3, "psrlq", A, K3) OP2(psrlq70, "psrlq", A, K70)
OP2(psraw3, "psraw", A, K3) OP2(psraw17, "psraw", A, K17) OP2(psrad3, "psrad", A, K3) OP2(psrad40, "psrad", A, K40)
OP2(psllwhuge, "psllw", A, KHUGE) OP2(psrawhuge, "psraw", A, KHUGE)
// byte shifts and shuffles
OP1I(pslldq5, "pslldq", 5, A) OP1I(psrldq5, "psrldq", 5, A)
OP2I(pshufd, "pshufd", 0x1b, A, B) OP2I(pshuflw, "pshuflw", 0x1b, A, B) OP2I(pshufhw, "pshufhw", 0x1b, A, B)
OP2I(shufps, "shufps", 0x4e, A, B) OP2I(shufpd, "shufpd", 1, A, B)
OP2(unpcklps, "unpcklps", A, B) OP2(unpckhps, "unpckhps", A, B) OP2(unpcklpd, "unpcklpd", A, B) OP2(unpckhpd, "unpckhpd", A, B)
OP2(movhlps, "movhlps", A, B) OP2(movlhps, "movlhps", A, B)
// masks and word moves
MASK(pmovmskb, "pmovmskb", A) MASK(movmskps, "movmskps", A) MASK(movmskpd, "movmskpd", A)
static void pextrw(void) { v2di x = A; u64 r; __asm__ volatile("pextrw $5, %1, %k0" : "=r"(r) : "x"(x)); scalar("pextrw", r & 0xffffffff); }
static void pinsrw(void) { v2di x = A; u64 v = 0x12345678; __asm__ volatile("pinsrw $6, %k1, %0" : "+x"(x) : "r"(v)); line("pinsrw", x); }
// float min/max on NaN and signed zeros (the second operand is returned when either is NaN or both are zero)
OP2(minps, "minps", FA, FB) OP2(maxps, "maxps", FA, FB) OP2(minps_r, "minps", FB, FA) OP2(maxps_r, "maxps", FB, FA)
OP2(minpd, "minpd", DA, DB) OP2(maxpd, "maxpd", DA, DB) OP2(minpd_r, "minpd", DB, DA) OP2(maxpd_r, "maxpd", DB, DA)
OP2(minss, "minss", FA, FB) OP2(maxss, "maxss", FB, FA) OP2(minsd, "minsd", DB, DA) OP2(maxsd, "maxsd", DA, DB)
// float compares, all eight predicates
OP2I(cmpps0, "cmpps", 0, FA, FB) OP2I(cmpps1, "cmpps", 1, FA, FB) OP2I(cmpps2, "cmpps", 2, FA, FB) OP2I(cmpps3, "cmpps", 3, FA, FB)
OP2I(cmpps4, "cmpps", 4, FA, FB) OP2I(cmpps5, "cmpps", 5, FA, FB) OP2I(cmpps6, "cmpps", 6, FA, FB) OP2I(cmpps7, "cmpps", 7, FA, FB)
OP2I(cmppd0, "cmppd", 0, DA, DB) OP2I(cmppd1, "cmppd", 1, DA, DB) OP2I(cmppd2, "cmppd", 2, DA, DB) OP2I(cmppd3, "cmppd", 3, DA, DB)
OP2I(cmppd4, "cmppd", 4, DA, DB) OP2I(cmppd5, "cmppd", 5, DA, DB) OP2I(cmppd6, "cmppd", 6, DA, DB) OP2I(cmppd7, "cmppd", 7, DA, DB)
OP2I(cmpss1, "cmpss", 1, FA, FB) OP2I(cmpsd2, "cmpsd", 2, DB, DA)
// square roots and bitwise float operations
OP2(sqrtps, "sqrtps", FA, FC) OP2(sqrtpd, "sqrtpd", DA, DC)
OP2(andps, "andps", FA, FB) OP2(andnps, "andnps", FA, FB) OP2(orps, "orps", FA, FB) OP2(xorps, "xorps", FA, FB)
OP2(andpd, "andpd", DA, DB) OP2(xorpd, "xorpd", DA, DB)
// packed conversions (round to nearest even, the default MXCSR)
OP2(cvtdq2ps, "cvtdq2ps", A, IC) OP2(cvtps2dq, "cvtps2dq", A, FC) OP2(cvttps2dq, "cvttps2dq", A, FC)
OP2(cvtdq2pd, "cvtdq2pd", A, IC) OP2(cvtpd2dq, "cvtpd2dq", A, DC) OP2(cvttpd2dq, "cvttpd2dq", A, DC)
OP2(cvtps2pd, "cvtps2pd", A, FC) OP2(cvtpd2ps, "cvtpd2ps", A, DC)

// The cases by number (a switch: nothing relocates data in this static PIE).
#define C(n, f) case n: f(); return 1;
static int run(unsigned n) {
  switch (n) {
  C(0, paddsb) C(1, paddsw) C(2, paddusb) C(3, paddusw) C(4, psubsb) C(5, psubsw) C(6, psubusb) C(7, psubusw) C(8, pavgb) C(9, pavgw)
  C(10, paddb) C(11, paddw) C(12, paddd) C(13, paddq) C(14, psubb) C(15, psubw) C(16, psubd) C(17, psubq)
  C(18, pminub) C(19, pmaxub) C(20, pminsw) C(21, pmaxsw) C(22, pmullw) C(23, pmulhw) C(24, pmulhuw) C(25, pmuludq) C(26, pmaddwd) C(27, psadbw)
  C(28, packsswb) C(29, packssdw) C(30, packuswb2) C(31, punpcklbw) C(32, punpckhbw) C(33, punpcklwd) C(34, punpckhwd) C(35, punpckldq)
  C(36, punpckhdq) C(37, punpcklqdq) C(38, punpckhqdq) C(39, pand) C(40, pandn) C(41, por) C(42, pxor)
  C(43, psllw3) C(44, psllw17) C(45, pslld3) C(46, pslld40) C(47, psllq3) C(48, psllq70) C(49, psrlw3) C(50, psrlw17) C(51, psrld3)
  C(52, psrld40) C(53, psrlq3) C(54, psrlq70) C(55, psraw3) C(56, psraw17) C(57, psrad3) C(58, psrad40) C(59, psllwhuge) C(60, psrawhuge)
  C(61, pslldq5) C(62, psrldq5) C(63, pshufd) C(64, pshuflw) C(65, pshufhw) C(66, shufps) C(67, shufpd) C(68, unpcklps) C(69, unpckhps)
  C(70, unpcklpd) C(71, unpckhpd) C(72, movhlps) C(73, movlhps) C(74, pmovmskb) C(75, movmskps) C(76, movmskpd) C(77, pextrw) C(78, pinsrw)
  C(79, minps) C(80, maxps) C(81, minps_r) C(82, maxps_r) C(83, minpd) C(84, maxpd) C(85, minpd_r) C(86, maxpd_r)
  C(87, minss) C(88, maxss) C(89, minsd) C(90, maxsd)
  C(91, cmpps0) C(92, cmpps1) C(93, cmpps2) C(94, cmpps3) C(95, cmpps4) C(96, cmpps5) C(97, cmpps6) C(98, cmpps7)
  C(99, cmppd0) C(100, cmppd1) C(101, cmppd2) C(102, cmppd3) C(103, cmppd4) C(104, cmppd5) C(105, cmppd6) C(106, cmppd7)
  C(107, cmpss1) C(108, cmpsd2) C(109, sqrtps) C(110, sqrtpd) C(111, andps) C(112, andnps) C(113, orps) C(114, xorps) C(115, andpd) C(116, xorpd)
  C(117, cvtdq2ps) C(118, cvtps2dq) C(119, cvttps2dq) C(120, cvtdq2pd) C(121, cvtpd2dq) C(122, cvttpd2dq) C(123, cvtps2pd) C(124, cvtpd2ps)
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
