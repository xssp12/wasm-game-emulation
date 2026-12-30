// codecopies: a short function that several others call, compiled into the module of each of them at different times. Then its code changes (it lies on a page of its
// own), and all callers have to see the new one at once; also when only a part changes, and when a page comes back with other code at the same place.
// gcc [-m32] -O1 -static -no-pie -fno-pie -pthread -o codecopies codecopies.c
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <pthread.h>
#include <sched.h>
#define CALLERS 12
typedef int fn(int);
static unsigned char *page, *callers;
// mov eax, [arg]; add eax, n; ret
static int leaf(unsigned char *p, int n) {
#ifdef __x86_64__
  static const unsigned char c[] = {0x8D, 0x87}; memcpy(p, c, 2); memcpy(p + 2, &n, 4); p[6] = 0xC3; return 7;          // lea eax, [rdi + n]
#else
  static const unsigned char c[] = {0x8B, 0x44, 0x24, 0x04, 0x05}; memcpy(p, c, 5); memcpy(p + 5, &n, 4); p[9] = 0xC3; return 10;
#endif
}
// a caller: calls the leaf twice and adds its own number
static void caller(unsigned char *p, unsigned char *to, int own) {
  unsigned char *q = p;
#ifdef __x86_64__
  *q++ = 0xE8; *(int *)q = (int)(to - (q + 4)); q += 4; *q++ = 0x89; *q++ = 0xC7; *q++ = 0xE8; *(int *)q = (int)(to - (q + 4)); q += 4;      // call; mov edi, eax; call
#else
  *q++ = 0xFF; *q++ = 0x74; *q++ = 0x24; *q++ = 0x04; *q++ = 0xE8; *(int *)q = (int)(to - (q + 4)); q += 4; *q++ = 0x89; *q++ = 0x04; *q++ = 0x24; *q++ = 0xE8; *(int *)q = (int)(to - (q + 4)); q += 4; *q++ = 0x59;   // push arg; call; mov [esp], eax; call; pop ecx
#endif
  *q++ = 0x05; memcpy(q, &own, 4); q += 4; *q++ = 0xC3;
}
// the same while the caller's loop is running: every 700 rounds the function that it calls directly gets another number
static __attribute__((noinline, noipa, section(".victim"), aligned(4096))) int victim(int x) { return x + 0x11223344; }
static __attribute__((noinline, used, section(".victim"), aligned(4096))) int after(int x) { return x; }
static __attribute__((noinline)) unsigned running(int rounds) {
  unsigned sum = 0; unsigned char *v = (unsigned char *)victim; static unsigned char *at; for (int n = 0; !at && n < 32; n++) if (!memcmp(v + n, "\x44\x33\x22\x11", 4)) at = v + n;
  for (int n = 0; n < rounds; n++) {
    sum = sum * 31 + victim(n);
    if (n % 700 == 699) { int k = n; mprotect(v, 4096, PROT_READ | PROT_WRITE | PROT_EXEC); memcpy(at, &k, 4); mprotect(v, 4096, PROT_READ | PROT_EXEC); sum = sum * 31 + victim(n); }
  }
  return sum;
}
// all callers, a few rounds each
static unsigned all(int rounds) { unsigned sum = 0; for (int k = 0; k < CALLERS; k++) for (int n = 0; n < rounds; n++) sum = sum * 31 + ((fn *)(callers + 4096 * k))(n); return sum; }
// the change comes from another thread; this one is told by a word in memory and has to see the new code from then on
static volatile int turn_ = 0;
static void *other(void *p) {
  for (int n = 0; n < 40; n++) { while (__atomic_load_n(&turn_, __ATOMIC_ACQUIRE) != 2 * n + 1) sched_yield(); leaf(page, 70000 + 13 * n); __atomic_store_n(&turn_, 2 * n + 2, __ATOMIC_RELEASE); }
  return p;
}
static void threads(void) {
  pthread_t t; unsigned sum = 0; pthread_create(&t, 0, other, 0);
  for (int n = 0; n < 40; n++) { sum = sum * 31 + all(60); __atomic_store_n(&turn_, 2 * n + 1, __ATOMIC_RELEASE); while (__atomic_load_n(&turn_, __ATOMIC_ACQUIRE) != 2 * n + 2) sched_yield(); sum = sum * 31 + all(3); }
  pthread_join(t, 0); printf("changed by another thread %x\n", sum);
}
// the page goes away and another one comes to the same place: anonymous memory, a file, a page moved there
static void again(void) {
  unsigned sum = 0;
  for (int n = 0; n < 12; n++) {
    unsigned char *q, *r = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); munmap(page, 4096);
    if (n % 3 == 0) { q = mmap(page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); leaf(q, 900 * n + 1); }
    else if (n % 3 == 1) { FILE *f = fopen("/tmp/code", "wb"); unsigned char b[4096] = {0}; leaf(b, 900 * n + 2); fwrite(b, 1, 4096, f); fclose(f); f = fopen("/tmp/code", "rb"); q = mmap(page, 4096, PROT_READ | PROT_EXEC, MAP_PRIVATE | MAP_FIXED, fileno(f), 0); fclose(f); }
    else { leaf(r, 900 * n + 3); q = mremap(r, 4096, 4096, MREMAP_MAYMOVE | MREMAP_FIXED, page); }
    if (n % 3 != 2) munmap(r, 4096); if (q != page) { printf("no page there\n"); return; }
    sum = sum * 31 + all(n & 1 ? 150 : 3);
  }
  munmap(page, 4096); page = mmap(page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); leaf(page, 5); printf("other pages at the same place %x\n", sum);
}
int main(void) {
  page = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); callers = mmap(0, 65536, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); leaf(page, 1);
  for (int k = 0; k < CALLERS; k++) caller(callers + 4096 * k, page, 1000 * k);
  unsigned sum = 0;
  // each caller gets warm in its own time, so that each lies in a module of its own with its own copy of the short function
  for (int k = 0; k < CALLERS; k++) for (int n = 0; n < 400; n++) sum = sum * 31 + ((fn *)(callers + 4096 * k))(n);
  printf("before %x\n", sum);
  for (int round = 0; round < 6; round++) {
    if (round < 4) leaf(page, 100 * round + 7);                                    // the bytes change in place
    else { mprotect(page, 4096, PROT_READ | PROT_WRITE); leaf(page, 5000 * round); mprotect(page, 4096, PROT_READ | PROT_EXEC); if (round == 4) mprotect(page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC); }
    sum = 0; for (int k = 0; k < CALLERS; k++) for (int n = 0; n < 3 + 200 * (round & 1); n++) { int v = ((fn *)(callers + 4096 * k))(n); if (n == 1) printf("%d ", v); sum = sum * 31 + v; }
    printf("| after change %d %x\n", round, sum);
  }
  printf("changed by the running loop %x\n", running(20000)); printf("again %x\n", running(3000));
  mprotect(page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC); threads(); again(); printf("at the end %x\n", all(500));
  return 0;
}
