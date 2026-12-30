// Differential test of x87 state that outlives one block or is read back as a word, compared with the native CPU:
// values kept on the x87 stack across conditional branches (so the stack registers, TOP and the tag word go through the
// CPU state between blocks), several stack slots live at once, FCOMIP/FUCOMIP flags through SETcc, FCOM + FNSTSW AX
// (C0, C2, C3), and FNSTCW/FLDCW with rounding toward zero, down and up for FISTP. Values are chosen so 64-bit and 80-bit
// precision give the same result, with one known exception: "three-slots-taken" computes a*b + a, and for a = 1e300 with
// b = -2.25 or 7.75 the native 80-bit intermediate rounds differently from the emulator's 64-bit one.
// Those two lines differ in the last bit by design; the emulator's value there equals the exact double-precision computation. Freestanding, no libc; the compiler itself emits no x87 (-mgeneral-regs-only).
// Each line: <case> <a> <b> -> <result bytes>

typedef unsigned long u64;
typedef unsigned char u8;

static char out[1 << 17];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(const u8 *data, int count) {
  for (int n = count - 1; n >= 0 && used + 2 < sizeof out; n--) {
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

// One sequence over a and b; result bytes at r, scratch at t; `flag` (0 or 1) selects a branch inside some sequences.
// Every sequence leaves the x87 stack empty.
#define CASE(name, code, bytes) do { \
    u8 r[16] = {0}, t[16] = {0}; \
    __asm__ volatile(code : : [a] "r"(a), [b] "r"(b), [r] "r"(r), [t] "r"(t), [f] "r"(flag) : "rax", "cc", "memory"); \
    put(name); put(flag ? "-taken " : " "); hex((const u8 *)a, 8); put(" "); hex((const u8 *)b, 8); put(" -> "); hex(r, bytes); put("\n"); } while (0)

// 1.5, -2.25, 0.5, 0, -0, 3, 1e300, +inf, a quiet NaN, 2.5, -2.5, 7.75.
static const u64 doubles[] = {0x3ff8000000000000ul, 0xc002000000000000ul, 0x3fe0000000000000ul, 0, 0x8000000000000000ul,
  0x4008000000000000ul, 0x7e37e43c8800759cul, 0x7ff0000000000000ul, 0x7ff8000000000001ul, 0x4004000000000000ul,
  0xc004000000000000ul, 0x401f000000000000ul};

void _start(void) {
  const unsigned nd = sizeof doubles / sizeof doubles[0];
  for (u64 flag = 0; flag < 2; flag++) for (unsigned i = 0; i < nd; i++) for (unsigned j = 0; j < nd; j++) {
    const u64 *a = &doubles[i], *b = &doubles[j];
    // a and b stay on the stack across a branch; the taken path negates st(0) first.
    CASE("branch-sub", "fldl (%[a])\n\tfldl (%[b])\n\ttest %[f], %[f]\n\tjz 1f\n\tfchs\n1:\n\tfsubrp\n\tfstpl (%[r])", 8);
    // Three live slots across two branches.
    CASE("three-slots", "fldl (%[a])\n\tfldl (%[b])\n\tfld %%st(1)\n\ttest %[f], %[f]\n\tjz 1f\n\tfmulp\n\tjmp 2f\n1:\n\tfaddp\n2:\n\t"
                        "faddp\n\tfstpl (%[r])", 8);
    // FUCOMIP / FCOMIP: ZF PF CF through SETcc (e b p, then a ae be ne np).
    CASE("fucomip", "fldl (%[b])\n\tfldl (%[a])\n\tfucomip %%st(1), %%st\n\tfstp %%st(0)\n\tsete 0(%[r])\n\tsetb 1(%[r])\n\tsetp 2(%[r])\n\t"
                    "seta 3(%[r])\n\tsetae 4(%[r])\n\tsetbe 5(%[r])\n\tsetne 6(%[r])\n\tsetnp 7(%[r])", 8);
    CASE("fcomip", "fldl (%[b])\n\tfldl (%[a])\n\tfcomip %%st(1), %%st\n\tfstp %%st(0)\n\tsete 0(%[r])\n\tsetb 1(%[r])\n\tsetp 2(%[r])", 3);
    // FCOM + FNSTSW: C0 (bit 8), C2 (bit 10), C3 (bit 14) of the status word.
    CASE("fcom-fnstsw", "fldl (%[a])\n\tfcoml (%[b])\n\tfnstsw %%ax\n\tfstp %%st(0)\n\tandw $0x4500, %%ax\n\tmovw %%ax, (%[r])", 2);
  }
  for (unsigned i = 0; i < nd; i++) {
    const u64 *a = &doubles[i], *b = &doubles[i], flag = 0;
    // Round toward zero (RC 3), down (RC 1), up (RC 2) for FISTP, then the saved control word back.
    CASE("fistp-rc-zero", "fnstcw (%[t])\n\tmovw (%[t]), %%ax\n\torw $0x0c00, %%ax\n\tmovw %%ax, 2(%[t])\n\tfldcw 2(%[t])\n\t"
                          "fldl (%[a])\n\tfistpll (%[r])\n\tfldcw (%[t])", 8);
    CASE("fistp-rc-down", "fnstcw (%[t])\n\tmovw (%[t]), %%ax\n\tandw $0xf3ff, %%ax\n\torw $0x0400, %%ax\n\tmovw %%ax, 2(%[t])\n\t"
                          "fldcw 2(%[t])\n\tfldl (%[a])\n\tfistpll (%[r])\n\tfldcw (%[t])", 8);
    CASE("fistp-rc-up", "fnstcw (%[t])\n\tmovw (%[t]), %%ax\n\tandw $0xf3ff, %%ax\n\torw $0x0800, %%ax\n\tmovw %%ax, 2(%[t])\n\t"
                        "fldcw 2(%[t])\n\tfldl (%[a])\n\tfistpll (%[r])\n\tfldcw (%[t])", 8);
    CASE("fnstcw", "fnstcw (%[r])", 2);
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
