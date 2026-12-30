// x86 locked read-modify-writes on misaligned addresses, inside one 64-byte line
// (offset 3) and split across a line (offset 61 for 8 bytes, 62 for 4, 63 for 2). Prints values and ZF/CF; two threads count with LOCK XADD.
//   gcc -O1 -static -no-pie -pthread -o unaligned unaligned.c        unaligned [single|count]
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
static unsigned char buf[256] __attribute__((aligned(64)));
static uint64_t flags(void) { uint64_t f; __asm__ volatile("pushfq; popq %0" : "=r"(f)); return f & 0x8d5; }
#define AT(T, off) ((T *)(buf + 64 + (off)))
static void single(void) {
  const int offs[2][4] = {{3, 3, 3, 3}, {63, 62, 61, 61}};      // inside a line; across it (bytes 2 / 4 / 8)
  for (int s = 0; s < 2; s++) {
    const char *shape = s ? "split" : "inline";
    memset(buf, 0x11, sizeof buf);
    uint16_t *w = AT(uint16_t, offs[s][0]); uint32_t *d = AT(uint32_t, offs[s][1]); uint64_t *q = AT(uint64_t, offs[s][2]);
    uint16_t a16 = 0x1234; __asm__ volatile("lock xaddw %0, %1" : "+r"(a16), "+m"(*w) :: "cc");
    printf("%s xadd16 old %04x new %04x\n", shape, a16, *w);
    uint32_t a32 = 0x89abcdef; __asm__ volatile("lock xaddl %0, %1" : "+r"(a32), "+m"(*d) :: "cc");
    printf("%s xadd32 old %08x new %08x\n", shape, a32, *d);
    uint64_t a64 = 0x0123456789abcdefull; __asm__ volatile("lock xaddq %0, %1" : "+r"(a64), "+m"(*q) :: "cc");
    printf("%s xadd64 old %016llx new %016llx\n", shape, (unsigned long long)a64, (unsigned long long)*q);
    __asm__ volatile("lock addq $5, %0" : "+m"(*q) :: "cc"); printf("%s add64 %016llx flags %03llx\n", shape, (unsigned long long)*q, (unsigned long long)flags());
    uint64_t x = 0xfeedfacecafebeefull; __asm__ volatile("xchgq %0, %1" : "+r"(x), "+m"(*q));
    printf("%s xchg64 old %016llx new %016llx\n", shape, (unsigned long long)x, (unsigned long long)*q);
    uint64_t expect = 0xfeedfacecafebeefull, want = 42; unsigned char zf;
    __asm__ volatile("lock cmpxchgq %3, %1; setz %2" : "+a"(expect), "+m"(*q), "=q"(zf) : "r"(want) : "cc");
    printf("%s cmpxchg64 zf %d rax %016llx mem %016llx\n", shape, zf, (unsigned long long)expect, (unsigned long long)*q);
    expect = 7; __asm__ volatile("lock cmpxchgq %3, %1; setz %2" : "+a"(expect), "+m"(*q), "=q"(zf) : "r"(want) : "cc");
    printf("%s cmpxchg64-miss zf %d rax %016llx mem %016llx\n", shape, zf, (unsigned long long)expect, (unsigned long long)*q);
    uint32_t lo = 42, hi = 0, nlo = 0xaaaaaaaa, nhi = 0xbbbbbbbb;
    __asm__ volatile("lock cmpxchg8b %1; setz %2" : "+a"(lo), "+m"(*q), "=q"(zf), "+d"(hi) : "b"(nlo), "c"(nhi) : "cc");
    printf("%s cmpxchg8b zf %d mem %016llx\n", shape, zf, (unsigned long long)*q);
  }
}
static uint64_t *counter;
static void *worker(void *arg) { (void)arg; for (int i = 0; i < 200000; i++) { uint64_t one = 1; __asm__ volatile("lock xaddq %0, %1" : "+r"(one), "+m"(*counter) :: "cc"); } return 0; }
static void count(void) {
  for (int s = 0; s < 2; s++) {
    counter = AT(uint64_t, s ? 61 : 3); *counter = 0;
    pthread_t t[2]; for (int k = 0; k < 2; k++) pthread_create(&t[k], 0, worker, 0); for (int k = 0; k < 2; k++) pthread_join(t[k], 0);
    printf("%s count %llu (want 400000)\n", s ? "split" : "inline", (unsigned long long)*counter);
  }
}
int main(int argc, char **argv) { if (argc < 2 || !strcmp(argv[1], "single")) single(); if (argc < 2 || !strcmp(argv[1], "count")) count(); return 0; }
