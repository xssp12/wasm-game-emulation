// POPF. Each case loads a value with POPF, reads RFLAGS back with PUSHF and restores the caller's flags, all inside one asm statement, and
// prints the value read. Linux at CPL 3 keeps IOPL, IF, VM, RF, VIF, VIP; the user bits are CF PF AF ZF SF TF DF OF NT AC ID. TF is never
// set (SIGTRAP) and nothing misaligned runs while AC is set. Then: PUSHF / AND ~NT / POPF, the 16-bit POPF, the CPUID-detection
// toggle of ID, DF from POPF used by a string copy, and condition flags from POPF read by SETcc and Jcc. Exits 0 natively.
// 64-bit: gcc -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -mno-red-zone -nostdlib -static -no-pie -fno-asynchronous-unwind-tables -o popfx popfx.c
// 32-bit: gcc -m32 -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -no-pie -fno-asynchronous-unwind-tables -o popfx32 popfx.c
// (-mno-red-zone: the asm pushes below the stack pointer, where a leaf function could keep locals.)
typedef unsigned long word;
#ifdef __x86_64__
#define W "q"
#define SP "%%rsp"
static long sys(long n, long a, long b, long c) {
  long r; __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory"); return r;
}
#define WRITE(p, n) sys(1, 1, (long)(p), (n))
#define EXIT() sys(60, 0, 0, 0)
#else
#define W "l"
#define SP "%%esp"
static long sys(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
#define WRITE(p, n) sys(4, 1, (long)(p), (n))
#define EXIT() sys(1, 0, 0, 0)
#endif
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(word v) { char d[20]; int n = 0; do d[n++] = "0123456789abcdef"[v & 15]; while (v >>= 4); text("0x"); while (n) out[at++] = d[--n]; }
static void line(const char *label, word v) { text(label); text(" "); hex(v); out[at++] = '\n'; WRITE(out, at); at = 0; }

static word flags(void) { word r; __asm__ volatile("pushf" W "\n\tpop" W " %0" : "=r"(r) :: "memory"); return r; }
static word pf(word v) {
  word r; __asm__ volatile("pushf" W "\n\tpush" W " %1\n\tpopf" W "\n\tpushf" W "\n\tpop" W " %0\n\tpopf" W : "=&r"(r) : "r"(v) : "cc", "memory"); return r;
}
static word wine(word v) {                 // the dispatcher's own form: PUSHF, AND ~NT (0x4000) on the stack, POPF
  word r; __asm__ volatile("pushf" W "\n\tpush" W " %1\n\tpopf" W "\n\tpushf" W "\n\tand" W " $-0x4001,(" SP ")\n\tpopf" W "\n\tpushf" W "\n\tpop" W " %0\n\tpopf" W
                           : "=&r"(r) : "r"(v) : "cc", "memory"); return r;
}
static word pf16(word v) {
  word r; __asm__ volatile("pushf" W "\n\tpushw %w1\n\tpopfw\n\tpushf" W "\n\tpop" W " %0\n\tpopf" W : "=&r"(r) : "r"(v) : "cc", "memory"); return r;
}

__attribute__((force_align_arg_pointer, used)) void entry(void) {
  static const struct { const char *name; word v; } cases[] = {
    {"zero", 0}, {"ones-but-tf", ~(word)0x100}, {"cf", 0x1}, {"pf", 0x4}, {"af", 0x10}, {"zf", 0x40}, {"sf", 0x80}, {"df", 0x400},
    {"of", 0x800}, {"iopl", 0x3000}, {"nt", 0x4000}, {"rf", 0x10000}, {"vm", 0x20000}, {"ac", 0x40000}, {"vif", 0x80000},
    {"vip", 0x100000}, {"id", 0x200000}, {"user-bits", 0x244cd5}};
  for (unsigned k = 0; k < sizeof cases / sizeof cases[0]; k++) line(cases[k].name, pf(cases[k].v));
  line("wine-and-not-nt", wine(0x4000 | 0x8d5));
  line("popfw-4cd5", pf16(0x4cd5));
  line("popfw-feff", pf16(0xfeff));
  word f0 = flags(), f1 = pf(f0 ^ 0x200000);                                     // CPUID detection: ID toggles
  line("id-toggles", ((f0 ^ f1) >> 21) & 1);
  static char src[4] = {'a', 'b', 'c', 'd'}, dst[4];
#ifdef __x86_64__
  { word s = (word)(src + 3), d = (word)(dst + 3), c = 4;
    __asm__ volatile("pushfq\n\tpushq $0x402\n\tpopfq\n\trep movsb\n\tpopfq" : "+S"(s), "+D"(d), "+c"(c) :: "cc", "memory"); }
#else
  { word s = (word)(src + 3), d = (word)(dst + 3), c = 4;
    __asm__ volatile("pushfl\n\tpushl $0x402\n\tpopfl\n\trep movsb\n\tpopfl" : "+S"(s), "+D"(d), "+c"(c) :: "cc", "memory"); }
#endif
  line("df-copy", (word)dst[0] | (word)dst[1] << 8 | (word)dst[2] << 16 | (word)dst[3] << 24);
  { unsigned char c, z, j;
    __asm__ volatile("pushf" W "\n\tpush" W " $0x43\n\tpopf" W "\n\tsetc %0\n\tsetz %1\n\tjc 1f\n\tmovb $0, %2\n\tjmp 2f\n1:\tmovb $1, %2\n2:\tpopf" W
                     : "=q"(c), "=q"(z), "=q"(j) :: "cc", "memory");
    line("cond-c-z-jc", (word)c | (word)z << 4 | (word)j << 8); }
  EXIT();
  for (;;) {}
}
#ifdef __x86_64__
__asm__(".text\n.globl _start\n_start:\n\tand $-16, %rsp\n\tcall entry\n");
#else
__asm__(".text\n.globl _start\n_start:\n\tand $-16, %esp\n\tcall entry\n");
#endif
