// AVX masked moves and AVX2 gathers: VMASKMOVPS/PD and VPMASKMOVD/Q loads and stores (the mask's sign bits pick the
// elements; a masked-off element is neither read nor written, so a load beside an inaccessible page does not fault and a store leaves
// memory unchanged there), and VGATHERDPS/DPD/QPS/QPD, VPGATHERDD/DQ/QD/QQ with mixed masks, negative indices, every scale, and the mask
// register cleared afterwards. Freestanding; build as the other guests with -mavx2.   vmaskx [N]   (N: case N only)
typedef unsigned long u64;
static long system_call6(long number, long a, long b, long c, long d, long e, long f) {
  long result; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return result;
}
static long system_call(long number, long a, long b, long c) { return system_call6(number, a, b, c, 0, 0, 0); }
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, const u64 *v) { at = 0; text(name); for (int i = 0; i < 4; i++) { text(" "); hex(v[i]); } text("\n"); system_call(1, 1, (long)out, at); }

typedef u64 y256[4] __attribute__((aligned(32)));
static y256 V = {0x1111111122222222ul, 0x3333333344444444ul, 0x5555555566666666ul, 0x7777777788888888ul};
// sign bits per dword: 1 0 1 1 0 0 1 0 | per qword: 1 0 0 1
static y256 MD = {0x0000000080000000ul, 0xfffffffff0000001ul, 0x000000017fffffffl, 0x00000000c0000000ul};
static y256 MQ = {0x8000000000000000ul, 0x7ffffffffffffffful, 0x0000000000000001ul, 0xffffffffffffffffl};
static unsigned table[256] __attribute__((aligned(32)));   // the gathers' base is &table[128]
// dword indices: 0 5 -3 31 17 2 24 1 | qword indices: 3 -7 10 0
static y256 ID = {0x0000000500000000ul, 0x0000001ffffffffdul, 0x0000000200000011ul, 0x0000000100000018ul};
static y256 IQ = {0x0000000000000003ul, 0xfffffffffffffff9ul, 0x000000000000000aul, 0x0000000000000000ul};
static y256 ONES = {~0ul, ~0ul, ~0ul, ~0ul};
// only dwords 0, 2 and 3 (the low 16 bytes): for the accesses beside the inaccessible page
static y256 MLO = {0x0000000080000000ul, 0xffffffff80000000ul, 0, 0};
// only dword 0: for the accesses whose masked-off elements in the same 16 bytes are on the inaccessible page
static y256 M0 = {0x0000000080000000ul, 0, 0, 0};

// ymm0 = a, ymm1 = b (the mask), ymm2 = 0xee bytes; `code` leaves its result in ymm2, printed whole; the second line is ymm1 after.
#define Y(name, a, b, code) { y256 r, m; __asm__ volatile("vmovdqu %2, %%ymm0\n\tvmovdqu %3, %%ymm1\n\tvpcmpeqd %%ymm2, %%ymm2, %%ymm2\n\t" \
  "vpsrld $1, %%ymm2, %%ymm2\n\t" code "\n\tvmovdqu %%ymm2, %0\n\tvmovdqu %%ymm1, %1\n\tvzeroupper" : "=m"(r), "=m"(m) : "m"(a), "m"(b) \
  : "xmm0", "xmm1", "xmm2", "memory"); line(name, r); line("  mask", m); }
// A masked store into 32 bytes of 0xee at `to`; the 32 bytes printed.
#define S(name, a, b, to, code) { unsigned char *t = (unsigned char *)(to); for (int i = 0; i < 32; i++) t[i] = 0xee; \
  __asm__ volatile("vmovdqu %0, %%ymm0\n\tvmovdqu %1, %%ymm1\n\t" code "\n\tvzeroupper" :: "m"(a), "m"(b), "r"(t) : "xmm0", "xmm1", "memory"); \
  y256 r; for (int i = 0; i < 4; i++) { r[i] = 0; for (int k = 7; k >= 0; k--) r[i] = r[i] << 8 | t[8 * i + k]; } line(name, r); }
// A gather: ymm3 = the indices, ymm1 = the mask, ymm2 = all ones (the elements a clear mask bit keeps), the base &table[128] in %4.
#define G(name, index, mask, code) { y256 r, m; __asm__ volatile("vmovdqu %2, %%ymm3\n\tvmovdqu %3, %%ymm1\n\tvpcmpeqd %%ymm2, %%ymm2, %%ymm2\n\t" \
  code "\n\tvmovdqu %%ymm2, %0\n\tvmovdqu %%ymm1, %1\n\tvzeroupper" : "=m"(r), "=m"(m) : "m"(index), "m"(mask), "r"(table + 128) \
  : "xmm1", "xmm2", "xmm3", "memory"); line(name, r); line("  mask", m); }

static unsigned char *pages;   // two pages; the second inaccessible for the fault cases
static int run(unsigned n) {
  switch (n) {
  case 0: Y("vmaskmovps.load", V, MD, "vmaskmovps %2, %%ymm1, %%ymm2"); return 1;
  case 1: Y("vmaskmovpd.load", V, MQ, "vmaskmovpd %2, %%ymm1, %%ymm2"); return 1;
  case 2: Y("vpmaskmovd.load", V, MD, "vpmaskmovd %2, %%ymm1, %%ymm2"); return 1;
  case 3: Y("vpmaskmovq.load", V, MQ, "vpmaskmovq %2, %%ymm1, %%ymm2"); return 1;
  case 4: Y("vex128.vmaskmovps.load", V, MD, "vmaskmovps %2, %%xmm1, %%xmm2"); return 1;
  case 5: S("vmaskmovps.store", V, MD, pages, "vmaskmovps %%ymm0, %%ymm1, (%2)"); return 1;
  case 6: S("vmaskmovpd.store", V, MQ, pages, "vmaskmovpd %%ymm0, %%ymm1, (%2)"); return 1;
  case 7: S("vpmaskmovd.store", V, MD, pages, "vpmaskmovd %%ymm0, %%ymm1, (%2)"); return 1;
  case 8: S("vpmaskmovq.store", V, MQ, pages + 3, "vpmaskmovq %%ymm0, %%ymm1, (%2)"); return 1;   // unaligned
  case 9: S("vex128.vpmaskmovd.store", V, MD, pages, "vpmaskmovd %%xmm0, %%xmm1, (%2)"); return 1;
  // beside the inaccessible page: masked-off elements there are neither read nor written, so nothing faults
  case 10: { y256 r; __asm__ volatile("vmovdqu %1, %%ymm1\n\tvmaskmovps (%2), %%ymm1, %%ymm2\n\tvmovdqu %%ymm2, %0\n\tvzeroupper"
             : "=m"(r) : "m"(MLO), "r"(pages + 4096 - 16) : "xmm1", "xmm2", "memory"); line("vmaskmovps.load.edge", r); } return 1;
  case 11: S("vpmaskmovd.store.edge", V, MLO, pages + 4096 - 32, "vpmaskmovd %%ymm0, %%ymm1, 16(%2)\n\tvpmaskmovd %%ymm0, %%ymm1, (%2)"); return 1;
  case 12: { y256 r, zero = {0, 0, 0, 0}; __asm__ volatile("vmovdqu %1, %%ymm1\n\tvmaskmovpd 64(%2), %%ymm1, %%ymm2\n\tvmovdqu %%ymm2, %0\n\tvzeroupper"
             : "=m"(r) : "m"(zero), "r"(pages + 4096) : "xmm1", "xmm2", "memory"); line("vmaskmovpd.load.none", r); } return 1;
  // gathers: every form, every scale
  case 13: G("vgatherdps", ID, MD, "vgatherdps %%ymm1, (%4,%%ymm3,4), %%ymm2"); return 1;
  case 14: G("vgatherdpd", ID, MQ, "vgatherdpd %%ymm1, (%4,%%xmm3,8), %%ymm2"); return 1;
  case 15: G("vgatherqps", IQ, MD, "vgatherqps %%xmm1, (%4,%%ymm3,4), %%xmm2"); return 1;
  case 16: G("vgatherqpd", IQ, MQ, "vgatherqpd %%ymm1, (%4,%%ymm3,8), %%ymm2"); return 1;
  case 17: G("vpgatherdd.scale1", ID, MD, "vpgatherdd %%ymm1, (%4,%%ymm3,1), %%ymm2"); return 1;
  case 18: G("vpgatherdq.scale2", ID, MQ, "vpgatherdq %%ymm1, (%4,%%xmm3,2), %%ymm2"); return 1;
  case 19: G("vpgatherqd", IQ, ONES, "vpgatherqd %%xmm1, (%4,%%ymm3,4), %%xmm2"); return 1;
  case 20: G("vpgatherqq", IQ, ONES, "vpgatherqq %%ymm1, 16(%4,%%ymm3,8), %%ymm2"); return 1;
  case 21: G("vex128.vgatherdps", ID, ONES, "vgatherdps %%xmm1, (%4,%%xmm3,4), %%xmm2"); return 1;
  case 22: G("vpgatherdd.all", ID, ONES, "vpgatherdd %%ymm1, -8(%4,%%ymm3,4), %%ymm2"); return 1;
  // a masked-off element on the inaccessible page within the same 16 bytes as a selected one
  case 23: { y256 r; for (int i = 0; i < 8; i++) pages[4088 + i] = (unsigned char)(0x31 + i);   // its own input: earlier cases write here
             __asm__ volatile("vmovdqu %1, %%ymm1\n\tvmaskmovps (%2), %%ymm1, %%ymm2\n\tvmovdqu %%ymm2, %0\n\tvzeroupper"
             : "=m"(r) : "m"(M0), "r"(pages + 4096 - 8) : "xmm1", "xmm2", "memory"); line("vmaskmovps.load.split", r); } return 1;
  case 24: S("vpmaskmovd.store.split", V, M0, pages + 4096 - 32, "vpmaskmovd %%xmm0, %%xmm1, 24(%2)"); return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  for (int i = 0; i < 256; i++) table[i] = (unsigned)i * 0x01010101u ^ 0xa5a5a5a5u;
  pages = (unsigned char *)system_call6(9, 0, 8192, 3, 0x22, -1, 0);                       // mmap RW, private anonymous
  system_call(10, (long)(pages + 4096), 4096, 0);                                           // the second page inaccessible
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
