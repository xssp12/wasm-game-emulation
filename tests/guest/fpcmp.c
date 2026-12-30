// Differential test of SSE scalar compares (UCOMISD, COMISD, UCOMISS, COMISS), compared with the native CPU. Every ordered pair
// of a value set with signed zeros, the largest finite value, infinities, a denormal, a quiet and a signalling NaN. Each case
// reads the result two ways: the arithmetic flags as pushed by PUSHFQ (CF PF AF ZF SF OF), and the eight conditions compilers
// branch on after a compare (E NE B BE A AE P NP) through SETcc. The memory-operand form is covered once per pair as well.
// Freestanding, no libc; SSE appears only inside the inline assembly.
// Each line: <insn> <a> <b> -> flags <hex> set <e ne b be a ae p np>   (a is xmm0, the first x86 operand compared)

typedef unsigned long u64;
typedef unsigned char u8;

static char out[1 << 17];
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

// The arithmetic flags in RFLAGS: CF(0) PF(2) AF(4) ZF(6) SF(7) OF(11).
#define ARITHMETIC_FLAGS 0x8d5ul

// xmm0 <- *a, xmm1 <- *b; the compare; RFLAGS -> flags. A second compare of the same pair feeds the SETcc reads, so each read
// sees the flags exactly as the compare left them.
#define COMPARE(name, insn, load, a, b, width) do { \
    unsigned long flags; u8 set[8];                     /* the flags register's width: 32 bits in the 32-bit build */ \
    __asm__ volatile(load " (%[pa]), %%xmm0\n\t" load " (%[pb]), %%xmm1\n\t" insn "\n\tpushf\n\tpop %[f]" \
      : [f] "=r"(flags) : [pa] "r"(a), [pb] "r"(b) : "xmm0", "xmm1", "cc", "memory"); \
    __asm__ volatile(load " (%[pa]), %%xmm0\n\t" load " (%[pb]), %%xmm1\n\t" insn "\n\t" \
      "sete 0(%[s])\n\tsetne 1(%[s])\n\tsetb 2(%[s])\n\tsetbe 3(%[s])\n\tseta 4(%[s])\n\tsetae 5(%[s])\n\tsetp 6(%[s])\n\tsetnp 7(%[s])" \
      : : [pa] "r"(a), [pb] "r"(b), [s] "r"(set) : "xmm0", "xmm1", "cc", "memory"); \
    put(name); put(" "); hex(*(a), width); put(" "); hex(*(b), width); put(" -> flags "); hex(flags & ARITHMETIC_FLAGS, 3); \
    put(" set"); for (int n = 0; n < 8; n++) { put(set[n] ? " 1" : " 0"); } put("\n"); } while (0)

// Doubles: 1.5, -2.25, 1/3, 0, -0, 1e308, the largest finite value, +inf, -inf, the smallest denormal, a quiet NaN, a signalling NaN.
static const u64 doubles[] = {0x3ff8000000000000ul, 0xc002000000000000ul, 0x3fd5555555555555ul, 0, 0x8000000000000000ul,
  0x7fe1ccf385ebc8a0ul, 0x7feffffffffffffful, 0x7ff0000000000000ul, 0xfff0000000000000ul, 1, 0x7ff8000000000001ul,
  0x7ff4000000000000ul};
// Floats, the same kinds.
static const u64 floats[] = {0x3fc00000u, 0xc0100000u, 0x3eaaaaabu, 0, 0x80000000u, 0x7e967699u, 0x7f7fffffu, 0x7f800000u,
  0xff800000u, 1, 0x7fc00001u, 0x7fa00000u};

void _start(void) {
  const unsigned nd = sizeof doubles / sizeof doubles[0], nf = sizeof floats / sizeof floats[0];
  for (unsigned i = 0; i < nd; i++) for (unsigned j = 0; j < nd; j++) {
    const u64 *a = &doubles[i], *b = &doubles[j];
    COMPARE("ucomisd", "ucomisd %%xmm1, %%xmm0", "movsd", a, b, 16);
    COMPARE("comisd", "comisd %%xmm1, %%xmm0", "movsd", a, b, 16);
    COMPARE("ucomisd-mem", "ucomisd (%[pb]), %%xmm0", "movsd", a, b, 16);
  }
  for (unsigned i = 0; i < nf; i++) for (unsigned j = 0; j < nf; j++) {
    const u64 *a = &floats[i], *b = &floats[j];
    COMPARE("ucomiss", "ucomiss %%xmm1, %%xmm0", "movss", a, b, 8);
    COMPARE("comiss", "comiss %%xmm1, %%xmm0", "movss", a, b, 8);
    COMPARE("comiss-mem", "comiss (%[pb]), %%xmm0", "movss", a, b, 8);
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
