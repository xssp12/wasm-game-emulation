// LOCK CMPXCHG, LOCK OR and LOCK BTS through a register address in 32-bit code: widths 1/2/4 for CMPXCHG (hit and miss), 2/4 for OR and BTS,
// over offsets 0..9 of an 8-byte aligned buffer (aligned, inside a word, across a word edge).
// Each line prints the returned value, the flag the instruction sets (ZF for CMPXCHG, CF for BTS) and the 16 bytes around the operand. 32-bit only (-m32), freestanding:
//   gcc -m32 -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -fno-pie -no-pie -fno-asynchronous-unwind-tables -o locked32 locked32.c
typedef unsigned u32; typedef unsigned short u16; typedef unsigned char u8;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[262144]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v, int digits) { for (int n = 4 * digits - 4; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static u8 buf[64] __attribute__((aligned(8)));
static u8 flag;
// hit: the expected value is the operand's current bytes; miss: one more than that
#define CAS(NAME, T, S, HIT) \
  static u32 NAME(void *p, u32 v) { T acc = *(volatile T *)p + (HIT ? 0 : 1); T want = (T)v; \
    __asm__ volatile("lock cmpxchg" #S " %2, (%1)\n\tsetz %3" : "+a"(acc) : "r"(p), "q"(want), "m"(flag) : "cc", "memory"); return acc; }
CAS(casb_hit, u8, b, 1) CAS(casb_miss, u8, b, 0)
CAS(casw_hit, u16, w, 1) CAS(casw_miss, u16, w, 0)
CAS(casl_hit, u32, l, 1) CAS(casl_miss, u32, l, 0)
static u32 orw(void *p, u32 v) { u16 t = (u16)v; __asm__ volatile("lock orw %0, (%1)" :: "r"(t), "r"(p) : "cc", "memory"); flag = 0; return 0; }
static u32 orl(void *p, u32 v) { __asm__ volatile("lock orl %0, (%1)" :: "r"(v), "r"(p) : "cc", "memory"); flag = 0; return 0; }
static u32 btsw(void *p, u32 v) { (void)v; __asm__ volatile("lock btsw $13, (%0)\n\tsetc %1" :: "r"(p), "m"(flag) : "cc", "memory"); return 0; }
static u32 btsl(void *p, u32 v) { (void)v; __asm__ volatile("lock btsl $29, (%0)\n\tsetc %1" :: "r"(p), "m"(flag) : "cc", "memory"); return 0; }
typedef u32 (*fn_t)(void *, u32);
static const struct { const char *name; fn_t fn; } ops[] = {{"casb_hit", casb_hit}, {"casb_miss", casb_miss}, {"casw_hit", casw_hit}, {"casw_miss", casw_miss},
  {"casl_hit", casl_hit}, {"casl_miss", casl_miss}, {"orw", orw}, {"orl", orl}, {"btsw", btsw}, {"btsl", btsl}};
void entry(void) {
  for (unsigned o = 0; o < sizeof ops / sizeof ops[0]; o++)
    for (int off = 0; off < 10; off++) {
      for (int i = 0; i < 64; i++) buf[i] = (u8)(0x31 + 7 * i + o);
      flag = 0x55;
      u32 r = ops[o].fn(buf + 16 + off, 0x01020304u * (o + 1) ^ 0x80000001u);
      text(ops[o].name); text(" o"); hex(off, 1); text(" r="); hex(r, 8); text(" f="); hex(flag, 2); text(" ");
      for (int i = 0; i < 16; i++) hex(buf[16 + off - 8 + i], 2);
      text("\n");
    }
  sys3(4, 1, (long)out, at);
  sys3(1, 0, 0, 0);
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
