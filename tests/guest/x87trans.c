// Differential test of the x87 operations that are computed by library code (FSIN, FCOS, FPTAN, FPATAN, F2XM1, FYL2X,
// FYL2XP1, FSCALE), against the native CPU. The CPU computes them at 80 bits and rounds once; the emulator computes them in
// doubles to within 0.62 ulp (x87math/README). So the comparison is in ulps (tools/compare-ulps.py), not byte for byte.
// FSIN, FCOS and FPTAN take |x| <= pi/4 only: beyond that the CPU reduces with a 66-bit pi and is itself off by up to
// thousands of ulps (measured), while the emulator computes the true value; larger arguments are tested against the
// true values on the host (x87math/test_native.c). The other operations are accurate on the CPU over their whole range.
// Each line: <op> <a> <b> -> <result>   (hex of the doubles; special values included)

typedef unsigned long u64;

static char out[1 << 20];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(u64 value) {
  for (int n = 15; n >= 0 && used < sizeof out; n--) out[used++] = "0123456789abcdef"[(value >> (4 * n)) & 15];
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

static u64 state = 0x853c49e6748fea9bul;
static u64 next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state; }

static void line(const char *op, u64 a, u64 b, u64 r) {
  put(op); put(" "); hex(a); put(" "); hex(b); put(" -> "); hex(r); put("\n");
}

// One-operand and two-operand x87 sequences on the bit patterns at a and b; the result's bits at r.
#define UNARY(op, code) do { u64 r; __asm__ volatile("fldl (%[a])\n\t" code "\n\tfstpl (%[r])" : : [a] "r"(&a), [r] "r"(&r) : "memory"); line(op, a, 0, r); } while (0)
#define BINARY(op, code) do { u64 r; __asm__ volatile("fldl (%[b])\n\tfldl (%[a])\n\t" code "\n\tfstpl (%[r])" : : [a] "r"(&a), [b] "r"(&b), [r] "r"(&r) : "memory"); line(op, a, b, r); } while (0)

// Doubles as bits: a uniform significand in [1, 2) times 2^e, with a random sign when `signed_`.
static u64 make(int e, int signed_) { return (signed_ && (next() & 1) ? 1ul << 63 : 0) | ((u64)(1023 + e) << 52) | (next() >> 12); }

void _start(void) {
  // Special values shared by several operations: +-0, +-inf, a quiet NaN, 1, -1, 0.5, the smallest denormal.
  static const u64 specials[] = {0, 1ul << 63, 0x7ff0000000000000ul, 0xfff0000000000000ul, 0x7ff8000000000001ul, 0x3ff0000000000000ul,
    0xbff0000000000000ul, 0x3fe0000000000000ul, 1};
  for (int i = 0; i < 1500; i++) {
    // |x| <= pi/4 for FSIN, FCOS, FPTAN: exponents -60 .. -1 (and 0.5 .. 0.785)
    u64 a = make(-60 + (int)(next() % 60), 1), b = 0;
    if (i % 5 == 0) { double v = 0.5 + 0.2853981633974483 * (double)(next() >> 11) * 0x1p-53; __builtin_memcpy(&a, &v, 8); }
    UNARY("fsin", "fsin"); UNARY("fcos", "fcos"); UNARY("fptan", "fptan\n\tfstp %%st(0)");
    // FPATAN over the whole range; F2XM1 on [-1, 1] (its x87 domain); FYL2X with x > 0; FYL2XP1 on |x| < 1 - sqrt(2)/2
    a = make(-300 + (int)(next() % 600), 1); b = make(-300 + (int)(next() % 600), 1);
    BINARY("fpatan", "fpatan");
    a = make(-60 + (int)(next() % 60), 1);
    UNARY("f2xm1", "f2xm1");
    a = make(-1000 + (int)(next() % 2000), 0); b = make(-20 + (int)(next() % 40), 1);
    BINARY("fyl2x", "fyl2x");
    a = make(-60 + (int)(next() % 59), 1); if (i % 7 == 0) { double v = 0.29 * ((double)(next() >> 11) * 0x1p-53 * 2 - 1); __builtin_memcpy(&a, &v, 8); }
    BINARY("fyl2xp1", "fyl2xp1");
    a = make(-1000 + (int)(next() % 2000), 1); { double v = (double)(long)(next() % 4000) - 2000.5; __builtin_memcpy(&b, &v, 8); }
    BINARY("fscale", "fscale\n\tfstp %%st(1)");
  }
  for (unsigned i = 0; i < sizeof specials / sizeof specials[0]; i++) for (unsigned j = 0; j < sizeof specials / sizeof specials[0]; j++) {
    u64 a = specials[i], b = specials[j];
    BINARY("fpatan", "fpatan");
    BINARY("fscale", "fscale\n\tfstp %%st(1)");
    if (!(a >> 63) || a == 1ul << 63) BINARY("fyl2x", "fyl2x");
  }
  for (unsigned i = 0; i < sizeof specials / sizeof specials[0]; i++) {
    u64 a = specials[i], b = 0;
    if ((a & 0x7fffffffffffffffull) <= 0x3ff0000000000000ull || a == 0x7ff8000000000001ul) { UNARY("fsin", "fsin"); UNARY("fcos", "fcos"); UNARY("f2xm1", "f2xm1"); }
    (void)b;
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
