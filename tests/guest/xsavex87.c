// XSAVE and XRSTOR of the x87 registers: the eight 16-byte slots (bytes 32..159) hold ST0..ST7 in stack order, from TOP,
// as 80-bit values, and XRSTOR puts them back where TOP says. Every value is exact in binary64 (the emulator keeps x87 values as doubles in
// reduced-precision mode, so values that are not would differ for that reason alone). Freestanding; build as the other guests with
// -mavx -mxsave.   xsavex87 [N]
typedef unsigned long u64;
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, u64 a, u64 b) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text("\n"); system_call(1, 1, (long)out, at); }

static unsigned char area[1024] __attribute__((aligned(64)));
static u64 word(unsigned offset) { u64 v = 0; for (int b = 7; b >= 0; b--) v = v << 8 | area[offset + b]; return v; }
static void fill(unsigned char value) { for (int i = 0; i < 1024; i++) area[i] = value; }
static void save(unsigned mask) { __asm__ volatile("xsave %0" : "+m"(*(unsigned char (*)[1024])area) : "a"(mask), "d"(0)); }
static void restore(unsigned mask) { __asm__ volatile("xrstor %0" :: "m"(*(unsigned char (*)[1024])area), "a"(mask), "d"(0)); }
static void clean(void) { area[512] &= 7; for (int i = 513; i < 576; i++) area[i] = 0; }
static const u64 values[3] = {0x3ff0000000000000ul, 0x4004000000000000ul, 0xbfd8000000000000ul};   // 1.0, 2.5, -0.375
// FNINIT, then the three values pushed: ST0 = -0.375, ST1 = 2.5, ST2 = 1.0, TOP = 5
static void three(void) {
  __asm__ volatile("fninit\n\tfldl %0\n\tfldl %1\n\tfldl %2" :: "m"(values[0]), "m"(values[1]), "m"(values[2]));
}
// FSW and FCW, then the slots: the first `count` slots' low 8 bytes and their sign/exponent words
static void slots(const char *name, int count) {
  line(name, word(0) & 0xffffffffffffu, 0);
  for (int k = 0; k < count; k++) line("  slot", word(32 + 16 * k), word(40 + 16 * k) & 0xffff);
}
// the stack after a restore, popped as doubles, with FSW before
static void pops(const char *name, int count) {
  unsigned short fsw; __asm__ volatile("fnstsw %0" : "=m"(fsw)); line(name, fsw, 0);
  for (int k = 0; k < count; k++) { u64 bits; __asm__ volatile("fstpl %0" : "=m"(bits)); line("  st", bits, 0); }
}
static int run(unsigned n) {
  switch (n) {
  case 0: fill(0xaa); three(); save(1); slots("save.x87", 4); return 1;
  case 1: fill(0xaa); three(); save(7); slots("save.all", 4); return 1;
  // two values popped after the push: TOP = 7, ST0 = 1.0; the other slots keep their (empty-tagged) contents
  case 2: fill(0xaa); three(); __asm__ volatile("fstp %%st(0)\n\tfstp %%st(0)" ::: "memory"); save(1); slots("save.top7", 2); return 1;
  case 3: fill(0xaa); three(); save(7); clean(); __asm__ volatile("fninit\n\tfld1\n\tfld1" ::: "memory"); restore(1); pops("restore.x87", 3); return 1;
  case 4: fill(0xaa); three(); save(7); clean(); __asm__ volatile("fninit\n\tfld1" ::: "memory"); restore(6); pops("restore.not-x87", 1); return 1;
  case 5: fill(0xaa); three(); save(7); clean(); area[512] &= ~1; restore(1); pops("restore.x87-init", 0); return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
