// CMPXCHG8B in 32-bit code. Cases: a
// match (ZF 1, memory takes ECX:EBX, EDX:EAX unchanged); a mismatch in the low and in the high word (ZF 0, EDX:EAX takes the memory,
// memory unchanged); with and without LOCK; an operand at an odd address (CMPXCHG8B has no alignment rule). Each line prints ZF, EDX:EAX
// and the memory in hex. 32-bit only (-m32), freestanding:
//   gcc -m32 -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -fno-pie -no-pie -fno-asynchronous-unwind-tables -o cx8_32 cx8_32.c
typedef unsigned u32; typedef unsigned long long u64;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[1024]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v) { for (int n = 28; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static unsigned char cells[24] __attribute__((aligned(8)));
static void run(const char *name, int lock, int offset, u64 mem, u64 expect) {
  volatile u64 *cell = (volatile u64 *)(cells + offset);
  *cell = mem;
  u32 eax = (u32)expect, edx = (u32)(expect >> 32); unsigned char zf;
  if (lock) __asm__ volatile("lock cmpxchg8b %[m]\n\tsete %[z]" : [m] "+m"(*cell), "+a"(eax), "+d"(edx), [z] "=q"(zf) : "b"(0x11112222u), "c"(0x33334444u) : "memory", "cc");
  else __asm__ volatile("cmpxchg8b %[m]\n\tsete %[z]" : [m] "+m"(*cell), "+a"(eax), "+d"(edx), [z] "=q"(zf) : "b"(0x11112222u), "c"(0x33334444u) : "memory", "cc");
  u64 now = *cell;
  text(name); text(" zf="); out[at++] = '0' + zf; text(" edx:eax="); hex(edx); text(":"); hex(eax); text(" mem="); hex((u32)(now >> 32)); text(":"); hex((u32)now); text("\n");
}
__attribute__((force_align_arg_pointer)) void entry(void) {
  run("match", 0, 0, 0x5555666677778888ull, 0x5555666677778888ull);
  run("lock-match", 1, 8, 0x5555666677778888ull, 0x5555666677778888ull);
  run("low-differs", 0, 0, 0x5555666677778889ull, 0x5555666677778888ull);
  run("lock-high-differs", 1, 8, 0x5555666777778888ull, 0x5555666677778888ull);
  run("odd-match", 1, 3, 0x0102030405060708ull, 0x0102030405060708ull);
  run("odd-differs", 0, 5, 0x0102030405060708ull, 0x0102030405060709ull);
  sys3(4, 1, (long)out, at);
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".text\n.globl _start\n_start:\n\tcall entry\n");
