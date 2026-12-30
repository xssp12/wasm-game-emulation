// Which bytes FXSAVE writes: the area is filled with 0x5a, then with 0xa5, before each save; a byte counts as written when it
// changed under either fill (no value equals both). Prints the written ranges over bytes 0..639 (the 512-byte area and 128 bytes after it).
// Freestanding; build as the other guests.   fxbytes [N]   0: FXSAVE   1: FXSAVE with REX.W (FXSAVE64)
typedef unsigned long u64;
static long system_call(long number, long first, long second, long third) {
  long result; __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[512]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void decimal(unsigned v) { char d[12]; int n = 0; do d[n++] = '0' + v % 10; while (v /= 10); while (n) out[at++] = d[--n]; }
static unsigned char area[1024] __attribute__((aligned(64)));
static unsigned char written[640];
static void save(int wide) {
  if (wide) __asm__ volatile("fxsave64 %0" : "+m"(*(unsigned char (*)[512])area));
  else __asm__ volatile("fxsave %0" : "+m"(*(unsigned char (*)[512])area));
}
static const unsigned char fills[2] = {0x5a, 0xa5};
static int run(unsigned n) {
  if (n > 1) return 0;
  unsigned spot;
  for (spot = 0; spot < 640; spot++) written[spot] = 0;
  for (unsigned f = 0; f < sizeof fills; f++) {
    for (spot = 0; spot < 640; spot++) area[spot] = fills[f];
    save((int)n);
    for (spot = 0; spot < 640; spot++) written[spot] |= area[spot] != fills[f];
  }
  at = 0; text(n ? "fxsave64" : "fxsave"); text(" written");
  for (int i = 0; i < 640;) {
    if (!written[i]) { i++; continue; }
    int j = i; while (j < 640 && written[j]) j++;
    text(" "); decimal((unsigned)i); text(".."); decimal((unsigned)j - 1); i = j;
  }
  text("\n"); system_call(1, 1, (long)out, at);
  return 1;
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
