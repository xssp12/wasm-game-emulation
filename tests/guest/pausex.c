// PAUSE (f3 90) as executed code: a counted loop with PAUSE keeps every register
// and flag, and a spin-wait with PAUSE sees another thread's store. Deterministic output.
//   gcc -O1 -static -no-pie -pthread -o pausex pausex.c
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>

static atomic_int go, done;

static void *waiter(void *arg) {
  (void)arg;
  while (!atomic_load_explicit(&go, memory_order_acquire)) __asm__ volatile("pause");
  atomic_store_explicit(&done, 1, memory_order_release);
  return 0;
}

int main(void) {
  // 1. PAUSE changes no register and no flag: CF and ZF set before, read after; rax / rcx / rdx survive.
  uint64_t rax = 0x1122334455667788ull, rcx = 1000, rdx = 0x0f0f0f0f0f0f0f0full, flags = 0;
  __asm__ volatile(
    "1: stc\n\t"
    "xor %%r8d, %%r8d\n\t"          // ZF = 1, CF = 0 ...
    "stc\n\t"                       // ... CF = 1
    "pause\n\t"
    "pushfq\n\t"
    "pop %%r9\n\t"
    "and $0x41, %%r9\n\t"           // CF | ZF
    "add %%r9, %3\n\t"
    "dec %1\n\t"
    "jnz 1b\n\t"
    : "+a"(rax), "+c"(rcx), "+d"(rdx), "+r"(flags) : : "r8", "r9", "cc");
  printf("loop rax %016llx rcx %llu rdx %016llx flags %llu\n", (unsigned long long)rax, (unsigned long long)rcx,
         (unsigned long long)rdx, (unsigned long long)flags);
  // 2. The prefixed and repeated forms decode as PAUSE / NOP too.
  __asm__ volatile(".byte 0xf3, 0x90\n\t.byte 0x66, 0xf3, 0x90\n\t.byte 0xf3, 0xf3, 0x90" ::: "memory");
  printf("forms ok\n");
  // 3. A spin-wait with PAUSE sees another thread's store.
  pthread_t thread;
  pthread_create(&thread, 0, waiter, 0);
  atomic_store_explicit(&go, 1, memory_order_release);
  while (!atomic_load_explicit(&done, memory_order_acquire)) __asm__ volatile("pause");
  pthread_join(thread, 0);
  printf("spin ok\n");
  return 0;
}
