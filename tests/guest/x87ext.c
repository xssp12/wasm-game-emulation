// Differential test of two x87 operations that are computed by library code, compared with the native CPU.
// 1. 80-bit to 64-bit rounding (FLD m80 then FSTP m64). The inputs are
// built 80-bit images, not converted doubles, so every rounding path is reached: ties to even, round up past a tie, a carry
// into the exponent, overflow to infinity, results in the double denormal range (ties there too), underflow to zero, 80-bit
// denormals, infinities, quiet and signalling NaNs with payloads, both signs. The x87 stack is empty after each case.
// 2. FPREM and FPREM1 (partial remainder; the loop on C2 as real code writes it, since the CPU reduces at most 63 exponent
//    steps per FPREM): ordinary values, both signs, exact multiples, ties for FPREM1, exponent gaps far beyond 63, denormals,
//    and the invalid cases (infinite dividend, zero divisor, NaNs).
// Freestanding, no libc; the compiler itself emits no x87 (-mgeneral-regs-only).
// Each line: fld-m80 <sign+exponent> <significand> -> <double>, or fprem|fprem1 <x> <y> -> <double> c <C3 C1 C0 bits of the status word>

typedef unsigned long u64;
typedef unsigned short u16;
typedef unsigned char u8;

static char out[1 << 16];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(u64 value, int digits) {
  for (int n = digits - 1; n >= 0 && used < sizeof out; n--) out[used++] = "0123456789abcdef"[(value >> (4 * n)) & 15];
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

// Biased exponents: 16383 is 2^0. A double's denormal range starts below 2^-1022 (16383 - 1022 = 15361).
static const struct { u16 exponent; u64 significand; } values[] = {
  {16383, 0x8000000000000000ul},   // 1
  {16383, 0x8000000000000400ul},   // 1 + 2^-53: a tie, even stays down
  {16383, 0x8000000000000401ul},   // just above the tie: up
  {16383, 0x8000000000000c00ul},   // 1 + 3 * 2^-53: a tie, odd goes up
  {16383, 0x80000000000003fful},   // just below the tie: down
  {16383, 0xfffffffffffffc00ul},   // a tie that carries into the exponent: 2
  {16383, 0xd5d5d5d5d5d5d5d5ul},   // arbitrary bits
  {17406, 0xfffffffffffff800ul},   // the largest double
  {17406, 0xfffffffffffffbfful},   // just below the tie at the top: the largest double
  {17406, 0xfffffffffffffc00ul},   // a tie at the top rounds up to infinity
  {17407, 0x8000000000000000ul},   // 2^1024: infinity
  {20000, 0xc000000000000000ul},   // far above: infinity
  {15361, 0x8000000000000000ul},   // 2^-1022, the smallest normal double
  {15361, 0xfffffffffffff800ul},   // the largest value in that binade
  {15360, 0xfffffffffffffffful},   // just below 2^-1022: rounds up to it
  {15360, 0x8000000000000000ul},   // 2^-1023: a denormal
  {15340, 0x8000000000000400ul},   // a denormal, exact
  {15340, 0x8000000000000c01ul},   // a denormal with dropped bits
  {15309, 0x8000000000000000ul},   // 2^-1074, the smallest denormal
  {15308, 0x8000000000000000ul},   // 2^-1075: a tie, even goes to zero
  {15308, 0x8000000000000001ul},   // just above it: the smallest denormal
  {15309, 0xc000000000000000ul},   // 1.5 * 2^-1074: a tie, odd goes up to 2 * 2^-1074
  {15307, 0xfffffffffffffffful},   // below a quarter of the smallest denormal: zero
  {15000, 0x9999999999999999ul},   // far below: zero
  {0, 0x0000000000000001ul},       // an 80-bit denormal: zero
  {0, 0},                          // zero
  {32767, 0x8000000000000000ul},   // infinity
  {32767, 0xc000000000001234ul},   // a quiet NaN with payload
  {32767, 0x8000000000001234ul},   // a signalling NaN: stored quiet, payload kept
  {32767, 0xfffffffffffffffful},   // a NaN with every payload bit
};

// 5.5, -5.5, 6, 3, 1.5, 0.1, 1e300, 1e-300, 7, -2, the smallest denormal, 3 * 2^-1074, 0, -0, +inf, a quiet NaN.
static const u64 doubles[] = {0x4016000000000000ul, 0xc016000000000000ul, 0x4018000000000000ul, 0x4008000000000000ul,
  0x3ff8000000000000ul, 0x3fb999999999999aul, 0x7e37e43c8800759cul, 0x01a56e1fc2f8f359ul, 0x401c000000000000ul,
  0xc000000000000000ul, 1, 3, 0, 0x8000000000000000ul, 0x7ff0000000000000ul, 0x7ff8000000000001ul};

static void remainders(void) {
  const unsigned nd = sizeof doubles / sizeof doubles[0];
  for (unsigned i = 0; i < nd; i++) for (unsigned j = 0; j < nd; j++) {
    u64 r1 = 0, r2 = 0;
    u16 w1 = 0, w2 = 0;   // the status word after the last step: C0 (bit 8), C1 (9), C3 (14) hold quotient bits 2, 0, 1
    __asm__ volatile("fldl (%[y])\n\tfldl (%[x])\n1:\n\tfprem\n\tfnstsw %%ax\n\ttestw $0x400, %%ax\n\tjnz 1b\n\tmovw %%ax, (%[w])\n\tfstpl (%[r])\n\tfstp %%st(0)"
                     : : [x] "r"(&doubles[i]), [y] "r"(&doubles[j]), [r] "r"(&r1), [w] "r"(&w1) : "rax", "cc", "memory");
    __asm__ volatile("fldl (%[y])\n\tfldl (%[x])\n1:\n\tfprem1\n\tfnstsw %%ax\n\ttestw $0x400, %%ax\n\tjnz 1b\n\tmovw %%ax, (%[w])\n\tfstpl (%[r])\n\tfstp %%st(0)"
                     : : [x] "r"(&doubles[i]), [y] "r"(&doubles[j]), [r] "r"(&r2), [w] "r"(&w2) : "rax", "cc", "memory");
    // An invalid operation (infinite dividend, zero divisor, a NaN operand) leaves the quotient bits undefined (Intel SDM, FPREM).
    const u64 x = doubles[i] & 0x7ffffffffffffffful, y = doubles[j] & 0x7ffffffffffffffful, infinity = 0x7ff0000000000000ul;
    const int invalid = x >= infinity || y > infinity || y == 0;
    put("fprem "); hex(doubles[i], 16); put(" "); hex(doubles[j], 16); put(" -> "); hex(r1, 16);
    if (invalid) put(" c undefined"); else { put(" c "); hex(w1 & 0x4300, 4); } put("\n");
    put("fprem1 "); hex(doubles[i], 16); put(" "); hex(doubles[j], 16); put(" -> "); hex(r2, 16);
    if (invalid) put(" c undefined"); else { put(" c "); hex(w2 & 0x4300, 4); } put("\n");
  }
}

void _start(void) {
  for (int sign = 0; sign < 2; sign++) for (unsigned n = 0; n < sizeof values / sizeof values[0]; n++) {
    u8 image[16] = {0};
    const u64 significand = values[n].significand;
    const u16 top = (u16)(values[n].exponent | (sign ? 0x8000 : 0));
    for (int b = 0; b < 8; b++) image[b] = (u8)(significand >> (8 * b));
    image[8] = (u8)top; image[9] = (u8)(top >> 8);
    u64 result = 0;
    __asm__ volatile("fldt (%[i])\n\tfstpl (%[r])" : : [i] "r"(image), [r] "r"(&result) : "memory");
    put("fld-m80 "); hex(top, 4); put(" "); hex(significand, 16); put(" -> "); hex(result, 16); put("\n");
  }
  remainders();
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
