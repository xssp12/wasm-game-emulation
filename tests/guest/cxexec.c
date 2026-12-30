// CMPXCHG16B that rewrites code. Writes `mov $1, %eax; ret` into a read-write page, makes it read-write-execute
// and calls it; then a CMPXCHG16B replaces those 16 bytes with `mov $2, %eax; ret` and the code is called again. x86 keeps code coherent
// with stores, so the second call returns 2. The emulator refuses a plain store into an executable mapping, but the kernel's CMPXCHG16B stores
// through the guest handle, whose hooks tell the code registry (the registered copy and what depends on it). Prints both calls and ZF.
//   gcc -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -mcx16 -nostdlib -static-pie -fPIE -fno-asynchronous-unwind-tables -o cxexec cxexec.c
typedef unsigned long u64;
static long sys(long n, long a, long b, long c, long d, long e, long f) {
  long r; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory"); return r;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void num(long v) { char d[24]; int n = 0; if (v < 0) { out[at++] = '-'; v = -v; } do d[n++] = '0' + v % 10; while (v /= 10); while (n) out[at++] = d[--n]; }
static u64 code_word(int value) { return 0xb8ul | (u64)value << 8 | 0xc3ul << 40 | 0x9090ul << 48; }   // b8 vv 00 00 00 c3 90 90
__attribute__((force_align_arg_pointer)) void entry(void) {
  volatile u64 *m = (volatile u64 *)sys(9, 0, 4096, 3, 0x22, -1, 0);       // read-write anonymous
  m[0] = code_word(1); m[1] = 0x9090909090909090ul;
  text("mprotect "); num(sys(10, (long)m, 4096, 7, 0, 0, 0)); text("\n");
  text("first "); num(((int (*)(void))m)()); text("\n");
  u64 rax = code_word(1), rdx = 0x9090909090909090ul; unsigned char zf;
  __asm__ volatile("lock cmpxchg16b %[m]\n\tsete %[z]" : [m] "+m"(*(volatile u64 (*)[2])m), "+a"(rax), "+d"(rdx), [z] "=q"(zf)
                   : "b"(code_word(2)), "c"(0x9090909090909090ul) : "memory", "cc");
  text("zf="); out[at++] = '0' + zf; text("\n");
  text("second "); num(((int (*)(void))m)()); text("\n");
  sys(1, 1, (long)out, at, 0, 0, 0);
  sys(60, 0, 0, 0, 0, 0, 0);
}
__asm__(".text\n.globl _start\n_start:\n\tcall entry\n");
