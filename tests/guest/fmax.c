// FMA3: VFMADD, VFMSUB, VFNMADD, VFNMSUB, VFMADDSUB and VFMSUBADD in their 132, 213 and 231 forms, packed (256- and
// 128-bit) and scalar. The data makes single rounding visible: (1 + 2^-23)(1 - 2^-23) - 1 is -2^-46 fused and 0 rounded twice, as is
// 3 * 0x3eaaaaab - 1; with an overflowing product, signed zeros, a result at the bottom of the normal range, infinity times a finite
// value, and a NaN with a payload. Freestanding; build as the other guests with -mavx2 -mfma.   fmax [N]   (N: case N only)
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
// floats: 1+2^-23 3 1e30 -0 1.5 2^-126 7 NaN(payload 5) | 1-2^-23 0x3eaaaaab 1e10 0 -2 0.5 inf 1 | -1 -1 1e38 -0 3 -2^-127 -inf 2
static y256 F1 = {0x404000003f800001ul, 0x800000007149f2caul, 0x008000003fc00000ul, 0x7fc0000540e00000ul};
static y256 F2 = {0x3eaaaaab3f7ffffeul, 0x00000000501502f9ul, 0x3f000000c0000000ul, 0x3f8000007f800000ul};
static y256 F3 = {0xbf800000bf800000ul, 0x800000007e967699ul, 0x8040000040400000ul, 0x40000000ff800000ul};
// doubles: 1+2^-52 3 1e300 -0 | 1-2^-52 0x3fd5555555555555 1e10 0 | -1 -1 1e308 -0
static y256 D1 = {0x3ff0000000000001ul, 0x4008000000000000ul, 0x7e37e43c8800759cul, 0x8000000000000000ul};
static y256 D2 = {0x3feffffffffffffeul, 0x3fd5555555555555ul, 0x4202a05f20000000ul, 0x0000000000000000ul};
static y256 D3 = {0xbff0000000000000ul, 0xbff0000000000000ul, 0x7fe1ccf385ebc8a0ul, 0x8000000000000000ul};

// MXCSR with rounding control `mode` around `code`, restored after
#ifdef __x86_64__
#define SP "rsp"
#else
#define SP "esp"                                           // the stack pointer in the 32-bit build
#endif
#define MX(mode, code) "sub $8, %%" SP "\n\tvstmxcsr (%%" SP ")\n\tvstmxcsr 4(%%" SP ")\n\tandl $0xffff9fff, 4(%%" SP ")\n\torl $" #mode "<<13, 4(%%" SP ")\n\t" \
  "vldmxcsr 4(%%" SP ")\n\t" code "\n\tvldmxcsr (%%" SP ")\n\tadd $8, %%" SP ""
// ymm0 = a, ymm1 = b, ymm2 = c; `code` leaves its result in ymm2, which is printed whole.
#define Y(name, a, b, c, code) { y256 r; __asm__ volatile("vmovdqu %1, %%ymm0\n\tvmovdqu %2, %%ymm1\n\tvmovdqu %3, %%ymm2\n\t" code \
  "\n\tvmovdqu %%ymm2, %0\n\tvzeroupper" : "=m"(r) : "m"(a), "m"(b), "m"(c) : "xmm0", "xmm1", "xmm2", "xmm3"); line(name, r); }

static int run(unsigned n) {
  switch (n) {
  // ymm2 = ymm0 * ymm1 + ymm2 (231), and the other orders
  case 0: Y("vfmadd231ps", F1, F2, F3, "vfmadd231ps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 1: Y("vfmadd213ps", F1, F2, F3, "vfmadd213ps %%ymm1, %%ymm0, %%ymm2"); return 1;    // ymm2 = ymm0 * ymm2 + ymm1
  case 2: Y("vfmadd132ps", F1, F2, F3, "vfmadd132ps %%ymm1, %%ymm0, %%ymm2"); return 1;    // ymm2 = ymm2 * ymm1 + ymm0
  case 3: Y("vfmadd231pd", D1, D2, D3, "vfmadd231pd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 4: Y("vfmsub231ps", F1, F2, F3, "vfmsub231ps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 5: Y("vfmsub213pd", D1, D2, D3, "vfmsub213pd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 6: Y("vfnmadd231ps", F1, F2, F3, "vfnmadd231ps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 7: Y("vfnmadd132pd", D1, D2, D3, "vfnmadd132pd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 8: Y("vfnmsub231ps", F1, F2, F3, "vfnmsub231ps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 9: Y("vfnmsub213pd", D1, D2, D3, "vfnmsub213pd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 10: Y("vfmaddsub231ps", F1, F2, F3, "vfmaddsub231ps %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 11: Y("vfmsubadd231pd", D1, D2, D3, "vfmsubadd231pd %%ymm1, %%ymm0, %%ymm2"); return 1;
  case 12: Y("vfmaddsub213pd", D1, D2, D3, "vfmaddsub213pd %%ymm1, %%ymm0, %%ymm2"); return 1;
  // VEX-128: the upper half becomes zero
  case 13: Y("vex128.vfmadd231ps", F1, F2, F3, "vfmadd231ps %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 14: Y("vex128.vfmsub132pd", D1, D2, D3, "vfmsub132pd %%xmm1, %%xmm0, %%xmm2"); return 1;
  // scalar: the low element, the rest of the destination's low half kept, the upper half zero
  case 15: Y("vfmadd231ss", F1, F2, F3, "vfmadd231ss %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 16: Y("vfmadd213sd", D1, D2, D3, "vfmadd213sd %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 17: Y("vfnmsub231sd", D1, D2, D3, "vfnmsub231sd %%xmm1, %%xmm0, %%xmm2"); return 1;
  case 18: Y("vfmsub132ss", F1, F2, F3, "vfmsub132ss %%xmm1, %%xmm0, %%xmm2"); return 1;
  // memory operands
  case 19: Y("vfmadd231ps.mem", F1, F2, F3, "vfmadd231ps %2, %%ymm0, %%ymm2"); return 1;
  case 20: Y("vfmadd231sd.mem", D1, D2, D3, "vfmadd231sd %2, %%xmm0, %%xmm2"); return 1;
  // the MXCSR rounding mode applies to the one rounding
  case 21: Y("vfmadd231ps.down", F1, F2, F3, MX(1, "vfmadd231ps %%ymm1, %%ymm0, %%ymm2")); return 1;
  case 22: Y("vfmadd231pd.up", D1, D2, D3, MX(2, "vfmadd231pd %%ymm1, %%ymm0, %%ymm2")); return 1;
  case 23: Y("vfnmsub231ss.zero", F1, F2, F3, MX(3, "vfnmsub231ss %%xmm1, %%xmm0, %%xmm2")); return 1;
  // an x87 FSCALE (exact; the x87 helper) and an FMA in one block: two helper functions in one unit
  case 24: Y("fscale.vfmadd", D1, D2, D3, "sub $8, %%" SP "\n\tfld1\n\tfld1\n\tfscale\n\tfstpl (%%" SP ")\n\tfstp %%st(0)\n\tvfmadd231pd %%ymm1, %%ymm0, %%ymm2\n\t"
             "vmovsd (%%" SP "), %%xmm3\n\tvblendpd $1, %%ymm3, %%ymm2, %%ymm2\n\tadd $8, %%" SP ""); return 1;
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
