// PREFETCH as executed code: prefetcht0/t1/t2/nta and prefetchw on valid,
// unmapped and null addresses change no register, flag or memory and never fault. Deterministic output.
//   gcc -O1 -static -no-pie -o prefx prefx.c
#include <stdint.h>
#include <stdio.h>
static volatile uint64_t data[64];
int main(void) {
  uint64_t rax = 0x0123456789abcdefull, flags = 0, sum = 0;
  const char *targets[] = {(const char *)data, (const char *)0, (const char *)0x7f0000001000ull};
  for (unsigned n = 0; n < 1000; n++) {
    const char *at = targets[n % 3];
    __asm__ volatile(
      "stc\n\t"
      "prefetcht0 (%2)\n\tprefetcht1 64(%2)\n\tprefetcht2 128(%2)\n\tprefetchnta 192(%2)\n\tprefetchw 256(%2)\n\t"
      "pushfq\n\tpop %%r9\n\tand $1, %%r9\n\tadd %%r9, %1\n\t"
      : "+a"(rax), "+r"(flags) : "r"(at) : "r9", "cc", "memory");
    sum += data[n % 64];
  }
  printf("rax %016llx cf %llu sum %llu\n", (unsigned long long)rax, (unsigned long long)flags, (unsigned long long)sum);
  return 0;
}
