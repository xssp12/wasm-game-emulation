// CMPXCHG16B. Cases: CPUID.1:ECX bit 13 (CX16); a
// matching compare (ZF 1, memory takes RCX:RBX, RDX:RAX unchanged); a mismatch in the low half and in the high half (ZF 0, RDX:RAX takes
// the memory, memory unchanged); with and without LOCK; a misaligned operand (#GP: SIGSEGV, si_code SI_KERNEL); a mismatch on a read-only
// page (the instruction always writes: SIGSEGV, SEGV_ACCERR, registers unchanged). CMPXCHG8B in 64-bit mode with all-ones upper halves in
// RAX and RDX: a match leaves them, a mismatch loads EDX:EAX zero-extended. Each line prints ZF, RDX:RAX and the memory in hex.
// Freestanding; build as the other guests (README.md), with -mcx16.
typedef unsigned long u64;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory"); return r; }
static long sys(long n, long a, long b, long c, long d, long e, long f) {
  long r; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory"); return r;
}
static long sys4(long n, long a, long b, long c, long d) {
  long r; register long r10 __asm__("r10") = d;
  __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c), "r"(r10) : "rcx", "r11", "memory"); return r;
}
static char out[1024]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static u64 cell[4] __attribute__((aligned(16)));

static u64 cell8;
static void run8(const char *name, int lock, u64 mem, u64 expect) {
  cell8 = mem;
  u64 rax = 0xffffffff00000000ul | (expect & 0xffffffffu), rdx = 0xffffffff00000000ul | (expect >> 32); unsigned char zf;
  if (lock) __asm__ volatile("lock cmpxchg8b %[m]\n\tsete %[z]" : [m] "+m"(cell8), "+a"(rax), "+d"(rdx), [z] "=q"(zf) : "b"(0xaaaaaaaaul), "c"(0xbbbbbbbbul) : "memory", "cc");
  else __asm__ volatile("cmpxchg8b %[m]\n\tsete %[z]" : [m] "+m"(cell8), "+a"(rax), "+d"(rdx), [z] "=q"(zf) : "b"(0xaaaaaaaaul), "c"(0xbbbbbbbbul) : "memory", "cc");
  text(name); text(" zf="); out[at++] = '0' + zf; text(" rdx:rax="); hex(rdx); text(":"); hex(rax); text(" mem="); hex(cell8); text("\n");
}
static void run(const char *name, int lock, u64 lo, u64 hi, u64 expect_lo, u64 expect_hi) {
  cell[0] = lo; cell[1] = hi;
  u64 rax = expect_lo, rdx = expect_hi; unsigned char zf;
  if (lock) __asm__ volatile("lock cmpxchg16b %[m]\n\tsete %[z]" : [m] "+m"(*(volatile u64 (*)[2])cell), "+a"(rax), "+d"(rdx), [z] "=q"(zf) : "b"(0x1111111122222222ul), "c"(0x3333333344444444ul) : "memory", "cc");
  else __asm__ volatile("cmpxchg16b %[m]\n\tsete %[z]" : [m] "+m"(*(volatile u64 (*)[2])cell), "+a"(rax), "+d"(rdx), [z] "=q"(zf) : "b"(0x1111111122222222ul), "c"(0x3333333344444444ul) : "memory", "cc");
  text(name); text(" zf="); out[at++] = '0' + zf; text(" rdx:rax="); hex(rdx); text(":"); hex(rax); text(" mem="); hex(cell[1]); text(":"); hex(cell[0]); text("\n");
}

struct kernel_sigaction { void (*handler)(int, void *, void *); u64 flags; void (*restorer)(void); u64 mask; };
extern void restore_rt(void);
__asm__(".text\n.globl restore_rt\nrestore_rt:\n\tmov $15, %eax\n\tsyscall\n");
extern char fault_mis[], after_mis[], fault_ro[], after_ro[];
static volatile int got_signal, got_code;
static void handler(int signal, void *info, void *context) {
  got_signal = signal; got_code = *(int *)((char *)info + 8);
  u64 *gregs = (u64 *)((char *)context + 40);
  if (gregs[16] == (u64)fault_mis) gregs[16] = (u64)after_mis;
  if (gregs[16] == (u64)fault_ro) gregs[16] = (u64)after_ro;
}

__attribute__((force_align_arg_pointer)) void entry(void) {
  unsigned a = 1, b, c, d;
  __asm__ volatile("cpuid" : "+a"(a), "=b"(b), "=c"(c), "=d"(d));
  text("cpuid cx16="); out[at++] = '0' + ((c >> 13) & 1); text("\n");
  run("match", 0, 0x5555555566666666ul, 0x7777777788888888ul, 0x5555555566666666ul, 0x7777777788888888ul);
  run("lock-match", 1, 0x5555555566666666ul, 0x7777777788888888ul, 0x5555555566666666ul, 0x7777777788888888ul);
  run("low-differs", 0, 0x5555555566666667ul, 0x7777777788888888ul, 0x5555555566666666ul, 0x7777777788888888ul);
  run("lock-high-differs", 1, 0x5555555566666666ul, 0x7777777788888889ul, 0x5555555566666666ul, 0x7777777788888888ul);
  struct kernel_sigaction action = {handler, 4 | 0x04000000, restore_rt, 0};
  sys4(13, 11, (long)&action, 0, 8);
  __asm__ volatile("lea 8(%0), %%rdi\n\txor %%eax, %%eax\n\txor %%edx, %%edx\n\txor %%ebx, %%ebx\n\txor %%ecx, %%ecx\n"
                   ".globl fault_mis\nfault_mis:\n\tlock cmpxchg16b (%%rdi)\n.globl after_mis\nafter_mis:\n" :: "r"(cell) : "rax", "rbx", "rcx", "rdx", "rdi", "memory", "cc");
  text("misaligned signal="); hex((u64)got_signal); text(" code="); hex((u64)got_code); text("\n");
  run8("8b-match", 0, 0x1234567889abcdeful, 0x1234567889abcdeful);
  run8("8b-lock-differs", 1, 0x1234567889abcdeful, 0x1234567889abcdeeul);
  long ro = sys(9, 0, 4096, 1, 0x22, -1, 0);                              // a read-only anonymous page (zeros)
  got_signal = 0; got_code = 0;
  u64 rax = 5, rdx = 6;
  __asm__ volatile("xor %%ebx, %%ebx\n\txor %%ecx, %%ecx\n.globl fault_ro\nfault_ro:\n\tlock cmpxchg16b (%[p])\n.globl after_ro\nafter_ro:\n"
                   : "+a"(rax), "+d"(rdx) : [p] "r"(ro) : "rbx", "rcx", "memory", "cc");
  text("read-only signal="); hex((u64)got_signal); text(" code="); hex((u64)got_code); text(" rdx:rax="); hex(rdx); text(":"); hex(rax); text("\n");
  sys3(1, 1, (long)out, at);
  sys3(60, 0, 0, 0);
}
__asm__(".text\n.globl _start\n_start:\n\tcall entry\n");
