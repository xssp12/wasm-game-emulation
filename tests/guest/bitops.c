// Differential test of the bit-scan, bit-count and double-shift instructions (BSF, BSR, TZCNT, LZCNT,
// POPCNT, SHLD, SHRD), 64- and 32-bit. Freestanding: no libc and no SSE. Run it natively and in the emulator and compare the output byte for byte.
// Each line: <insn> <width> <operands...> -> <result> f=<defined flags>
// Only architecturally defined flags are printed. BSF/BSR with a zero source leave the destination
// undefined; those lines carry "zero-src" so a difference there can be told apart from a real one.

typedef unsigned long u64;
typedef unsigned long greg;                       // a general register (32 bits in the 32-bit build)
typedef unsigned int u32;

#define CF 0x001ul
#define PF 0x004ul
#define ZF 0x040ul
#define SF 0x080ul
#define OF 0x800ul

static char out[1 << 17];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(u64 value) {
  char digits[19] = "0x";
  int n = 2;
  for (int shift = 60; shift >= 0; shift -= 4) {
    unsigned d = (value >> shift) & 15;
    if (n > 2 || d || shift == 0) digits[n++] = "0123456789abcdef"[d];
  }
  digits[n] = 0;
  put(digits);
}

static void line(const char *insn, int width, u64 a, u64 b, u64 count, int operands, u64 result, u64 flags, const char *note) {
  put(insn); put(width == 64 ? " 64 " : " 32 ");
  hex(a);
  if (operands > 1) { put(" "); hex(b); }
  if (operands > 2) { put(" "); hex(count); }
  put(" -> "); hex(result); put(" f="); hex(flags);
  if (note) { put(" "); put(note); }
  put("\n");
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

// Flags are read right after the instruction; the destination starts at a sentinel so "unchanged" shows.
#define SENTINEL 0x5a5a5a5a5a5a5a5aul

#define SCAN64(mnemonic, src, result, flags) \
  __asm__ volatile("mov %[s], %[r]\n\t" mnemonic " %[x], %[r]\n\tpushf\n\tpop %[f]" \
    : [r] "=&r"(result), [f] "=r"(flags) : [x] "r"((greg)(src)), [s] "r"((greg)SENTINEL) : "cc")
#define SCAN32(mnemonic, src, result, flags) \
  __asm__ volatile("mov %[s], %[r]\n\t" mnemonic " %k[x], %k[r]\n\tpushf\n\tpop %[f]" \
    : [r] "=&r"(result), [f] "=r"(flags) : [x] "r"((greg)(src)), [s] "r"((greg)SENTINEL) : "cc")

static void scans(u64 value) {
  greg r, f;
  const char *zero64 = value == 0 ? "zero-src" : 0, *zero32 = (u32)value == 0 ? "zero-src" : 0;
#ifdef __x86_64__
  SCAN64("bsfq", value, r, f);   line("bsf", 64, value, 0, 0, 1, r, f & ZF, zero64);
#endif
  SCAN32("bsfl", value, r, f);   line("bsf", 32, value, 0, 0, 1, r, f & ZF, zero32);
#ifdef __x86_64__
  SCAN64("bsrq", value, r, f);   line("bsr", 64, value, 0, 0, 1, r, f & ZF, zero64);
#endif
  SCAN32("bsrl", value, r, f);   line("bsr", 32, value, 0, 0, 1, r, f & ZF, zero32);
#ifdef __x86_64__
  SCAN64("tzcntq", value, r, f); line("tzcnt", 64, value, 0, 0, 1, r, f & (CF | ZF), 0);
#endif
  SCAN32("tzcntl", value, r, f); line("tzcnt", 32, value, 0, 0, 1, r, f & (CF | ZF), 0);
#ifdef __x86_64__
  SCAN64("lzcntq", value, r, f); line("lzcnt", 64, value, 0, 0, 1, r, f & (CF | ZF), 0);
#endif
  SCAN32("lzcntl", value, r, f); line("lzcnt", 32, value, 0, 0, 1, r, f & (CF | ZF), 0);
#ifdef __x86_64__
  SCAN64("popcntq", value, r, f); line("popcnt", 64, value, 0, 0, 1, r, f & (CF | PF | ZF | SF | OF), 0);
#endif
  SCAN32("popcntl", value, r, f); line("popcnt", 32, value, 0, 0, 1, r, f & (CF | PF | ZF | SF | OF), 0);
}

// SHLD/SHRD with an immediate count and with CL. A count of 0 changes nothing,
// flags included; OF is defined only for a count of 1, AF never.
#define DSHIFT_IMM(mnemonic, size, count, dest, src, result, flags) \
  __asm__ volatile("mov %[d], %[r]\n\t" mnemonic " $" #count ", %" size "[x], %" size "[r]\n\tpushf\n\tpop %[f]" \
    : [r] "=&r"(result), [f] "=r"(flags) : [x] "r"((greg)(src)), [d] "r"((greg)(dest)) : "cc")
#define DSHIFT_CL(mnemonic, size, dest, src, count, result, flags) \
  __asm__ volatile("mov %[d], %[r]\n\t" mnemonic " %%cl, %" size "[x], %" size "[r]\n\tpushf\n\tpop %[f]" \
    : [r] "=&r"(result), [f] "=r"(flags) : [x] "r"((greg)(src)), [d] "r"((greg)(dest)), "c"((greg)(count)) : "cc")

static u64 shiftFlags(u64 flags, u64 count) {
  return flags & (count == 0 ? 0 : count == 1 ? (CF | PF | ZF | SF | OF) : (CF | PF | ZF | SF));
}

#define IMM64(count) \
  DSHIFT_IMM("shldq", "q", count, a, b, r, f); line("shld", 64, a, b, count, 3, r, shiftFlags(f, count), 0); \
  DSHIFT_IMM("shrdq", "q", count, a, b, r, f); line("shrd", 64, a, b, count, 3, r, shiftFlags(f, count), 0);
#define IMM32(count) \
  DSHIFT_IMM("shldl", "k", count, a, b, r, f); line("shld", 32, a, b, count, 3, r, shiftFlags(f, count), 0); \
  DSHIFT_IMM("shrdl", "k", count, a, b, r, f); line("shrd", 32, a, b, count, 3, r, shiftFlags(f, count), 0);

static void doubleShifts(u64 a, u64 b) {
  greg r, f;
#ifdef __x86_64__
  IMM64(0) IMM64(1) IMM64(7) IMM64(31) IMM64(32) IMM64(33) IMM64(63)
#endif
  IMM32(0) IMM32(1) IMM32(15) IMM32(31)
  static const u64 counts[] = {0, 1, 5, 31, 32, 63, 64, 65, 255};
  for (unsigned n = 0; n < sizeof counts / sizeof counts[0]; n++) {
    u64 c = counts[n];
#ifdef __x86_64__
    DSHIFT_CL("shldq", "q", a, b, c, r, f); line("shld-cl", 64, a, b, c, 3, r, shiftFlags(f, c & 63), 0);
#endif
#ifdef __x86_64__
    DSHIFT_CL("shrdq", "q", a, b, c, r, f); line("shrd-cl", 64, a, b, c, 3, r, shiftFlags(f, c & 63), 0);
#endif
    if ((c & 31) == c || c == 32) {      // 32-bit counts above 31 are masked to 5 bits; keep the defined ones
      DSHIFT_CL("shldl", "k", a, b, c, r, f); line("shld-cl", 32, a, b, c, 3, r, shiftFlags(f, c & 31), 0);
      DSHIFT_CL("shrdl", "k", a, b, c, r, f); line("shrd-cl", 32, a, b, c, 3, r, shiftFlags(f, c & 31), 0);
    }
  }
}

static const u64 edges[] = {0, 1, 2, 3, 0x80, 0x8000, 0x80000000ul, 0x100000000ul, 0x8000000000000000ul,
  0xfffffffful, 0xfffffffffffffffful, 0x00ff00ff00ff00fful, 0xf0f0f0f0f0f0f0f0ul, 0x0000000100000001ul};

void _start(void) {
  u64 state = 0x243f6a8885a308d3ul;                        // xorshift64: a fixed, reproducible sequence
  u64 values[46];
  for (unsigned n = 0; n < 46; n++) {
    if (n < sizeof edges / sizeof edges[0]) values[n] = edges[n];
    else {
      state ^= state << 13; state ^= state >> 7; state ^= state << 17;
      values[n] = state >> (n % 5 * 13);                    // varied widths, so leading zeros vary too
    }
  }
  for (unsigned n = 0; n < 46; n++) scans(values[n]);
  for (unsigned n = 0; n < 46; n += 3) doubleShifts(values[n], values[(n * 7 + 5) % 46]);
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
