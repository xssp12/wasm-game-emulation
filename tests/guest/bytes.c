// Differential test of the byte-order instructions against the native CPU: BSWAP of 32- and 64-bit registers (also with
// the upper half of the register set), MOVBE loads and stores of 16, 32 and 64 bits (registers and memory around the
// operand compared), and the 16-bit swaps compilers write as ROL $8 or XCHG of the byte halves.
// Each line: <op> <input> -> <result>   (hex)

typedef unsigned long u64;

static char out[1 << 20];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void hex(u64 value) {
  for (int n = 15; n >= 0 && used < sizeof out; n--) out[used++] = "0123456789abcdef"[(value >> (4 * n)) & 15];
}

// Linux system call with up to three arguments (RDI, RSI, RDX); the kernel clobbers RCX and R11.
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}

static u64 state = 0x2545f4914f6cdd1dul;
static u64 next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state; }

static void line(const char *op, u64 in, u64 result) {
  put(op); put(" "); hex(in); put(" -> "); hex(result); put("\n");
}

static void one(u64 x) {
  u64 r;
  r = x; __asm__("bswap %0" : "+r"(r)); line("bswapq", x, r);
  r = x; __asm__("bswap %k0" : "+r"(r)); line("bswapl", x, r);           // writes the low half, zeroes the upper
  // MOVBE loads: the 16-bit form keeps the destination's other bits.
  u64 memory[3] = {~x, x, ~x}, d = 0x1122334455667788ul;
  __asm__("movbe %1, %w0" : "+r"(d) : "m"(*(unsigned short *)&memory[1])); line("movbew-load", x, d);
  d = 0x1122334455667788ul; __asm__("movbe %1, %k0" : "+r"(d) : "m"(*(unsigned *)&memory[1])); line("movbel-load", x, d);
  __asm__("movbe %1, %0" : "=r"(d) : "m"(memory[1])); line("movbeq-load", x, d);
  // MOVBE stores, also at an unaligned address: the bytes around the operand stay.
  unsigned char *bytes = (unsigned char *)memory;
  __asm__ volatile("movbe %w1, %0" : "=m"(*(unsigned short *)(bytes + 9)) : "r"(x)); line("movbew-store", x, memory[1]);
  __asm__ volatile("movbe %k1, %0" : "=m"(*(unsigned *)(bytes + 11)) : "r"(x)); line("movbel-store", x, memory[1]);
  __asm__ volatile("movbe %1, %0" : "=m"(*(u64 *)(bytes + 5)) : "r"(x)); line("movbeq-store", x, memory[0] ^ memory[1]);
  line("movbeq-store-high", x, memory[2]);
  // 16-bit swaps.
  r = x; __asm__("rolw $8, %w0" : "+r"(r)); line("rolw8", x, r);
  r = x; __asm__("xchg %%ah, %%al" : "+a"(r)); line("xchg-ah-al", x, r);
}

// The kernel enters _start with RSP 16-byte aligned (no return address), so realign as a call would.
__attribute__((force_align_arg_pointer)) void _start(void) {
  static const u64 specials[] = {0, ~0ul, 0x0123456789abcdeful, 0x8000000000000000ul, 1, 0xff, 0xff00000000000000ul, 0x00000000ffffffff};
  for (unsigned n = 0; n < sizeof specials / sizeof *specials; n++) one(specials[n]);
  for (int n = 0; n < 400; n++) one(next());
  system_call(1, 1, (long)out, (long)used);
  system_call(60, used >= sizeof out ? 2 : 0, 0, 0);
  __builtin_unreachable();
}
