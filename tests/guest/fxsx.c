// FXSAVE and FXRSTOR: the 512-byte image's fields as one instruction writes or reads them. Each case sets a known state,
// saves or restores it, prints the fields and leaves the state clean (FNINIT, the default MXCSR, EMMS). Fields the emulator does not keep are not
// printed in the main cases: the x87 instruction and data pointers and opcode (bytes 6..23), the sticky exception flags. The reserved bytes,
// MXCSR_MASK and an MMX value in a slot have cases of their own, since x87 in double precision may differ there from hardware.
// Freestanding; build as the other guests.   fxsx [N]   (N: case N only)
typedef unsigned long u64;
typedef unsigned short u16;
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, u64 a, u64 b) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text("\n"); system_call(1, 1, (long)out, at); }

static unsigned char fx[512] __attribute__((aligned(16))), fy[512] __attribute__((aligned(16)));
static u64 word(const unsigned char *p, int offset, int bytes) { u64 v = 0; for (int n = bytes - 1; n >= 0; n--) v = v << 8 | p[offset + n]; return v; }
static void put(unsigned char *p, int offset, int bytes, u64 v) { for (int n = 0; n < bytes; n++) p[offset + n] = (unsigned char)(v >> (8 * n)); }
static void fill(unsigned char *p, unsigned char v) { for (int n = 0; n < 512; n++) p[n] = v; }
static void clean(void) { unsigned m = 0x1f80; __asm__ volatile("fninit\n\temms\n\tldmxcsr %0" :: "m"(m)); }
static void save(unsigned char *p) { __asm__ volatile("fxsave %0" : "+m"(*(unsigned char (*)[512])p)); }
static void restore(unsigned char *p) { __asm__ volatile("fxrstor %0" :: "m"(*(unsigned char (*)[512])p)); }
// FCW, FSW, abridged FTW, MXCSR without its sticky flags
static void controls(const char *name, const unsigned char *p) { line(name, word(p, 0, 2) << 32 | word(p, 2, 2) << 16 | word(p, 4, 1), word(p, 24, 4) & 0xffc0); }
static void slots(const char *name, const unsigned char *p, int count) {
  char label[16];
  for (int slot = 0; slot < count; ++slot) {
    int n = 0; for (const char *c = name; *c; c++) label[n++] = *c; label[n++] = '.'; label[n++] = (char)('0' + slot); label[n] = 0;
    line(label, word(p, 32 + 16 * slot, 8), word(p, 40 + 16 * slot, 2));
  }
}
static const double values[4] = {2.5, -3.0, 0.0, 1.0};
static const u64 xmm[32] = {
  0x0011223344556677, 0x8899aabbccddeeff, 0x0102030405060708, 0x1112131415161718, 0x2122232425262728, 0x3132333435363738,
  0x4142434445464748, 0x5152535455565758, 0x6162636465666768, 0x7172737475767778, 0x8182838485868788, 0x9192939495969798,
  0xa1a2a3a4a5a6a7a8, 0xb1b2b3b4b5b6b7b8, 0xc1c2c3c4c5c6c7c8, 0xd1d2d3d4d5d6d7d8, 0xe1e2e3e4e5e6e7e8, 0xf1f2f3f4f5f6f7f8,
  0x0f0e0d0c0b0a0908, 0x1f1e1d1c1b1a1918, 0x2f2e2d2c2b2a2928, 0x3f3e3d3c3b3a3938, 0x4f4e4d4c4b4a4948, 0x5f5e5d5c5b5a5958,
  0x6f6e6d6c6b6a6968, 0x7f7e7d7c7b7a7978, 0x8f8e8d8c8b8a8988, 0x9f9e9d9c9b9a9998, 0xafaeadacabaaa9a8, 0xbfbebdbcbbbab9b8,
  0xcfcecdcccbcac9c8, 0xdfdedddcdbdad9d8};
static void loadxmm(void) {
  __asm__ volatile("movdqu 0(%0), %%xmm0\n\tmovdqu 16(%0), %%xmm1\n\tmovdqu 32(%0), %%xmm2\n\tmovdqu 48(%0), %%xmm3\n\t"
                   "movdqu 64(%0), %%xmm4\n\tmovdqu 80(%0), %%xmm5\n\tmovdqu 96(%0), %%xmm6\n\tmovdqu 112(%0), %%xmm7\n\t"
                   "movdqu 128(%0), %%xmm8\n\tmovdqu 144(%0), %%xmm9\n\tmovdqu 160(%0), %%xmm10\n\tmovdqu 176(%0), %%xmm11\n\t"
                   "movdqu 192(%0), %%xmm12\n\tmovdqu 208(%0), %%xmm13\n\tmovdqu 224(%0), %%xmm14\n\tmovdqu 240(%0), %%xmm15" :: "r"(xmm) : "memory");
}
static void zeroxmm(void) {
  __asm__ volatile("pxor %%xmm0, %%xmm0\n\tpxor %%xmm1, %%xmm1\n\tpxor %%xmm2, %%xmm2\n\tpxor %%xmm3, %%xmm3\n\tpxor %%xmm4, %%xmm4\n\t"
                   "pxor %%xmm5, %%xmm5\n\tpxor %%xmm6, %%xmm6\n\tpxor %%xmm7, %%xmm7\n\tpxor %%xmm8, %%xmm8\n\tpxor %%xmm9, %%xmm9\n\t"
                   "pxor %%xmm10, %%xmm10\n\tpxor %%xmm11, %%xmm11\n\tpxor %%xmm12, %%xmm12\n\tpxor %%xmm13, %%xmm13\n\t"
                   "pxor %%xmm14, %%xmm14\n\tpxor %%xmm15, %%xmm15" ::: "memory");
}
static void push4(void) { __asm__ volatile("fldl 0(%0)\n\tfldl 8(%0)\n\tfldl 16(%0)\n\tfldl 24(%0)" :: "r"(values) : "memory"); }

static void ctrl(void) {
  u16 cw = 0x0b7f; unsigned m = 0x3f80;
  clean(); __asm__ volatile("fldcw %0\n\tldmxcsr %1" :: "m"(cw), "m"(m)); fill(fx, 0x5a); save(fx); clean();
  controls("ctrl", fx);
}
static void stack(void) {
  clean(); push4(); fill(fx, 0x5a); save(fx); clean();
  controls("stack", fx); slots("stack", fx, 4);
}
static void xmmimage(void) {
  clean(); loadxmm(); fill(fx, 0x5a); save(fx); zeroxmm(); clean();
  char label[8] = "xmm00";
  for (int i = 0; i < 16; i++) { label[3] = (char)('0' + i / 10); label[4] = (char)('0' + i % 10); line(label, word(fx, 160 + 16 * i, 8), word(fx, 168 + 16 * i, 8)); }
}
static void rstor(void) {
  u16 cw, sw; unsigned m; u64 lo, hi; double top;
  clean(); fill(fx, 0); save(fx);
  put(fx, 0, 2, 0x0f7f); put(fx, 2, 2, 0x3800); put(fx, 4, 1, 0x80); put(fx, 24, 4, 0x7f80);     // FCW, TOP = 7, ST0 (physical 7) valid, RC = 11
  put(fx, 32, 8, 0xc000000000000000); put(fx, 40, 2, 0x3fff);                                     // ST0 = 1.5
  put(fx, 160 + 48, 8, 0x0123456789abcdef); put(fx, 168 + 48, 8, 0xfedcba9876543210);            // XMM3
  restore(fx);
  __asm__ volatile("fnstcw %0\n\tfnstsw %1\n\tstmxcsr %2\n\tmovq %%xmm3, %3\n\tpextrq $1, %%xmm3, %4\n\tfstpl %5"
                   : "=m"(cw), "=m"(sw), "=m"(m), "=r"(lo), "=r"(hi), "=m"(top));
  clean(); zeroxmm();
  u64 bits; __builtin_memcpy(&bits, &top, 8);
  line("rstor.ctl", (u64)cw << 32 | (u64)(sw & 0x3800) << 16 | (m & 0xffc0), bits);
  line("rstor.xmm3", lo, hi);
}
static void roundtrip(void) {
  clean(); loadxmm(); push4(); fill(fx, 0); fill(fy, 0); save(fx); clean(); zeroxmm();
  restore(fx); save(fy); clean(); zeroxmm();
  u64 same = 0;
  same |= (u64)(word(fx, 0, 2) == word(fy, 0, 2)) << 0 | (u64)(word(fx, 2, 2) == word(fy, 2, 2)) << 1 | (u64)(word(fx, 4, 1) == word(fy, 4, 1)) << 2;
  same |= (u64)((word(fx, 24, 4) & 0xffc0) == (word(fy, 24, 4) & 0xffc0)) << 3;
  for (int slot = 0; slot < 8; ++slot) same |= (u64)(word(fx, 32 + 16 * slot, 8) == word(fy, 32 + 16 * slot, 8) && word(fx, 40 + 16 * slot, 2) == word(fy, 40 + 16 * slot, 2)) << (8 + slot);
  for (int r = 0; r < 16; ++r) same |= (u64)(word(fx, 160 + 16 * r, 8) == word(fy, 160 + 16 * r, 8) && word(fx, 168 + 16 * r, 8) == word(fy, 168 + 16 * r, 8)) << (16 + r);
  line("roundtrip", same, word(fy, 32, 8));
}
static void wide(void) {
  clean(); loadxmm(); fill(fx, 0x5a);
  __asm__ volatile("fxsave64 %0" : "+m"(*(unsigned char (*)[512])fx)); zeroxmm(); clean();
  controls("fxsave64", fx); line("fxsave64.xmm15", word(fx, 160 + 240, 8), word(fx, 168 + 240, 8));
}
static void reserved(void) {
  clean(); __asm__ volatile("fld1"); fill(fx, 0xa5); save(fx); clean();
  u64 r416 = 0, r464 = 0; for (int n = 416; n < 464; n++) r416 = r416 * 31 + fx[n]; for (int n = 464; n < 512; n++) r464 = r464 * 31 + fx[n];
  line("reserved.slot", word(fx, 42, 6), word(fx, 32 + 16 * 7 + 10, 6)); line("reserved.tail", r416, r464);
}
static void mask(void) { clean(); fill(fx, 0); save(fx); line("mxcsrmask", word(fx, 28, 4), 0); }
static void mmx(void) {
  u64 v = 0x0123456789abcdef;
  clean(); __asm__ volatile("movq %0, %%mm0" :: "m"(v)); fill(fx, 0); save(fx); clean();
  line("mmx.slot0", word(fx, 32, 8), word(fx, 40, 2));
}

// FXSAVE and FXRSTOR on a page the process has just mapped (its first access is the FXSAVE), straddling into a second fresh page.
static long system_call6(long number, long a, long b, long c, long d, long e, long f) {
  long result; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return result;
}
static void fresh(void) {
  unsigned char *page = (unsigned char *)system_call6(9, 0, 8192, 3, 0x22, -1, 0);                // mmap RW, private anonymous
  unsigned char *area = page + 4096 - 256;                                                        // 256 bytes on each page
  u16 cw = 0x0b7f;
  clean(); loadxmm(); __asm__ volatile("fldcw %0" :: "m"(cw)); save(area); zeroxmm(); clean();
  controls("fresh", area); line("fresh.xmm15", word(area, 400, 8), word(area, 408, 8));
  put(area, 0, 2, 0x0c7f); restore(area); __asm__ volatile("fnstcw %0" : "=m"(cw)); clean(); zeroxmm();
  line("fresh.rstor", cw, 0);
  system_call(11, (long)page, 8192, 0);                                                           // munmap
}
// Five FXSAVEs in one basic block (one translated unit, about 650 IR nodes): each image's control words and one XMM register.
static unsigned char five[5][512] __attribute__((aligned(16)));
static void fives(void) {
  u16 cw = 0x0b7f; clean(); loadxmm(); __asm__ volatile("fldcw %0" :: "m"(cw));
  __asm__ volatile("fxsave 0(%0)\n\tfxsave 512(%0)\n\tfxsave 1024(%0)\n\tfxsave 1536(%0)\n\tfxsave 2048(%0)" :: "r"(five) : "memory");
  zeroxmm(); clean();
  static const char names[5][8] = {"five.0", "five.1", "five.2", "five.3", "five.4"};   // no pointers: nothing relocates them here
  for (unsigned image = 0; image != 5; image++)
    line(names[image], word(five[image], 0, 2) << 32 | (word(five[image], 24, 4) & 0xffc0), word(five[image], 160 + 16 * 7, 8));
}
static int run(unsigned n) {
  switch (n) {
  case 0: ctrl(); return 1; case 1: stack(); return 1; case 2: xmmimage(); return 1; case 3: rstor(); return 1; case 4: roundtrip(); return 1;
  case 5: wide(); return 1; case 6: reserved(); return 1; case 7: mask(); return 1; case 8: mmx(); return 1; case 9: fresh(); return 1; case 10: fives(); return 1;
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
