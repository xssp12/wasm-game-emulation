// Misaligned locked read-modify-writes in 32-bit code: LOCK XADD, XCHG, LOCK ADD/AND/NEG at widths 2 and 4 over
// offsets 0..9 of an 8-byte aligned buffer (aligned, inside a word, across a word edge). The 32-bit units use the same lowering with a 32-bit address; each line prints the old value
// and the 16 bytes around the operand. 32-bit only (-m32), freestanding:
//   gcc -m32 -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -fno-pie -no-pie -fno-asynchronous-unwind-tables -o unaligned32 unaligned32.c
typedef unsigned u32; typedef unsigned short u16; typedef unsigned char u8;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[262144]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v, int digits) { for (int n = 4 * digits - 4; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static u8 buf[64] __attribute__((aligned(8)));
#define CASE(NAME, WIDTH, T, S, BODY) \
  static u32 NAME(void *p, u32 v) { T t = (T)v; BODY; return t; }
CASE(xaddw, 2, u16, w, __asm__ volatile("lock xaddw %0, %1" : "+r"(t), "+m"(*(u16 *)p) :: "cc"))
CASE(xaddl, 4, u32, l, __asm__ volatile("lock xaddl %0, %1" : "+r"(t), "+m"(*(u32 *)p) :: "cc"))
CASE(xchgw, 2, u16, w, __asm__ volatile("xchgw %0, %1" : "+r"(t), "+m"(*(u16 *)p) :: "memory"))
CASE(xchgl, 4, u32, l, __asm__ volatile("xchgl %0, %1" : "+r"(t), "+m"(*(u32 *)p) :: "memory"))
CASE(addw, 2, u16, w, __asm__ volatile("lock addw %0, %1" : "+r"(t), "+m"(*(u16 *)p) :: "cc"))
CASE(andl, 4, u32, l, __asm__ volatile("lock andl %0, %1" : "+r"(t), "+m"(*(u32 *)p) :: "cc"))
CASE(negw, 2, u16, w, __asm__ volatile("lock negw %1" : "+r"(t), "+m"(*(u16 *)p) :: "cc"))
CASE(negl, 4, u32, l, __asm__ volatile("lock negl %1" : "+r"(t), "+m"(*(u32 *)p) :: "cc"))
typedef u32 (*fn_t)(void *, u32);
static const struct { const char *name; fn_t fn; } ops[] = {{"xaddw", xaddw}, {"xaddl", xaddl}, {"xchgw", xchgw}, {"xchgl", xchgl}, {"addw", addw}, {"andl", andl}, {"negw", negw}, {"negl", negl}};
void entry(void) {
  for (unsigned o = 0; o < sizeof ops / sizeof ops[0]; o++)
    for (int off = 0; off < 10; off++) {
      for (int i = 0; i < 64; i++) buf[i] = (u8)(0x31 + 7 * i + o);
      u32 r = ops[o].fn(buf + 16 + off, 0x01020304u * (o + 1) ^ 0x80000001u);
      text(ops[o].name); text(" o"); hex(off, 1); text(" r="); hex(r, 8); text(" ");
      for (int i = 0; i < 16; i++) hex(buf[16 + off - 8 + i], 2);
      text("\n");
    }
  sys3(4, 1, (long)out, at);
  sys3(1, 0, 0, 0);
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
