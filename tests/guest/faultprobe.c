// Faults that the handler resolves are progress. Linux delivers every one of them.
//   faultprobe          probe: one store instruction walks down 64 PROT_NONE pages; the SIGSEGV handler makes each page read-write
//                       track: 40 rounds of mprotect(PROT_READ) and a store to the same address; the handler makes it writable again
//   faultprobe storm    the handler returns without fixing anything: Linux loops forever; the emulator ends the guest
#define _GNU_SOURCE
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

enum { PAGES = 64, ROUNDS = 40, PAGE = 4096 };
static volatile int faults, storm;

static void handler(int sig, siginfo_t *info, void *context) {
  (void)sig; (void)context;
  faults++;
  if (storm) return;
  uintptr_t page = (uintptr_t)info->si_addr & ~(uintptr_t)(PAGE - 1);
  if (mprotect((void *)page, PAGE, PROT_READ | PROT_WRITE)) _exit(90);
}

int main(int argc, char **argv) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = handler;
  action.sa_flags = SA_SIGINFO;
  sigaction(SIGSEGV, &action, 0);
  char *base = mmap(0, PAGES * PAGE, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (base == MAP_FAILED) return 91;
  if (argc > 1 && !strcmp(argv[1], "storm")) {
    storm = 1;
    printf("storm start\n"); fflush(stdout);
    *(volatile int *)base = 1;
    printf("storm ended with %d faults\n", faults);
    return 0;
  }
  // one store instruction at one RIP, a new page each time (a stack-probe loop)
  char *top = base + (PAGES - 1) * PAGE + 8;
  long n = PAGES;
  __asm__ volatile("1: movl %k1, (%0)\n\tsub $4096, %0\n\tdec %1\n\tjnz 1b" : "+r"(top), "+r"(n) : : "memory");
  long sum = 0;
  for (int i = 0; i < PAGES; i++) sum += *(int *)(base + i * PAGE + 8);
  printf("probe faults=%d sum=%ld\n", faults, sum);
  faults = 0;
  for (int i = 0; i < ROUNDS; i++) {
    if (mprotect(base, PAGE, PROT_READ)) return 92;
    *(volatile int *)(base + 16) = i;
  }
  printf("track faults=%d last=%d\n", faults, *(int *)(base + 16));
  return 0;
}
