// Gathers in 32-bit mode: element addresses are formed at the 32-bit address size, so they wrap at
// 2^32. Qword indices with nonzero upper halves (only their low 32 bits count), and dword indices whose scaled value carries past 2^32, both
// land inside a small table. A translator that forms the sum at 64 bits reads elsewhere (or faults). Each line: <insn> -> <result, as four
// 64-bit words>. 32-bit only (-m32 -mavx2), freestanding; build as calls32.c.
typedef unsigned u32; typedef unsigned long long u64;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[2048]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, const u64 *v) { text(name); text(" ->"); for (int i = 0; i < 4; i++) { text(" "); hex(v[i]); } text("\n"); }

static u32 table[32] __attribute__((aligned(32)));
typedef u64 y256[4] __attribute__((aligned(32)));
// qword indices: low halves 0, 8, 16, 24 (bytes), upper halves 1, 2, 0xffffffff, 0x80000000
static y256 QI = {0x0000000100000000ull, 0x0000000200000008ull, 0xffffffff00000010ull, 0x8000000000000018ull};
// dword indices, scale 8: 0x20000000 * 8 = 2^32 (wraps to +0), 0x20000001 * 8 = 2^32 + 8, then 3, 0x3fffffff * 8 = 2^33 - 8 (wraps to -8 + 2^32
// ... = +0xfffffff8, i.e. -8): the last one reads the word 8 bytes before the base, which is table[2] for a base of table + 4
static y256 DI8 = {0x2000000120000000ull, 0x3fffffff00000003ull, 0x0000000500000004ull, 0x2000000700000006ull};
// dword indices, scale 4: 0x40000000 * 4 = 2^32 (+0), 0x40000002 * 4 = 2^32 + 8, 1, 0xc0000001 (sign-extended: -0x3fffffff * 4, wraps to +4)
static y256 DI4 = {0x4000000240000000ull, 0xc000000100000001ull, 0x0000000300000002ull, 0x4000000540000004ull};

#define GATHER(name, insn, index, base) { y256 r = {0, 0, 0, 0}; \
  __asm__ volatile("vpcmpeqd %%ymm2, %%ymm2, %%ymm2\n\tvmovdqa %[i], %%ymm1\n\tvpxor %%ymm0, %%ymm0, %%ymm0\n\t" insn "\n\tvmovdqu %%ymm0, %[r]\n\tvzeroupper" \
                   : [r] "=m"(r) : [i] "m"(index), [b] "r"(base), "m"(table) : "xmm0", "xmm1", "xmm2", "memory"); line(name, r); }

__attribute__((force_align_arg_pointer)) void entry(void) {
  for (u32 n = 0; n < 32; n++) table[n] = 0xa0000000u | n * 0x01010101u;
  const u32 *base = table + 4;
  GATHER("vpgatherqq", "vpgatherqq %%ymm2, (%[b],%%ymm1,1), %%ymm0", QI, base)
  GATHER("vpgatherqd", "vpgatherqd %%xmm2, (%[b],%%ymm1,1), %%xmm0", QI, base)
  GATHER("vgatherqpd", "vgatherqpd %%ymm2, (%[b],%%ymm1,1), %%ymm0", QI, base)
  GATHER("vpgatherdd.8", "vpgatherdd %%ymm2, (%[b],%%ymm1,8), %%ymm0", DI8, base)
  GATHER("vpgatherdq.8", "vpgatherdq %%ymm2, (%[b],%%xmm1,8), %%ymm0", DI8, base)
  GATHER("vgatherdps.4", "vgatherdps %%ymm2, (%[b],%%ymm1,4), %%ymm0", DI4, base)
  GATHER("vpgatherdd.4", "vpgatherdd %%xmm2, (%[b],%%xmm1,4), %%xmm0", DI4, base)
  sys3(4, 1, (long)out, at);
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
