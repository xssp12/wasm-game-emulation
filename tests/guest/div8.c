// Differential test of the 8-bit divides and of shifts whose count equals the operand width.
// Freestanding, as bitops.c. Each line: <insn> <operands...> -> <result> [f=<defined flags>]
// - DIV r/m8 and IDIV r/m8 (register and memory forms): AX / src8 -> AL quotient, AH remainder. Cases that raise #DE natively
//   (divisor 0, quotient out of range) are skipped by a C pre-check, so every printed case is defined. Flags are undefined: not printed.
// - SHL/SHR/SAR r8 and r16 by CL for counts 1..width: result and CF, ZF, SF, PF (defined for a nonzero count up to the width); OF
//   only for a count of 1. SHL and SHR leave CF undefined when the count is at least the width (Intel SDM), so CF is not printed there
//   (`shl r8, 8` is such a case). SAR's CF stays defined.
// -DONLY=1: DIV only, 2: IDIV only, 3: the shifts by CL only, 4: the shifts by an immediate only (a refused instruction ends a run, so each part can be built alone). Default: all.
#ifndef ONLY
#define ONLY 0
#endif

typedef unsigned long u64;
typedef unsigned short u16;
typedef unsigned char u8;

#define CF 0x001ul
#define PF 0x004ul
#define ZF 0x040ul
#define SF 0x080ul
#define OF 0x800ul

static char out[1 << 17];
static u64 used;

static long sys_write(u64 fd, const void *buffer, u64 length) {
  long ret;
  __asm__ volatile("syscall" : "=a"(ret) : "a"(1ul), "D"(fd), "S"(buffer), "d"(length) : "rcx", "r11", "memory");
  return ret;
}
static void sys_exit(u64 code) {
  __asm__ volatile("syscall" : : "a"(60ul), "D"(code) : "rcx", "r11", "memory");
  for (;;) {}
}
static void put(const char *text) { while (*text && used < sizeof out) out[used++] = *text++; }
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
static void flags(u64 f, u64 mask) {
  put(" f=");
  put(f & mask & CF ? "C" : "-"); put(f & mask & PF ? "P" : "-"); put(f & mask & ZF ? "Z" : "-");
  put(f & mask & SF ? "S" : "-"); put(mask & OF ? (f & OF ? "O" : "-") : ".");
}

static const u16 dividends[] = {0x0000, 0x0001, 0x0007, 0x007f, 0x0080, 0x00ff, 0x0100, 0x1234, 0x7f00, 0x7fff,
                                0x8000, 0x8001, 0xff00, 0xff80, 0xff81, 0xfff9, 0xffff, 0xc000, 0x3fc0, 0xfe02};
static const u8 divisors[] = {0x01, 0x02, 0x03, 0x07, 0x10, 0x7f, 0x80, 0x81, 0xf9, 0xfe, 0xff, 0x40, 0xc0, 0x55};

static void divides(void) {
  for (unsigned i = 0; i < sizeof dividends / sizeof dividends[0]; i++) {
    for (unsigned j = 0; j < sizeof divisors / sizeof divisors[0]; j++) {
      u16 ax = dividends[i]; u8 d = divisors[j];
      // DIV: unsigned, quotient must fit in 8 bits
      if ((ONLY == 0 || ONLY == 1) && ax / d <= 0xff) {
        u16 r = ax, m = ax; u8 mem = d;
        __asm__ volatile("divb %b1" : "+a"(r) : "q"(d) : "cc");
        __asm__ volatile("divb %1" : "+a"(m) : "m"(mem) : "cc");
        put("div8 "); hex(ax); put(" "); hex(d); put(" -> "); hex(r); put(" mem "); hex(m); put("\n");
      }
      // IDIV: signed, quotient must fit in -128..127
      long sq = (long)(short)ax / (long)(signed char)d;
      if ((ONLY == 0 || ONLY == 2) && sq >= -128 && sq <= 127) {
        u16 r = ax, m = ax; u8 mem = d;
        __asm__ volatile("idivb %b1" : "+a"(r) : "q"(d) : "cc");
        __asm__ volatile("idivb %1" : "+a"(m) : "m"(mem) : "cc");
        put("idiv8 "); hex(ax); put(" "); hex(d); put(" -> "); hex(r); put(" mem "); hex(m); put("\n");
      }
    }
  }
}

static const u16 values[] = {0x0001, 0x0080, 0x00ff, 0x0081, 0x007e, 0x8001, 0xffff, 0x5a5a, 0xa5a5, 0x0100};

static void shifts(void) {
  for (unsigned i = 0; i < sizeof values / sizeof values[0]; i++) {
    for (unsigned c = 1; c <= 16; c++) {
      u64 mask = CF | PF | ZF | SF | (c == 1 ? OF : 0), f = 0;
      if (c <= 8) {
        u8 v; const char *names[3] = {"shl8 ", "shr8 ", "sar8 "};
        for (int k = 0; k < 3; k++) {
          v = (u8)values[i];
          if (k == 0) __asm__ volatile("shlb %%cl, %0; pushfq; popq %1" : "+q"(v), "=r"(f) : "c"(c) : "cc");
          if (k == 1) __asm__ volatile("shrb %%cl, %0; pushfq; popq %1" : "+q"(v), "=r"(f) : "c"(c) : "cc");
          if (k == 2) __asm__ volatile("sarb %%cl, %0; pushfq; popq %1" : "+q"(v), "=r"(f) : "c"(c) : "cc");
          put(names[k]); hex((u8)values[i]); put(" "); hex(c); put(" -> "); hex(v); flags(f, k < 2 && c >= 8 ? mask & ~CF : mask); put("\n");
        }
      }
      u16 w; const char *wide[3] = {"shl16 ", "shr16 ", "sar16 "};
      for (int k = 0; k < 3; k++) {
        w = values[i];
        if (k == 0) __asm__ volatile("shlw %%cl, %0; pushfq; popq %1" : "+r"(w), "=r"(f) : "c"(c) : "cc");
        if (k == 1) __asm__ volatile("shrw %%cl, %0; pushfq; popq %1" : "+r"(w), "=r"(f) : "c"(c) : "cc");
        if (k == 2) __asm__ volatile("sarw %%cl, %0; pushfq; popq %1" : "+r"(w), "=r"(f) : "c"(c) : "cc");
        put(wide[k]); hex(values[i]); put(" "); hex(c); put(" -> "); hex(w); flags(f, k < 2 && c >= 16 ? mask & ~CF : mask); put("\n");
      }
    }
  }
}

// The same shifts with an immediate count (F8 was found with `shl r8, 8`).
#define IMM8(op, n) do { u8 v = (u8)values[i]; u64 f = 0; __asm__ volatile(op " $" #n ", %0; pushfq; popq %1" : "+q"(v), "=r"(f) : : "cc"); \
  put(op "8i "); hex((u8)values[i]); put(" " #n " -> "); hex(v); flags(f, (n >= 8 && op[1] != 'a' ? 0 : CF) | PF | ZF | SF | (n == 1 ? OF : 0)); put("\n"); } while (0)
#define IMM16(op, n) do { u16 w = values[i]; u64 f = 0; __asm__ volatile(op " $" #n ", %0; pushfq; popq %1" : "+r"(w), "=r"(f) : : "cc"); \
  put(op "16i "); hex(values[i]); put(" " #n " -> "); hex(w); flags(f, (n >= 16 && op[1] != 'a' ? 0 : CF) | PF | ZF | SF | (n == 1 ? OF : 0)); put("\n"); } while (0)
#define ALL8(op) IMM8(op, 1); IMM8(op, 2); IMM8(op, 7); IMM8(op, 8)
#define ALL16(op) IMM16(op, 1); IMM16(op, 8); IMM16(op, 15); IMM16(op, 16)
static void immediates(void) {
  for (unsigned i = 0; i < sizeof values / sizeof values[0]; i++) {
    ALL8("shlb"); ALL8("shrb"); ALL8("sarb"); ALL16("shlw"); ALL16("shrw"); ALL16("sarw");
  }
}

void _start(void) {
  if (ONLY == 0 || ONLY == 1 || ONLY == 2) divides();
  if (ONLY == 0 || ONLY == 3) shifts();
  if (ONLY == 0 || ONLY == 4) immediates();
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
