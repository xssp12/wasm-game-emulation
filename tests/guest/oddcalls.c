// Calls that break what every compiler relies on. Hand-written code may do all of this, and it has to work: functions that change registers
// which a caller expects back, take a different number of bytes off the stack each time, come back to another place, give back flags, or read
// the flags of their caller. Each in a loop long enough to be compiled.
#include <stdio.h>
#ifdef __x86_64__
#define P "r"
#define W "q"
#define SP "%%rsp"
#define WORD "8"
#define A "%%rax"
#define B "%%rbx"
#define C "%%rcx"
#define D "%%rdx"
#define S "%%rsi"
#define RED "sub $128, %%rsp\n"
#define UNRED "add $128, %%rsp\n"
#else
#define P "e"
#define W "l"
#define SP "%%esp"
#define WORD "4"
#define A "%%eax"
#define B "%%ebx"
#define C "%%ecx"
#define D "%%edx"
#define S "%%esi"
#define RED
#define UNRED
#endif
#define X(n) "%" P n
void odd_regs(void), odd_pops(void), odd_back(void), odd_gives(void), odd_reads(void), odd_far(void), odd_inner(void), odd_tail(void), odd_passes(void);
__asm__(".text\n"
  "odd_regs: add $1, %" P "bx\n xor %" P "bx, %" P "si\n mov %" P "bx, %" P "ax\n ret\n"
  "odd_inner: call odd_regs\n add $3, %" P "bx\n ret\n"                                              // the change goes through another function
  "odd_pops: test $1, %al\n jz 1f\n ret $" WORD "\n1: ret $(2*" WORD ")\n"                         // by turns one word and two
  "odd_back: test $3, %al\n jnz 1f\n add" W " $5, (%" P "sp)\n1: ret\n"                             // sometimes behind the next instruction
  "odd_gives: cmp $77, %al\n mov %" P "cx, %" P "dx\n ret\n"
  "odd_tail: add $1, %" P "dx\n jmp odd_gives\n"
  "odd_reads: mov $0, %" P "ax\n adc $0, %" P "ax\n ret\n"
  "odd_passes: jmp odd_reads\n"
  "odd_far: lea " WORD "(%" P "sp), %" P "sp\n test $7, %al\n jz 2f\n jmp *-" WORD "(%" P "sp)\n2: jmp odd_out\n");       // its own way to return, and sometimes out of its caller
int main(void) {
  unsigned long a, b, c, d, s, sum = 0;
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "call odd_regs\n" UNRED : "=a"(a), "=b"(b), "=S"(s) : "b"(n), "S"(n * 3) : "cc", "memory"); sum = sum * 31 + (a ^ b * 5 ^ s * 7); } printf("registers %lx\n", sum & 0xffffffff);
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "call odd_inner\n" UNRED : "=a"(a), "=b"(b), "=S"(s) : "b"(n), "S"(n * 3) : "cc", "memory"); sum = sum * 31 + (a ^ b * 5 ^ s * 7); } printf("registers, one further in %lx\n", sum & 0xffffffff);
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "mov " SP ", " D "\n push" W " $1\n push" W " $2\n call odd_pops\n mov " SP ", " C "\n mov " D ", " SP "\n sub " C ", " D "\n" UNRED : "=d"(d), "+a"(n) : : "cc", "memory", P "cx"); sum = sum * 31 + d; } printf("bytes taken off the stack %lx\n", sum & 0xffffffff);
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "xor %%ecx, %%ecx\n call odd_back\n .byte 0xb9, 1, 0, 0, 0\n add $2, " C "\n" UNRED : "=c"(c) : "a"(n) : "cc", "memory"); sum = sum * 31 + c; } printf("back to another place %lx\n", sum & 0xffffffff);
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "call odd_gives\n setb %%cl\n movzbl %%cl, %%ecx\n" UNRED : "=c"(c) : "a"(n) : "cc", "memory", P "dx"); sum = sum * 31 + c; } printf("flags given back %lx\n", sum & 0xffffffff);
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "call odd_tail\n mov " D ", " S "\n mov $0, %%ecx\n setb %%cl\n" UNRED : "=c"(c) : "a"(n), "c"(n) : "cc", "memory", P "dx", P "si"); sum = sum * 31 + c; } printf("flags given back by a jump, read later %lx\n", sum & 0xffffffff);
  for (long n = 0; n < 4000; n++) { a = n; __asm__ volatile(RED "cmp $100, %%al\n call odd_reads\n" UNRED : "+a"(a) : : "cc", "memory"); sum = sum * 31 + (a & 3); } printf("flags read %lx\n", sum & 0xffffffff);
  // through a pointer: the first time such a function is met it may get no flags; the emulator says so, and from then on it does
  for (int way = 0; way < 2; way++) { void (*volatile f)(void) = way ? odd_passes : odd_reads; unsigned long last = 0;
    for (long n = 0; n < 6000; n++) { a = n; __asm__ volatile(RED "cmp $100, %%al\n call *%1\n" UNRED : "+a"(a) : "S"(f) : "cc", "memory"); if (n >= 5000) last = last * 3 + a; } printf("flags read through a pointer, after a while %lx\n", last & 0xffffffff); }
  for (long n = 0; n < 4000; n++) { __asm__ volatile(RED "mov $1, %%ecx\n mov " SP ", " D "\n call odd_far\n add $2, " C "\n jmp 3f\n .globl odd_out\nodd_out: mov " D ", " SP "\n add $4, " C "\n3:\n" UNRED : "=c"(c) : "a"(n) : "cc", "memory", P "dx"); sum = sum * 31 + c; } printf("out of the caller %lx\n", sum & 0xffffffff);
  return 0;
}
