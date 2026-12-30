// The rest of SSE3/SSSE3/SSE4.1 for the CPUID table: the sign and zero extensions ssex lacks, the memory forms (narrow loads
// and stores, which take their own IR paths), CRC32 at every width, x87 FISTTP, and SSSE3's MMX forms. One case per function, printed
// as two 64-bit halves (or a scalar). Freestanding; build as the other guests (-msse4.2).   sse4x [N]   (N: run case N only)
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
static const v2di F = {0x3ff8000040490fdbll, 0x40000000bf800000ll};       // floats 3.1415927, 1.9375, -1.0, 2.0
static const v2di H = {(long long)0xc020000040200000ull, (long long)0xbf0000003fc00000ull};   // floats 2.5, -2.5, 1.5, -0.5
static const v2di HD = {0x4004000000000000ll, (long long)0xbfe0000000000000ull};              // doubles 2.5, -0.5
// Memory sources: an aligned 16-byte block and byte data read at odd offsets (only m128 forms need alignment).
static v2di m128 __attribute__((aligned(16))) = {(long long)0x8899aabbccddeeffull, 0x0011223344556677ll};
static unsigned char bytes[40] = {0x81, 0x02, 0xf3, 0x04, 0x85, 0x76, 0x07, 0xf8, 0x09, 0x9a, 0x0b, 0xfc, 0x0d, 0x0e, 0x8f, 0x10,
                                  0x11, 0xa2, 0x13, 0x14, 0xc5, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20};
static float f32 = -2.75f; static double f64 = 3.5; static double half = -2.5;
static u64 store[4];

#define OP2(name, insn, a, b) static void name(void) { v2di x = a, y = b; __asm__ volatile(insn " %1, %0" : "+x"(x) : "x"(y)); line(#name, x); }
#define LOADM(name, insn, type, offset) static void name(void) { v2di x = A; __asm__ volatile(insn " %1, %0" : "+x"(x) : "m"(*(type *)(bytes + offset))); line(#name, x); }
#define LOADMI(name, insn, imm, type, offset) static void name(void) { v2di x = A; __asm__ volatile(insn " $" #imm ", %1, %0" : "+x"(x) : "m"(*(type *)(bytes + offset))); line(#name, x); }
#define LOAD128I(name, insn, imm, a) static void name(void) { v2di x = a; __asm__ volatile(insn " $" #imm ", %1, %0" : "+x"(x) : "m"(m128)); line(#name, x); }
#define LOAD128(name, insn, a) static void name(void) { v2di x = a; __asm__ volatile(insn " %1, %0" : "+x"(x) : "m"(m128)); line(#name, x); }
#define STOREM(name, insn, imm) static void name(void) { v2di x = A; store[0] = store[1] = 0x5555555555555555ull; \
  __asm__ volatile(insn " $" #imm ", %1, %0" : "+m"(*(char (*)[8])(store + 1)) : "x"(x)); scalar(#name, store[1]); }   /* +m: the fill stays */

// sign and zero extensions (registers and narrow memory)
OP2(pmovsxbd, "pmovsxbd", A, B) OP2(pmovsxwq, "pmovsxwq", A, B) OP2(pmovzxwd, "pmovzxwd", A, B) OP2(pmovzxbq, "pmovzxbq", A, B)
LOADM(pmovzxbw_m64, "pmovzxbw", u64, 3) LOADM(pmovsxbd_m32, "pmovsxbd", unsigned, 5) LOADM(pmovzxbq_m16, "pmovzxbq", unsigned short, 7)
LOADM(pmovsxwq_m32, "pmovsxwq", unsigned, 9) LOADM(pmovsxdq_m64, "pmovsxdq", u64, 1) LOADM(pmovzxwd_m64, "pmovzxwd", u64, 11)
// extracts to memory and inserts from memory
STOREM(extractps_m, "extractps", 3) STOREM(pextrb_m, "pextrb", 9) STOREM(pextrw_m, "pextrw", 6) STOREM(pextrd_m, "pextrd", 1) STOREM(pextrq_m, "pextrq", 1)
LOADMI(pinsrb_m, "pinsrb", 14, unsigned char, 3) LOADMI(pinsrw_m, "pinsrw", 2, unsigned short, 5) LOADMI(pinsrd_m, "pinsrd", 3, unsigned, 7)
LOADMI(pinsrq_m, "pinsrq", 0, u64, 9) LOADMI(insertps_m, "insertps", 0xe0, unsigned, 13)
// scalar and packed operations with memory sources
static void roundss_m(void) { v2di x = A; __asm__ volatile("roundss $1, %1, %0" : "+x"(x) : "m"(f32)); line("roundss_m", x); }
static void roundsd_m(void) { v2di x = A; __asm__ volatile("roundsd $0, %1, %0" : "+x"(x) : "m"(half)); line("roundsd_m", x); }
static void movddup_m(void) { v2di x; __asm__ volatile("movddup %1, %0" : "=x"(x) : "m"(f64)); line("movddup_m", x); }
static void blendvps_m(void) { v2di x = A; register v2di m __asm__("xmm0") = (v2di){(long long)0x8000000000000000ull, 0x0000000080000000ll}; __asm__ volatile("blendvps %%xmm0, %1, %0" : "+x"(x) : "m"(m128), "x"(m)); line("blendvps_m", x); }
static void pblendvb_m(void) { v2di x = A; register v2di m __asm__("xmm0") = (v2di){(long long)0xff00ff0080000000ull, 0x00ff00ff7fffffffll}; __asm__ volatile("pblendvb %%xmm0, %1, %0" : "+x"(x) : "m"(m128), "x"(m)); line("pblendvb_m", x); }
LOAD128I(dpps_m, "dpps", 0xff, F) LOAD128I(mpsadbw_m, "mpsadbw", 3, A) LOAD128I(pblendw_m, "pblendw", 0x3c, A) LOAD128I(blendpd_m, "blendpd", 1, A)
LOAD128I(roundps_m, "roundps", 3, A) LOAD128(packusdw_m, "packusdw", A) LOAD128(pmulld_m, "pmulld", A) LOAD128(pmaxsd_m, "pmaxsd", A)
LOAD128(pcmpeqq_m, "pcmpeqq", A) LOAD128(phminposuw_m, "phminposuw", A) LOAD128(pshufb_m, "pshufb", B) LOAD128I(palignr_m, "palignr", 9, B)
static void ptest_m(void) { v2di x = A; u64 z, c; __asm__ volatile("ptest %2, %3\n\tsetz %b0\n\tsetc %b1" : "=r"(z), "=r"(c) : "m"(m128), "x"(x)); scalar("ptest_m", (z & 1) << 4 | (c & 1)); }
// CRC32 at every width, and from memory
static void crc32w(void) { u64 c = 0x12345678, v = 0xbeef; __asm__ volatile("crc32w %w1, %k0" : "+r"(c) : "r"(v)); scalar("crc32w", c); }
static void crc32l(void) { u64 c = 0x12345678, v = 0xdeadbeef; __asm__ volatile("crc32l %k1, %k0" : "+r"(c) : "r"(v)); scalar("crc32l", c); }
static void crc32b_m(void) { u64 c = 0; __asm__ volatile("crc32b %1, %k0" : "+r"(c) : "m"(bytes[5])); scalar("crc32b_m", c); }
static void crc32q_m(void) { u64 c = 0xffffffff; __asm__ volatile("crc32q %1, %0" : "+r"(c) : "m"(*(u64 *)(bytes + 3))); scalar("crc32q_m", c); }
static void crc32_upper(void) { u64 c = 0xffffffff00000001ull, v = 0x1122334455667788ull; __asm__ volatile("crc32q %1, %0" : "+r"(c) : "r"(v)); scalar("crc32_upper", c); }
// x87 FISTTP (SSE3): truncation whatever the control word's rounding
static void fisttp(void) { short s; int i; long long q; double v = -2.75;
  __asm__ volatile("fldl %3\n\tfisttps %0\n\tfldl %3\n\tfisttpl %1\n\tfldl %3\n\tfisttpll %2" : "=m"(s), "=m"(i), "=m"(q) : "m"(v));
  scalar("fisttp", (u64)(unsigned short)s << 48 | (u64)(unsigned)i << 16 | ((u64)q & 0xffff)); }
// SSSE3 on MMX registers (no clobber list: with -mgeneral-regs-only the compiler never uses the MMX registers)
#define MMX2(name, insn) static void name(void) { u64 r = 0x0123456789abcdefull, s = 0x8877665544332211ull; \
  __asm__ volatile("movq %0, %%mm0\n\tmovq %1, %%mm1\n\t" insn " %%mm1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r) : "m"(s)); scalar(#name, r); }
MMX2(pshufb_mmx, "pshufb") MMX2(pabsw_mmx, "pabsw") MMX2(phaddd_mmx, "phaddd") MMX2(pmulhrsw_mmx, "pmulhrsw")
static void palignr_mmx(void) { u64 r = 0x0123456789abcdefull, s = 0x8877665544332211ull;
  __asm__ volatile("movq %0, %%mm0\n\tmovq %1, %%mm1\n\tpalignr $3, %%mm1, %%mm0\n\tmovq %%mm0, %0\n\temms" : "+m"(r) : "m"(s)); scalar("palignr_mmx", r); }
OP2(hsubpd_h, "hsubpd", HD, H)

#define C(n, f) case n: f(); return 1;
#ifdef __x86_64__
#define C64(n, f) C(n, f)
#else
#define C64(n, f) case n: return 1;                // a 64-bit-only case: skipped in the 32-bit build
#endif
static int run(unsigned n) {
  switch (n) {
  C(0, pmovsxbd) C(1, pmovsxwq) C(2, pmovzxwd) C(3, pmovzxbq) C(4, pmovzxbw_m64) C(5, pmovsxbd_m32) C(6, pmovzxbq_m16) C(7, pmovsxwq_m32)
  C(8, pmovsxdq_m64) C(9, pmovzxwd_m64) C(10, extractps_m) C(11, pextrb_m) C(12, pextrw_m) C(13, pextrd_m) C64(14, pextrq_m) C(15, pinsrb_m)
  C(16, pinsrw_m) C(17, pinsrd_m) C64(18, pinsrq_m) C(19, insertps_m) C(20, roundss_m) C(21, roundsd_m) C(22, movddup_m) C(23, blendvps_m)
  C(24, pblendvb_m) C(25, dpps_m) C(26, mpsadbw_m) C(27, pblendw_m) C(28, blendpd_m) C(29, roundps_m) C(30, packusdw_m) C(31, pmulld_m)
  C(32, pmaxsd_m) C(33, pcmpeqq_m) C(34, phminposuw_m) C(35, pshufb_m) C(36, palignr_m) C(37, ptest_m) C(38, crc32w) C(39, crc32l)
  C(40, crc32b_m) C64(41, crc32q_m) C64(42, crc32_upper) C(43, fisttp) C(44, pshufb_mmx) C(45, pabsw_mmx) C(46, phaddd_mmx) C(47, pmulhrsw_mmx)
  C(48, palignr_mmx) C(49, hsubpd_h)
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
