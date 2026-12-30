// BMI1, BMI2 and LZCNT: ANDN, BEXTR, BLSI, BLSMSK, BLSR, TZCNT, LZCNT, BZHI, PDEP, PEXT, MULX, RORX, SARX, SHLX and
// SHRX at 32 and 64 bits, each printing its result and the arithmetic flags it defines (CF, ZF, SF, OF; the others are undefined or
// unaffected and masked out). Inputs include zero, all ones, start/length and index fields past the operand width, and shift counts
// that wrap. Freestanding; build as the other guests with -mbmi -mbmi2 -mlzcnt.   bmix [N]   (N: case N only)
typedef unsigned long u64;
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, u64 a, u64 b, u64 c) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text(" "); hex(c); text("\n"); system_call(1, 1, (long)out, at); }

// The flags an instruction defines, from PUSHF: CF (bit 0), ZF (6), SF (7), OF (11), under `mask`.
#define CF 0x1ul
#define ZF 0x40ul
#define SF 0x80ul
#define OF 0x800ul
// r (zeroed first) = code(x, y), with rdx preset to `d` (MULX's implicit source); CF, ZF, SF and OF start set (an ADD that overflows sets OF, then SAHF
// the others: no POPF, which the capture layer does not take as a block terminal) and are printed under mask.
#define B(name, x, y, d, mask, code) { u64 r, f, h; __asm__ volatile("xor %k0, %k0\n\tmov $0x7f, %%al\n\tadd $1, %%al\n\tmov $0xff, %%ah\n\tsahf\n\t" code \
  "\n\tpushf\n\tpop %1" : "=&r"(r), "=&r"(f), "=&d"(h) : "r"((u64)(x)), "r"((u64)(y)), "2"((u64)(d)) : "rax", "cc"); line(name, r, f & (mask), h); }
#define ALL (CF | ZF | SF | OF)

static int bmi1(unsigned n) {
  switch (n) {
  case 0: B("andn", 0xff00ff00f0f0f0f0ul, 0x123456789abcdef0ul, 0, ALL, "andn %4, %3, %0"); return 1;
  case 1: B("andn32.zero", 0xfffffffful, 0x1234ul, 0, ALL, "andn %k4, %k3, %k0"); return 1;
  case 2: B("bextr", 0x123456789abcdef0ul, 0x0c08ul, 0, ZF | CF | OF, "bextr %4, %3, %0"); return 1;
  case 3: B("bextr.start", 0x123456789abcdef0ul, 0x1050ul, 0, ZF | CF | OF, "bextr %4, %3, %0"); return 1;
  case 4: B("bextr.length", 0x823456789abcdef0ul, 0xff04ul, 0, ZF | CF | OF, "bextr %4, %3, %0"); return 1;
  case 5: B("bextr32", 0x9abcdef0ul, 0x1810ul, 0, ZF | CF | OF, "bextr %k4, %k3, %k0"); return 1;
  case 6: B("blsi", 0x12345678000000a0ul, 0, 0, ALL, "blsi %3, %0"); return 1;
  case 7: B("blsi.zero", 0, 0, 0, ALL, "blsi %3, %0"); return 1;
  case 8: B("blsmsk", 0x8000000000000000ul, 0, 0, ALL, "blsmsk %3, %0"); return 1;
  case 9: B("blsmsk.zero", 0, 0, 0, ALL, "blsmsk %3, %0"); return 1;
  case 10: B("blsr", 0x00000000000000f0ul, 0, 0, ALL, "blsr %3, %0"); return 1;
  case 11: B("blsr32", 0x80000000ul, 0, 0, ALL, "blsr %k3, %k0"); return 1;
  case 12: B("tzcnt.zero", 0, 0, 0, CF | ZF, "tzcnt %3, %0"); return 1;
  case 13: B("tzcnt32", 0x00f00000ul, 0, 0, CF | ZF, "tzcnt %k3, %k0"); return 1;
  case 14: B("tzcnt.one", 1, 0, 0, CF | ZF, "tzcnt %3, %0"); return 1;
  case 15: B("lzcnt", 0x0000100000000000ul, 0, 0, CF | ZF, "lzcnt %3, %0"); return 1;
  case 16: B("lzcnt32.zero", 0, 0, 0, CF | ZF, "lzcnt %k3, %k0"); return 1;
  case 17: B("tzcnt16", 0x8000ul, 0, 0, CF | ZF, "tzcnt %w3, %w0"); return 1;
  default: return 0;
  }
}

static int bmi2(unsigned n) {
  switch (n) {
  case 18: B("bzhi", 0xffffffffffffffful, 20, 0, ALL, "bzhi %4, %3, %0"); return 1;
  case 19: B("bzhi.past", 0x8123456789abcdeful, 200, 0, ALL, "bzhi %4, %3, %0"); return 1;
  case 20: B("bzhi32.past", 0x89abcdeful, 0x120, 0, ALL, "bzhi %k4, %k3, %k0"); return 1;
  case 21: B("bzhi.zero", 0x123ul, 0x100, 0, ALL, "bzhi %4, %3, %0"); return 1;
  case 22: B("pdep", 0x00000000000000b5ul, 0xf0f0f0f00ff00ff0ul, 0, ALL, "pdep %4, %3, %0"); return 1;
  case 23: B("pdep32", 0xfffffffful, 0x80000001ul, 0, ALL, "pdep %k4, %k3, %k0"); return 1;
  case 24: B("pext", 0x123456789abcdef0ul, 0xf0f0f0f00ff00ff0ul, 0, ALL, "pext %4, %3, %0"); return 1;
  case 25: B("pext.all", 0x123456789abcdef0ul, ~0ul, 0, ALL, "pext %4, %3, %0"); return 1;
  case 26: B("pext32", 0x9abcdef0ul, 0x0000fffful, 0, ALL, "pext %k4, %k3, %k0"); return 1;
  case 27: B("mulx", 0xfedcba9876543210ul, 0, 0x0123456789abcdeful, ALL, "mulx %3, %0, %2"); return 1;
  case 28: B("mulx32", 0xfffffffful, 0, 0xfffffffful, ALL, "mulx %k3, %k0, %k2"); return 1;
  case 29: B("rorx", 0x123456789abcdef0ul, 0, 0, ALL, "rorx $13, %3, %0"); return 1;
  case 30: B("rorx32", 0x9abcdef0ul, 0, 0, ALL, "rorx $5, %k3, %k0"); return 1;
  case 31: B("sarx", 0x8000000000000000ul, 65, 0, ALL, "sarx %4, %3, %0"); return 1;
  case 32: B("sarx32", 0x80000000ul, 33, 0, ALL, "sarx %k4, %k3, %k0"); return 1;
  case 33: B("shlx", 0x123456789abcdef0ul, 64, 0, ALL, "shlx %4, %3, %0"); return 1;
  case 34: B("shrx", 0x123456789abcdef0ul, 4, 0, ALL, "shrx %4, %3, %0"); return 1;
  case 35: B("shrx32", 0x9abcdef0ul, 40, 0, ALL, "shrx %k4, %k3, %k0"); return 1;
  // the 32-bit forms with the 64-bit registers' upper halves set: only the low 32 bits of the mask and source count
  case 36: B("pdep32.upper", ~0ul, 0xffff0000000000f0ul, 0, ALL, "pdep %k4, %k3, %k0"); return 1;
  case 37: B("pext32.upper", 0xffffffff000000a5ul, 0xffff00000000000ful, 0, ALL, "pext %k4, %k3, %k0"); return 1;
  default: return 0;
  }
}

static int run(unsigned n) { return n < 18 ? bmi1(n) : bmi2(n); }
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
