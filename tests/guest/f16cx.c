// F16C: VCVTPH2PS (half to single, exact) from registers and memory, 128- and 256-bit, and VCVTPS2PH (single to half)
// under each rounding immediate (nearest = 0, downward = 1, upward = 2, truncation = 3, MXCSR's mode = 4), to a register and to memory. Halves:
// signed zeros, the smallest and largest subnormals and normals, infinities, NaNs with payloads; singles: values that round to the
// half maximum or overflow, underflow to a subnormal half or zero, and signalling and quiet NaNs. Freestanding; build as the other
// guests with -mavx -mf16c.   f16cx [N]   (N: case N only)
typedef unsigned long u64;
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, const u64 *v) { at = 0; text(name); for (int i = 0; i < 4; i++) { text(" "); hex(v[i]); } text("\n"); system_call(1, 1, (long)out, at); }

typedef u64 y256[4] __attribute__((aligned(32)));
// halves: 1 -2 65504 2^-24 | -0 inf NaN(0x7e01) -inf | 0x03ff 2^-14 0x3555 -0.99951 | NaN(0x7d00, signalling) 100 0x0200 -2^-24
static y256 H = {0x00017bffc0003c00ul, 0xfc007e017c008000ul, 0xbbff3555040003fful, 0x8001020056407d00ul};
// singles: 1 65520 1e-8 0.1 | -3.14159 1.5e-5 NaN(quiet, payload) 65519
static y256 S = {0x477ff0003f800000ul, 0x3dcccccd322bcc77ul, 0x377ba882c0490fd0ul, 0x477fef007fc12345ul};
// singles: 2^-25 -1.5*2^-25 65504 -65536 | 1 + 2^-10 + 2^-12 0.33333334 -0 NaN(signalling, payload)
static y256 T = {0xb340000033000000ul, 0xc7800000477fe000ul, 0x3eaaaaab3f802800ul, 0x7f81234580000000ul};

// ymm0 = a, ymm1 = b, ymm2 = a; `code` leaves its result in ymm2, printed whole; or stores to %0 (32 bytes that start as 0xee).
#define Y(name, a, b, code) { y256 r; __asm__ volatile("vmovdqu %1, %%ymm0\n\tvmovdqu %2, %%ymm1\n\tvmovdqu %1, %%ymm2\n\t" code \
  "\n\tvmovdqu %%ymm2, %0\n\tvzeroupper" : "=m"(r) : "m"(a), "m"(b) : "xmm0", "xmm1", "xmm2", "xmm3"); line(name, r); }
#define S16(name, a, code) { y256 r = {~0ul / 255 * 0xee, ~0ul / 255 * 0xee, ~0ul / 255 * 0xee, ~0ul / 255 * 0xee}; \
  __asm__ volatile("vmovdqu %2, %%ymm0\n\t" code "\n\tvzeroupper" : "=m"(r) : "m"(r), "m"(a) : "xmm0"); line(name, r); }
// MXCSR with rounding control `mode` around `code`, restored after
#ifdef __x86_64__
#define SP "rsp"
#else
#define SP "esp"                                           // the stack pointer in the 32-bit build
#endif
#define MX(mode, code) "sub $8, %%" SP "\n\tvstmxcsr (%%" SP ")\n\tvstmxcsr 4(%%" SP ")\n\tandl $0xffff9fff, 4(%%" SP ")\n\torl $" #mode "<<13, 4(%%" SP ")\n\t" \
  "vldmxcsr 4(%%" SP ")\n\t" code "\n\tvldmxcsr (%%" SP ")\n\tadd $8, %%" SP ""

static int run(unsigned n) {
  switch (n) {
  case 0: Y("vcvtph2ps.xmm", H, S, "vcvtph2ps %%xmm0, %%xmm2"); return 1;
  case 1: Y("vcvtph2ps.ymm", H, S, "vcvtph2ps %%xmm0, %%ymm2"); return 1;
  case 2: Y("vcvtph2ps.ymm.high", H, S, "vextractf128 $1, %%ymm0, %%xmm3\n\tvcvtph2ps %%xmm3, %%ymm2"); return 1;
  case 3: Y("vcvtph2ps.mem64", H, S, "vcvtph2ps %1, %%xmm2"); return 1;
  case 4: Y("vcvtph2ps.mem128", H, S, "vcvtph2ps %1, %%ymm2"); return 1;
  case 5: Y("vcvtps2ph.ymm.near", S, T, "vcvtps2ph $0, %%ymm0, %%xmm2"); return 1;
  case 6: Y("vcvtps2ph.ymm.down", S, T, "vcvtps2ph $1, %%ymm0, %%xmm2"); return 1;
  case 7: Y("vcvtps2ph.ymm.up", S, T, "vcvtps2ph $2, %%ymm0, %%xmm2"); return 1;
  case 8: Y("vcvtps2ph.ymm.zero", S, T, "vcvtps2ph $3, %%ymm0, %%xmm2"); return 1;
  case 9: Y("vcvtps2ph.t.near", T, S, "vcvtps2ph $0, %%ymm0, %%xmm2"); return 1;
  case 10: Y("vcvtps2ph.t.up", T, S, "vcvtps2ph $2, %%ymm0, %%xmm2"); return 1;
  case 11: Y("vcvtps2ph.t.zero", T, S, "vcvtps2ph $3, %%ymm0, %%xmm2"); return 1;
  case 12: Y("vcvtps2ph.xmm", S, T, "vcvtps2ph $0, %%xmm0, %%xmm2"); return 1;
  case 13: Y("vcvtps2ph.mxcsr.near", S, T, "vcvtps2ph $4, %%ymm0, %%xmm2"); return 1;
  case 14: Y("vcvtps2ph.mxcsr.down", S, T, MX(1, "vcvtps2ph $4, %%ymm0, %%xmm2")); return 1;
  case 15: Y("vcvtps2ph.mxcsr.zero", T, S, MX(3, "vcvtps2ph $4, %%ymm0, %%xmm2")); return 1;
  case 16: S16("vcvtps2ph.store128", S, "vcvtps2ph $0, %%ymm0, %0"); return 1;
  case 17: S16("vcvtps2ph.store64", T, "vcvtps2ph $2, %%xmm0, %0"); return 1;
  case 18: Y("vcvtps2ph.roundtrip", H, S, "vcvtph2ps %%xmm0, %%ymm3\n\tvcvtps2ph $0, %%ymm3, %%xmm2"); return 1;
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
