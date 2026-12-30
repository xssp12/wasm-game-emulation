// Differential test of SSE floating point, compared bit for bit with the native CPU (whole 128-bit register, so the kept upper
// lanes are checked too): integer-to-float conversion, and scalar and packed add/sub/mul/div in single and double precision
// over ordinary values, rounding cases, signed zeros, the largest finite value, infinities, denormals and a quiet NaN.
// Default MXCSR (round to nearest-even, exceptions masked). Lines whose native low element is a NaN end in "nan-result":
// NaN bit patterns are where WebAssembly may differ from x86, so they are counted apart. Freestanding, no libc; SSE appears
// only inside the inline assembly.
// Each line: <insn> <inputs> -> <xmm0 after>

typedef unsigned long u64;
typedef unsigned char u8;

static char out[1 << 19];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(const u8 *data, int count) {
  for (int n = 0; n < count && used + 2 < sizeof out; n++) {
    out[used++] = "0123456789abcdef"[data[n] >> 4];
    out[used++] = "0123456789abcdef"[data[n] & 15];
  }
}

static long sys_write(u64 fd, const void *buffer, u64 length) {
  long ret;
  __asm__ volatile("syscall" : "=a"(ret) : "a"(1ul), "D"(fd), "S"(buffer), "d"(length) : "rcx", "r11", "memory");
  return ret;
}

static void sys_exit(u64 code) {
  __asm__ volatile("syscall" : : "a"(60ul), "D"(code) : "rcx", "r11", "memory");
  __builtin_unreachable();
}

// xmm0 <- base; one conversion from a general register; xmm0 -> r.
#define FROM_GPR(insn, value) do { \
    u64 v = (value); \
    __asm__ volatile("movups (%[b]), %%xmm0\n\t" insn "\n\tmovups %%xmm0, (%[r])" : : [b] "r"(base), [x] "r"(v), [r] "r"(r) : "xmm0", "memory"); \
    put(insn); put(" "); hex((const u8 *)&v, 8); put(" -> "); hex(r, 16); put("\n"); } while (0)

// xmm0 <- a, xmm1 <- b (two 16-byte vectors); one instruction; xmm0 -> r.
#define ARITH(insn, double_lane) do { \
    __asm__ volatile("movups (%[a]), %%xmm0\n\tmovups (%[b]), %%xmm1\n\t" insn "\n\tmovups %%xmm0, (%[r])" \
      : : [a] "r"(a), [b] "r"(b), [r] "r"(r) : "xmm0", "xmm1", "memory"); \
    put(insn); put(" "); hex(a, 16); put(" "); hex(b, 16); put(" -> "); hex(r, 16); \
    if (isNaN(r, double_lane)) { put(" nan-result"); } \
    put("\n"); } while (0)

static int isNaN(const u8 *v, int double_lane) {
  if (double_lane) {
    u64 bits = 0;
    for (int n = 0; n < 8; n++) bits |= (u64)v[n] << (8 * n);
    return (bits & 0x7ff0000000000000ul) == 0x7ff0000000000000ul && (bits & 0x000ffffffffffffful) != 0;
  }
  unsigned bits = (unsigned)v[0] | (unsigned)v[1] << 8 | (unsigned)v[2] << 16 | (unsigned)v[3] << 24;
  return (bits & 0x7f800000u) == 0x7f800000u && (bits & 0x007fffffu) != 0;
}

// Doubles: 1.5, -2.25, 1/3, 0, -0, 1e308, the largest finite value, +inf, -inf, the smallest denormal, a quiet NaN.
static const u64 doubles[] = {0x3ff8000000000000ul, 0xc002000000000000ul, 0x3fd5555555555555ul, 0, 0x8000000000000000ul,
  0x7fe1ccf385ebc8a0ul, 0x7feffffffffffffful, 0x7ff0000000000000ul, 0xfff0000000000000ul, 1, 0x7ff8000000000001ul};
// Floats, the same kinds.
static const unsigned floats[] = {0x3fc00000u, 0xc0100000u, 0x3eaaaaabu, 0, 0x80000000u, 0x7e967699u, 0x7f7fffffu, 0x7f800000u,
  0xff800000u, 1, 0x7fc00001u};

static void fillDoubles(u8 *v, u64 low, u64 high) {
  for (int n = 0; n < 8; n++) { v[n] = (u8)(low >> (8 * n)); v[8 + n] = (u8)(high >> (8 * n)); }
}
static void fillFloats(u8 *v, unsigned f0, unsigned f1, unsigned f2, unsigned f3) {
  const unsigned lanes[4] = {f0, f1, f2, f3};
  for (int lane = 0; lane < 4; lane++) for (int n = 0; n < 4; n++) v[4 * lane + n] = (u8)(lanes[lane] >> (8 * n));
}

static const u64 integers[] = {0, 1, 0xfffffffffffffffful, 2, 3, 0x7fffffff, 0x80000000ul, 0xffffffff80000000ul, 0x0020000000000001ul,
  0x7ffffffffffffffful, 0x8000000000000000ul, 0x0123456789abcdeful, 0xfedcba9876543211ul, 1000000007, 0x00ffffff, 0x01000001};

void _start(void) {
  u8 base[16], r[16];
  for (int n = 0; n < 16; n++) base[n] = (u8)(0xa0 + n);
  for (unsigned n = 0; n < sizeof integers / sizeof integers[0]; n++) {
#ifdef __x86_64__
    FROM_GPR("cvtsi2sdq %[x], %%xmm0", integers[n]);
#endif
    FROM_GPR("cvtsi2sdl %k[x], %%xmm0", integers[n]);
#ifdef __x86_64__
    FROM_GPR("cvtsi2ssq %[x], %%xmm0", integers[n]);
#endif
    FROM_GPR("cvtsi2ssl %k[x], %%xmm0", integers[n]);
  }
  u8 a[16], b[16];
  const unsigned nd = sizeof doubles / sizeof doubles[0], nf = sizeof floats / sizeof floats[0];
  for (unsigned i = 0; i < nd; i++) for (unsigned j = 0; j < nd; j++) {
    fillDoubles(a, doubles[i], doubles[(i + 3) % nd]); fillDoubles(b, doubles[j], doubles[(j + 5) % nd]);
    ARITH("addsd %%xmm1, %%xmm0", 1); ARITH("subsd %%xmm1, %%xmm0", 1); ARITH("mulsd %%xmm1, %%xmm0", 1); ARITH("divsd %%xmm1, %%xmm0", 1);
    ARITH("addpd %%xmm1, %%xmm0", 1); ARITH("subpd %%xmm1, %%xmm0", 1); ARITH("mulpd %%xmm1, %%xmm0", 1); ARITH("divpd %%xmm1, %%xmm0", 1);
  }
  for (unsigned i = 0; i < nf; i++) for (unsigned j = 0; j < nf; j++) {
    fillFloats(a, floats[i], floats[(i + 1) % nf], floats[(i + 4) % nf], floats[(i + 7) % nf]);
    fillFloats(b, floats[j], floats[(j + 2) % nf], floats[(j + 6) % nf], floats[(j + 9) % nf]);
    ARITH("addss %%xmm1, %%xmm0", 0); ARITH("subss %%xmm1, %%xmm0", 0); ARITH("mulss %%xmm1, %%xmm0", 0); ARITH("divss %%xmm1, %%xmm0", 0);
    ARITH("addps %%xmm1, %%xmm0", 0); ARITH("subps %%xmm1, %%xmm0", 0); ARITH("mulps %%xmm1, %%xmm0", 0); ARITH("divps %%xmm1, %%xmm0", 0);
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
