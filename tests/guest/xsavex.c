// XSAVE and XRSTOR: the standard-format area (legacy region 0..511, header 512..575, AVX upper halves from 576) for each
// requested-feature bitmap, and XRSTOR's two paths per feature: restore from the area when its XSTATE_BV bit is set, the initial state when
// it is clear. Before every save each component is put in a non-initial state, so the processor's XSTATE_BV (RFBM & XINUSE) equals RFBM.
// The x87 pointers are not printed (the emulator does not keep them). Freestanding; build as the other guests with -mavx -mxsave.   xsavex [N]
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
typedef u64 y256[4] __attribute__((aligned(32)));
static y256 Y0 = {0x0101010102020202ul, 0x0303030304040404ul, 0x0505050506060606ul, 0x0707070708080808ul};
static y256 Y1 = {0x1111111112121212ul, 0x1313131314141414ul, 0x1515151516161616ul, 0x1717171718181818ul};

// Every component away from its initial state: x87 (a value on the stack, a non-default control word), SSE (XMM registers, MXCSR with
// a rounding mode set) and AVX (nonzero upper halves).
static void busy(void) {
  __asm__ volatile("fninit\n\tsub $8, %%rsp\n\tmovw $0x027f, (%%rsp)\n\tfldcw (%%rsp)\n\tfld1\n\tfldpi\n\t"
                   "movl $0x3f80, 4(%%rsp)\n\tvldmxcsr 4(%%rsp)\n\tadd $8, %%rsp\n\t"
                   "vmovdqu %0, %%ymm0\n\tvmovdqu %1, %%ymm1" :: "m"(Y0), "m"(Y1) : "xmm0", "xmm1");   // the x87 stack: every case starts with FNINIT
}
static void calm(void) { __asm__ volatile("fninit\n\tsub $8, %%rsp\n\tmovl $0x1f80, (%%rsp)\n\tvldmxcsr (%%rsp)\n\tadd $8, %%rsp\n\tvzeroupper" ::: "memory"); }
static void save(unsigned mask) { __asm__ volatile("xsave %0" : "+m"(*(unsigned char (*)[1024])area) : "a"(mask), "d"(0)); }
// The fields printed after a save: FCW, FSW, the abridged FTW (FOP masked, which the emulator does not keep) and MXCSR (MXCSR_MASK is
// masked out), XMM0 and XMM1 (160..191), YMM0/YMM1's upper halves (576..607), XSTATE_BV and XCOMP_BV (512..527).
static void show(const char *name) {
  char label[32]; int n = 0; for (const char *c = name; *c; c++) label[n++] = *c; label[n] = 0;
  line(label, word(0) & 0x0000ffffffffffffu, word(24) & 0xffffffffu);
  line("  xmm0", word(160), word(168)); line("  xmm1", word(176), word(184));
  line("  ymmh0", word(576), word(584)); line("  ymmh1", word(592), word(600));
  line("  header", word(512), word(520));
}
// XRSTOR faults on reserved header bits (XSTATE_BV beyond XCR0, a nonzero XCOMP_BV, bytes 528..575): the header made valid after a save.
static void clean(void) { area[512] &= 7; for (int i = 513; i < 576; i++) area[i] = 0; }
static void restore(unsigned mask) { __asm__ volatile("xrstor %0" :: "m"(*(unsigned char (*)[1024])area), "a"(mask), "d"(0)); }
// The registers after a restore, read with ordinary instructions: FCW and MXCSR, then YMM0 and YMM1 whole.
static void registers(const char *name) {
  y256 r0, r1; unsigned short fcw; unsigned mxcsr;
  __asm__ volatile("fnstcw %0\n\tvstmxcsr %1\n\tvmovdqu %%ymm0, %2\n\tvmovdqu %%ymm1, %3" : "=m"(fcw), "=m"(mxcsr), "=m"(r0), "=m"(r1));
  line(name, fcw, mxcsr); line("  ymm0.lo", r0[0], r0[1]); line("  ymm0.hi", r0[2], r0[3]); line("  ymm1.lo", r1[0], r1[1]); line("  ymm1.hi", r1[2], r1[3]);
}
static y256 Z = {0x9999999999999999ul, 0x9999999999999999ul, 0x9999999999999999ul, 0x9999999999999999ul};
// Registers changed after the save, so a restore that does not reach them shows these values.
static void other(void) {
  __asm__ volatile("fninit\n\tsub $8, %%rsp\n\tmovw $0x0e7f, (%%rsp)\n\tfldcw (%%rsp)\n\tmovl $0x5f80, 4(%%rsp)\n\tvldmxcsr 4(%%rsp)\n\tadd $8, %%rsp\n\t"
                   "vmovdqu %0, %%ymm0\n\tvmovdqu %0, %%ymm1" :: "m"(Z) : "xmm0", "xmm1");
}

static int run(unsigned n) {
  switch (n) {
  case 0: fill(0xaa); busy(); save(7); show("xsave.7"); return 1;
  case 1: fill(0xaa); busy(); save(2); show("xsave.sse"); return 1;
  case 2: fill(0xaa); busy(); save(4); show("xsave.avx"); return 1;
  case 3: fill(0xaa); busy(); save(1); show("xsave.x87"); return 1;
  case 4: fill(0xaa); busy(); save(7); clean(); other(); restore(7); registers("xrstor.7"); return 1;
  case 5: fill(0xaa); busy(); save(7); clean(); area[512] &= ~4; other(); restore(7); registers("xrstor.avx-init"); return 1;
  case 6: fill(0xaa); busy(); save(7); clean(); area[512] &= ~2; other(); restore(7); registers("xrstor.sse-init"); return 1;
  case 7: fill(0xaa); busy(); save(7); clean(); area[512] &= ~1; other(); restore(7); registers("xrstor.x87-init"); return 1;
  case 8: fill(0xaa); busy(); save(7); clean(); other(); restore(2); registers("xrstor.rfbm-sse"); return 1;
  case 9: fill(0xaa); busy(); save(7); clean(); other(); restore(4); registers("xrstor.rfbm-avx"); return 1;
  case 10: fill(0xaa); busy(); save(7); clean(); area[512] = 0; other(); restore(7); registers("xrstor.all-init"); return 1;
  // XINUSE: after VZEROUPPER the AVX state is initial, so the processor clears XSTATE_BV bit 2 (a known difference)
  case 11: fill(0xaa); busy(); calm(); save(7); show("xsave.7.initial"); return 1;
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
