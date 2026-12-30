// flagedges: flags that are read at the seams between pieces of compiled code: behind a loop (which may have been compiled alone), and by an
// instruction that touches memory itself on the last page before a gap (there the instruction may be begun twice). Every line has to be as on the processor.
// gcc [-m32] -O1 -static -no-pie -fno-pie -pthread -o flagedges flagedges.c
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#ifdef __x86_64__
#define P "r"
#define W "q"
#else
#define P "e"
#define W "l"
#endif
static unsigned long sum; static unsigned char a[512], b[512]; static unsigned *e; static void line(const char *name) { printf("%s %lx\n", name, sum & 0xffffffff); }
static __attribute__((noinline)) void t0(int n) { long k = 0, r; int at = n * 13 % 400; unsigned char was = b[at]; b[at] = n;
    __asm__ volatile("1: movb (%2,%0), %%dl\n cmpb (%3,%0), %%dl\n jne 2f\n inc" W " %0\n cmp" W " $400, %0\n jne 1b\n2: sbb" W " %1, %1\n sbb" W " $-1, %1\n" : "+r"(k), "=&r"(r) : "r"(a), "r"(b) : "cc", "memory", P "dx");
    sum = sum * 31 + k + r * 5; b[at] = was; }
static __attribute__((noinline)) void t1(int n) { int k = 0, r = 0, end = 50 + n % 7;
    __asm__ volatile("1: addl $3, %0\n cmpl %2, %0\n jl 1b\n jne 2f\n movl $77, %1\n2:\n" : "+r"(k), "+r"(r) : "r"(end) : "cc"); sum = sum * 31 + k + r; }
static __attribute__((noinline)) void t2(int n) { int k = n % 5, r = 0; unsigned x = n * 0x01234567u;
    __asm__ volatile("1: addl %3, %2\n decl %0\n jns 1b\n setc %b1\n seto %h1\n" : "+r"(k), "+q"(r), "+r"(x) : "r"(n * 0x07654321u) : "cc"); sum = sum * 31 + r + x; }
static __attribute__((noinline)) void t3(int n) { unsigned lo = 0, hi = 128, want = n * 5 % 640, mid; int r = 0;
    __asm__ volatile("1: movl %0, %2\n addl %1, %2\n shrl $1, %2\n leal (%2,%2,4), %%edx\n cmpl %%edx, %4\n je 3f\n jb 2f\n leal 1(%2), %0\n cmpl %1, %0\n jb 1b\n jmp 4f\n2: movl %2, %1\n cmpl %1, %0\n jb 1b\n jmp 4f\n3: movl $9, %3\n4: adcl $0, %3\n"
      : "+r"(lo), "+r"(hi), "=&r"(mid), "+r"(r) : "r"(want) : "cc", "edx"); sum = sum * 31 + lo * 3 + hi + mid + r; }
static __attribute__((noinline)) void t4(int n) { unsigned x = n * 0x9e3779b9u, y = n * 0x7f4a7c15u; e[0] = n; e[1] = y; e[2] = 5; e[3] = 0; e[4] = 1;
    __asm__ volatile("cmpl %1, %2\n setb 12(%0)\n" : : "r"(e), "r"(x), "r"(y) : "cc", "memory"); sum = sum * 31 + e[3];
    __asm__ volatile("addl %1, %2\n adcl $0, (%0)\n adcl %1, 4(%0)\n sbbl $3, 8(%0)\n" : : "r"(e), "r"(x), "r"(y) : "cc", "memory"); sum = sum * 31 + e[0] + e[1] * 3 + e[2] * 7;
    __asm__ volatile("cmpl %1, %2\n rcll $1, 16(%0)\n" : : "r"(e), "r"(x), "r"(y) : "cc", "memory"); sum = sum * 31 + e[4];
    unsigned r = 3; __asm__ volatile("testl $8, %2\n cmovnel (%1), %0\n" : "+r"(r) : "r"(e), "r"(n) : "cc", "memory"); sum = sum * 31 + r; }
static __attribute__((noinline)) void t5(int n) { unsigned x = n * 0x9e3779b9u, y = n * 0x7f4a7c15u; unsigned long f = 0, s = (unsigned long)(e + 8);
    __asm__ volatile("mov" W " %%" P "sp, %%" P "di\n mov" W " %1, %%" P "sp\n cmpl %2, %3\n pushf\n pop" W " %0\n mov" W " %%" P "di, %%" P "sp\n" : "=&a"(f) : "r"(s), "r"(x), "r"(y) : "cc", "memory", P "di"); sum = sum * 31 + (f & 0x8d5); }
static __attribute__((noinline)) void t6(int n) { unsigned x = n * 0x9e3779b9u, y = n * 0x7f4a7c15u; int r = 0;
    __asm__ volatile("cmpl %2, %3\n movl %2, (%1)\n jb 1f\n je 1f\n addl $5, %0\n1: ja 2f\n addl $9, %0\n2:\n" : "+r"(r) : "r"(e), "r"(x), "r"(y) : "cc", "memory"); sum = sum * 31 + r; }
// each in a function of its own: the first round of each is the first time that its code runs at all
int main(void) {
  for (int n = 0; n < 512; n++) { a[n] = n * 7 + 3; b[n] = a[n]; }
  unsigned char *m = mmap(0, 3 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); mprotect(m + 8192, 4096, PROT_NONE); e = (unsigned *)(m + 8192) - 8;
  for (int n = 0; n < 3000; n++) t0(n); line("carry behind a loop");
  for (int n = 0; n < 3000; n++) t1(n); line("jump behind a loop");
  for (int n = 0; n < 3000; n++) t2(n); line("carry kept by a decrement, behind a loop");
  for (int n = 0; n < 3000; n++) t3(n); line("a search");
  for (int n = 0; n < 3000; n++) t4(n); line("set, add and rotate with carry at the end of a mapping");
  for (int n = 0; n < 3000; n++) t5(n); line("flags pushed to a stack at the end of a mapping");
  for (int n = 0; n < 3000; n++) t6(n); line("a store between a comparison and its jumps");
  return 0;
}
