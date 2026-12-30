// Differential test of x87 floating point, compared with the native CPU. The emulator computes x87 in 64-bit precision ,
// so a result rounded twice natively (80-bit, then 64-bit on store) may differ in the last
// bit; the values are chosen so a single operation is exact or rounds the same either way, and any difference is reported
// per instruction. Covered: FLD of 32-, 64- and 80-bit memory, FILD of 16-, 32- and 64-bit integers, FLD1/FLDZ, the
// arithmetic forms (register pair, popping, reversed, memory operand), FCHS/FABS/FSQRT, FXCH, FST/FSTP to 32, 64 and 80 bits,
// FIST/FISTP (round to nearest) and FISTTP (truncate). Each case leaves the x87 stack empty. Freestanding, no libc.
// Each line: <case> <inputs> -> <result bytes>

typedef unsigned long u64;
typedef unsigned char u8;

static char out[1 << 18];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(const u8 *data, int count) {
  for (int n = count - 1; n >= 0 && used + 2 < sizeof out; n--) {   // most significant byte first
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

// One x87 sequence over the inputs at a and b (64-bit doubles unless the sequence says otherwise), result bytes at r, scratch at t.
// Every sequence leaves the x87 stack empty, and -mgeneral-regs-only keeps the compiler off x87, so no register clobbers.
#define CASE(name, code, bytes) do { \
    u8 r[16] = {0}, t[16]; \
    __asm__ volatile(code : : [a] "r"(a), [b] "r"(b), [r] "r"(r), [t] "r"(t) : "memory"); \
    put(name); put(" "); hex((const u8 *)a, 8); put(" "); hex((const u8 *)b, 8); put(" -> "); hex(r, bytes); put("\n"); } while (0)

// 1.5, -2.25, 1/3, 0, -0, 3, 0.1, 1e300, -1e-300, +inf, a quiet NaN, 123456789, 2^60 + 2^8, -7.5.
static const u64 doubles[] = {0x3ff8000000000000ul, 0xc002000000000000ul, 0x3fd5555555555555ul, 0, 0x8000000000000000ul,
  0x4008000000000000ul, 0x3fb999999999999aul, 0x7e37e43c8800759cul, 0x81a56e1fc2f8f359ul, 0x7ff0000000000000ul,
  0x7ff8000000000001ul, 0x419d6f3454000000ul, 0x43b0000000000010ul, 0xc01e000000000000ul};
// Integers for FILD (low bytes used by the 16- and 32-bit forms).
static const u64 integers[] = {0, 1, 0xfffffffffffffffful, 7, 0x7fff, 0x8000, 0x7fffffff, 0x80000000ul, 123456789,
  0x0020000000000001ul, 0x8000000000000000ul, 0xfedcba9876543210ul};

void _start(void) {
  const unsigned nd = sizeof doubles / sizeof doubles[0], ni = sizeof integers / sizeof integers[0];
  for (unsigned i = 0; i < nd; i++) for (unsigned j = 0; j < nd; j++) {
    const u64 *a = &doubles[i], *b = &doubles[j];
    CASE("faddp", "fldl (%[a])\n\tfldl (%[b])\n\tfaddp\n\tfstpl (%[r])", 8);
    CASE("fsubp", "fldl (%[a])\n\tfldl (%[b])\n\tfsubrp\n\tfstpl (%[r])", 8);   // AT&T fsubrp = Intel FSUBP: a - b
    CASE("fsubrp", "fldl (%[a])\n\tfldl (%[b])\n\tfsubp\n\tfstpl (%[r])", 8);   // b - a
    CASE("fmulp", "fldl (%[a])\n\tfldl (%[b])\n\tfmulp\n\tfstpl (%[r])", 8);
    CASE("fdivp", "fldl (%[a])\n\tfldl (%[b])\n\tfdivrp\n\tfstpl (%[r])", 8);   // a / b
    CASE("fdivrp", "fldl (%[a])\n\tfldl (%[b])\n\tfdivp\n\tfstpl (%[r])", 8);   // b / a
    CASE("fadd-m64", "fldl (%[a])\n\tfaddl (%[b])\n\tfstpl (%[r])", 8);
    CASE("fmul-m64", "fldl (%[a])\n\tfmull (%[b])\n\tfstpl (%[r])", 8);
    CASE("fdiv-m64", "fldl (%[a])\n\tfdivl (%[b])\n\tfstpl (%[r])", 8);
    CASE("fxch-sub", "fldl (%[a])\n\tfldl (%[b])\n\tfxch\n\tfsubrp\n\tfstpl (%[r])", 8);   // b - a after the exchange
  }
  for (unsigned i = 0; i < nd; i++) {
    const u64 *a = &doubles[i], *b = &doubles[i];
    CASE("fld-fstp-m80", "fldl (%[a])\n\tfstpt (%[r])", 10);
    CASE("fstp-m80-fld-m80", "fldl (%[a])\n\tfstpt (%[t])\n\tfldt (%[t])\n\tfstpl (%[r])", 8);
    CASE("fst-m32", "fldl (%[a])\n\tfsts (%[r])\n\tfstp %%st(0)", 4);
    CASE("fld-m32", "fldl (%[a])\n\tfstps (%[t])\n\tflds (%[t])\n\tfstpl (%[r])", 8);
    CASE("fchs", "fldl (%[a])\n\tfchs\n\tfstpl (%[r])", 8);
    CASE("fabs", "fldl (%[a])\n\tfabs\n\tfstpl (%[r])", 8);
    CASE("fsqrt", "fldl (%[a])\n\tfsqrt\n\tfstpl (%[r])", 8);
    CASE("fistpll", "fldl (%[a])\n\tfistpll (%[r])", 8);
    CASE("fistpl", "fldl (%[a])\n\tfistpl (%[r])", 4);
    CASE("fisttpll", "fldl (%[a])\n\tfisttpll (%[r])", 8);
    CASE("fld1-fldz", "fld1\n\tfldl (%[a])\n\tfaddp\n\tfldz\n\tfaddp\n\tfstpl (%[r])", 8);
  }
  for (unsigned i = 0; i < ni; i++) {
    const u64 *a = &integers[i], *b = &integers[i];
    CASE("fildll", "fildll (%[a])\n\tfstpl (%[r])", 8);
    CASE("fildl", "fildl (%[a])\n\tfstpl (%[r])", 8);
    CASE("filds", "filds (%[a])\n\tfstpl (%[r])", 8);
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
