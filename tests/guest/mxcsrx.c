// MXCSR behaviour: for each MXCSR mode (round to nearest / down / up / toward zero,
// FTZ, DAZ, FTZ+DAZ as games load them), SSE arithmetic chosen so that the mode changes the result: 1/3 and sqrt(2) (rounding), cvtss2si / cvtsd2si of
// x.5 (the rounding control), a product that underflows to a denormal (FTZ), a denormal input (DAZ), packed forms. Each case prints the result bits and
// MXCSR read back after the operation (the sticky exception flags are architectural state too). Exceptions stay masked in every mode used for arithmetic.
// Freestanding (raw system calls), built as tests/guest/README.md says.
typedef unsigned int u32;
typedef unsigned long u64;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("syscall" : "=a"(r) : "a"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory"); return r; }
static char buf[256];
static int pos;
static void put(const char *s) { while (*s) buf[pos++] = *s++; }
static void hex(u64 v, int digits) { for (int i = digits - 1; i >= 0; i--) buf[pos++] = "0123456789abcdef"[(v >> (4 * i)) & 15]; }
static void line(void) { buf[pos++] = '\n'; sys3(1, 1, (long)buf, pos); pos = 0; }

static const u32 MODES[] = {0x1f80, 0x3f80, 0x5f80, 0x7f80, 0x9f80, 0x1fc0, 0x9fc0};
static const u32 DEF = 0x1f80;

// one scalar single op: r = a OP b under mode m; s = MXCSR after
#define SS(NAME, INSN) static u32 NAME(u32 m, u32 a, u32 b, u32 *s) { u32 r; \
  __asm__ volatile("ldmxcsr %[m]\n\tmovd %[a], %%xmm0\n\tmovd %[b], %%xmm1\n\t" INSN " %%xmm1, %%xmm0\n\tmovd %%xmm0, %[r]\n\tstmxcsr %[s]\n\tldmxcsr %[d]" \
    : [r] "=r"(r), [s] "=m"(*s) : [m] "m"(m), [a] "r"(a), [b] "r"(b), [d] "m"(DEF) : "xmm0", "xmm1"); return r; }
SS(addss, "addss") SS(mulss, "mulss") SS(divss, "divss") SS(sqrtss, "sqrtss")
#define SD(NAME, INSN) static u64 NAME(u32 m, u64 a, u64 b, u32 *s) { u64 r; \
  __asm__ volatile("ldmxcsr %[m]\n\tmovq %[a], %%xmm0\n\tmovq %[b], %%xmm1\n\t" INSN " %%xmm1, %%xmm0\n\tmovq %%xmm0, %[r]\n\tstmxcsr %[s]\n\tldmxcsr %[d]" \
    : [r] "=r"(r), [s] "=m"(*s) : [m] "m"(m), [a] "r"(a), [b] "r"(b), [d] "m"(DEF) : "xmm0", "xmm1"); return r; }
SD(addsd, "addsd") SD(mulsd, "mulsd") SD(divsd, "divsd")
static u32 cvtss2si(u32 m, u32 a, u32 *s) { u32 r; __asm__ volatile("ldmxcsr %[m]\n\tmovd %[a], %%xmm0\n\tcvtss2si %%xmm0, %[r]\n\tstmxcsr %[s]\n\tldmxcsr %[d]"
  : [r] "=r"(r), [s] "=m"(*s) : [m] "m"(m), [a] "r"(a), [d] "m"(DEF) : "xmm0"); return r; }
static u64 cvtsd2si(u32 m, u64 a, u32 *s) { u64 r; __asm__ volatile("ldmxcsr %[m]\n\tmovq %[a], %%xmm0\n\tcvtsd2si %%xmm0, %[r]\n\tstmxcsr %[s]\n\tldmxcsr %[d]"
  : [r] "=r"(r), [s] "=m"(*s) : [m] "m"(m), [a] "r"(a), [d] "m"(DEF) : "xmm0"); return r; }
// packed single: 4 lanes a[i] * b[i]
static void mulps(u32 m, const u32 *a, const u32 *b, u32 *r, u32 *s) { __asm__ volatile("ldmxcsr %[m]\n\tmovups %[a], %%xmm0\n\tmovups %[b], %%xmm1\n\tmulps %%xmm1, %%xmm0\n\tmovups %%xmm0, %[r]\n\tstmxcsr %[s]\n\tldmxcsr %[d]"
  : [r] "=m"(*(u32 (*)[4])r), [s] "=m"(*s) : [m] "m"(m), [a] "m"(*(const u32 (*)[4])a), [b] "m"(*(const u32 (*)[4])b), [d] "m"(DEF) : "xmm0", "xmm1"); }
static void addpd(u32 m, const u64 *a, const u64 *b, u64 *r, u32 *s) { __asm__ volatile("ldmxcsr %[m]\n\tmovupd %[a], %%xmm0\n\tmovupd %[b], %%xmm1\n\taddpd %%xmm1, %%xmm0\n\tmovupd %%xmm0, %[r]\n\tstmxcsr %[s]\n\tldmxcsr %[d]"
  : [r] "=m"(*(u64 (*)[2])r), [s] "=m"(*s) : [m] "m"(m), [a] "m"(*(const u64 (*)[2])a), [b] "m"(*(const u64 (*)[2])b), [d] "m"(DEF) : "xmm0", "xmm1"); }
static u32 roundtrip(u32 m) { u32 s; __asm__ volatile("ldmxcsr %[m]\n\tstmxcsr %[s]\n\tldmxcsr %[d]" : [s] "=m"(s) : [m] "m"(m), [d] "m"(DEF)); return s; }

static void out32(u32 m, const char *op, u32 r, u32 s) { put("m="); hex(m, 4); put(" "); put(op); put(" r="); hex(r, 8); put(" mxcsr="); hex(s, 4); line(); }
static void out64(u32 m, const char *op, u64 r, u32 s) { put("m="); hex(m, 4); put(" "); put(op); put(" r="); hex(r, 16); put(" mxcsr="); hex(s, 4); line(); }

void _start(void) {
  const u32 ONE = 0x3f800000, THREE = 0x40400000, TWO = 0x40000000, TINY_A = 0x0d000000 /* ~3.9e-31 */, TINY_B = 0x2a000000 /* ~1.1e-13 */, DENORM = 0x00400000, H25 = 0x40200000 /* 2.5 */, MH25 = 0xc0200000;
  const u64 ONED = 0x3ff0000000000000ul, THREED = 0x4008000000000000ul, TINYD_A = 0x0010000000000001ul, TINYD_B = 0x3c80000000000000ul, DENORMD = 0x0008000000000000ul, H35D = 0x400c000000000000ul /* 3.5 */;
  for (int i = 0; i < (int)(sizeof MODES / sizeof MODES[0]); i++) {
    u32 m = MODES[i], s, r; u64 q;
    r = divss(m, ONE, THREE, &s); out32(m, "divss 1/3", r, s);
    r = sqrtss(m, 0, TWO, &s); out32(m, "sqrtss 2", r, s);
    r = addss(m, ONE, 0x33800000 /* 2^-24 */, &s); out32(m, "addss 1+2^-24", r, s);
    r = mulss(m, TINY_A, TINY_B, &s); out32(m, "mulss underflow", r, s);
    r = addss(m, DENORM, 0, &s); out32(m, "addss denorm+0", r, s);
    r = mulss(m, DENORM, TWO, &s); out32(m, "mulss denorm*2", r, s);
    r = cvtss2si(m, H25, &s); out32(m, "cvtss2si 2.5", r, s);
    r = cvtss2si(m, MH25, &s); out32(m, "cvtss2si -2.5", r, s);
    q = divsd(m, ONED, THREED, &s); out64(m, "divsd 1/3", q, s);
    q = mulsd(m, TINYD_A, TINYD_B, &s); out64(m, "mulsd underflow", q, s);
    q = addsd(m, DENORMD, 0, &s); out64(m, "addsd denorm+0", q, s);
    q = cvtsd2si(m, H35D, &s); out64(m, "cvtsd2si 3.5", q, s);
    { u32 a[4] = {ONE, TINY_A, DENORM, THREE}, b[4] = {THREE, TINY_B, TWO, ONE}, o[4]; mulps(m, a, b, o, &s);
      put("m="); hex(m, 4); put(" mulps r="); for (int k = 0; k < 4; k++) { hex(o[k], 8); put(k < 3 ? "," : ""); } put(" mxcsr="); hex(s, 4); line(); }
    { u64 a[2] = {ONED, DENORMD}, b[2] = {THREED, 0}, o[2]; addpd(m, a, b, o, &s);
      put("m="); hex(m, 4); put(" addpd r="); hex(o[0], 16); put(","); hex(o[1], 16); put(" mxcsr="); hex(s, 4); line(); }
  }
  // load / store round trips, including the unmasked game value 0x8040 (no arithmetic under it)
  static const u32 RT[] = {0x1f80, 0x9fc0, 0x8040, 0x7f80, 0xffbf};
  for (int i = 0; i < 5; i++) { put("roundtrip "); hex(RT[i], 4); put(" -> "); hex(roundtrip(RT[i]), 4); line(); }
  sys3(60, 0, 0, 0);
  for (;;) {}
}
