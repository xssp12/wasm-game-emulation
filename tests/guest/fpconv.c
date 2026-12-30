// Differential test of truncating float-to-integer conversion (CVTTSD2SI, CVTTSS2SI to 32- and 64-bit registers), compared with
// the native CPU. Values cover halves and near-halves, both signs, the exact 32- and 64-bit boundaries and their neighbours,
// the largest finite values, infinities, a denormal and a quiet and a signalling NaN; out-of-range and NaN inputs must give
// x86's "integer indefinite". The destination starts as a known pattern, so a 32-bit result that fails to clear the upper
// half also shows. Freestanding, no libc; SSE appears only inside the inline assembly.
// Each line: <insn> <input bits> -> <destination register>

typedef unsigned long u64;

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

// xmm0 <- *value; destination <- 0xa5a5...; one conversion.
#define CONVERT(name, insn, load, value, width) do { \
    u64 result = 0xa5a5a5a5a5a5a5a5ul; \
    __asm__ volatile(load " (%[p]), %%xmm0\n\t" insn : "+r"(result) : [p] "r"(value) : "xmm0", "memory"); \
    put(name); put(" "); hex(*(value), width); put(" -> "); hex(result, 16); put("\n"); } while (0)

// Doubles: 0, -0, 0.5, -0.5, 1.5, -1.5, 2.5, 0.49999999999999994, -2147483648.5, -2147483649, 2147483647.5, 2147483648,
// 2^63 - 1024 (largest double below 2^63), 2^63, -2^63, -2^63 - 2048, 1e300, -1e300, +inf, -inf, the smallest denormal,
// a quiet NaN, a signalling NaN, 1234567.89.
static const u64 doubles[] = {0, 0x8000000000000000ul, 0x3fe0000000000000ul, 0xbfe0000000000000ul, 0x3ff8000000000000ul,
  0xbff8000000000000ul, 0x4004000000000000ul, 0x3fdffffffffffffful, 0xc1e0000000100000ul, 0xc1e0000000200000ul,
  0x41dfffffffe00000ul, 0x41e0000000000000ul, 0x43dffffffffffffful, 0x43e0000000000000ul, 0xc3e0000000000000ul,
  0xc3e0000000000001ul, 0x7e37e43c8800759cul, 0xfe37e43c8800759cul, 0x7ff0000000000000ul, 0xfff0000000000000ul, 1,
  0x7ff8000000000001ul, 0x7ff4000000000000ul, 0x4132d687e3d70a3dul};
// Floats: 0, -0, 0.5, -0.5, 1.5, -1.5, 2.5, 2^31, -2^31, the float just below 2^31, 2^63, -2^63, the float just below 2^63,
// the largest finite value and its negative, +inf, -inf, the smallest denormal, a quiet NaN, a signalling NaN, 1234567.875.
static const u64 floats[] = {0, 0x80000000u, 0x3f000000u, 0xbf000000u, 0x3fc00000u, 0xbfc00000u, 0x40200000u, 0x4f000000u,
  0xcf000000u, 0x4effffffu, 0x5f000000u, 0xdf000000u, 0x5effffffu, 0x7f7fffffu, 0xff7fffffu, 0x7f800000u, 0xff800000u, 1,
  0x7fc00001u, 0x7fa00000u, 0x4996b43fu};

void _start(void) {
  for (unsigned n = 0; n < sizeof doubles / sizeof doubles[0]; n++) {
    CONVERT("cvttsd2si-q", "cvttsd2si %%xmm0, %q0", "movsd", &doubles[n], 16);
    CONVERT("cvttsd2si-l", "cvttsd2si %%xmm0, %k0", "movsd", &doubles[n], 16);
  }
  for (unsigned n = 0; n < sizeof floats / sizeof floats[0]; n++) {
    CONVERT("cvttss2si-q", "cvttss2si %%xmm0, %q0", "movss", &floats[n], 8);
    CONVERT("cvttss2si-l", "cvttss2si %%xmm0, %k0", "movss", &floats[n], 8);
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
