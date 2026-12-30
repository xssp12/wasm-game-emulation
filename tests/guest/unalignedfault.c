// A misaligned locked access that faults. On x86 a LOCK RMW on a page that is read-only, PROT_NONE or unmapped raises SIGSEGV
// before anything is written, wherever the operand lies: inside a word, across a word edge, across a 64-byte line, across a page edge (either page being the denied one). The
// handler reports si_code and whether si_addr lies inside the operand, checks (when the memory is readable) that nothing was written, then makes the pages writable (or maps the
// unmapped one); the instruction is retried and must give the native result.
//   gcc -O1 -static -no-pie -o unalignedfault unalignedfault.c
#define _GNU_SOURCE
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#define PAGE 4096
static unsigned char *region;           // 4 pages
static volatile int hits, last_code, last_inrange, last_unchanged, check_unchanged;
static unsigned long op_start; static int op_width;
static unsigned char snap[64];
static int page_state[4];   // 1: the page is unmapped (the handler maps it again; a mapped page only gets its protection back)
static void on_segv(int sig, siginfo_t *info, void *context) {
  (void)sig; (void)context;
  hits++; last_code = info->si_code;
  unsigned long a = (unsigned long)info->si_addr;
  last_inrange = a >= op_start && a < op_start + (unsigned long)op_width;
  last_unchanged = 1;
  if (check_unchanged) last_unchanged = memcmp((void *)(op_start - 8), snap, 24) == 0;
  for (int p = 0; p < 4; p++) {
    if (page_state[p]) { mmap(region + p * PAGE, PAGE, PROT_READ | PROT_WRITE, MAP_FIXED | MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); page_state[p] = 0; }
    else mprotect(region + p * PAGE, PAGE, PROT_READ | PROT_WRITE);
  }
}
__attribute__((noinline)) static unsigned long xadd16(void *p, unsigned long v) { uint16_t t = (uint16_t)v; __asm__ volatile("lock xaddw %0, %1" : "+r"(t), "+m"(*(uint16_t *)p) :: "cc"); return t; }
__attribute__((noinline)) static unsigned long xadd32(void *p, unsigned long v) { uint32_t t = (uint32_t)v; __asm__ volatile("lock xaddl %0, %1" : "+r"(t), "+m"(*(uint32_t *)p) :: "cc"); return t; }
__attribute__((noinline)) static unsigned long xadd64(void *p, unsigned long v) { uint64_t t = v; __asm__ volatile("lock xaddq %0, %1" : "+r"(t), "+m"(*(uint64_t *)p) :: "cc"); return t; }
__attribute__((noinline)) static unsigned long xchg16(void *p, unsigned long v) { uint16_t t = (uint16_t)v; __asm__ volatile("xchgw %0, %1" : "+r"(t), "+m"(*(uint16_t *)p) :: "memory"); return t; }
__attribute__((noinline)) static unsigned long cas32(void *p, unsigned long v) { uint32_t acc = 0x07060504u, want = (uint32_t)v; __asm__ volatile("lock cmpxchgl %2, %1" : "+a"(acc), "+m"(*(uint32_t *)p) : "r"(want) : "cc"); return acc; }
__attribute__((noinline)) static unsigned long cas64(void *p, unsigned long v) { uint64_t acc = 0x0706050403020100ull, want = v; __asm__ volatile("lock cmpxchgq %2, %1" : "+a"(acc), "+m"(*(uint64_t *)p) : "r"(want) : "cc"); return acc; }
typedef unsigned long (*fn_t)(void *, unsigned long);
// protections per page: R = PROT_READ, W = read-write, N = PROT_NONE, U = unmapped
typedef struct { const char *name; fn_t fn; int width; int offset; const char *prot; } Case;
static const Case cases[] = {
  {"inword xadd16 ro", xadd16, 2, 1, "RWWW"}, {"inword xadd32 ro", xadd32, 4, 2, "RWWW"}, {"cross-word xadd32 ro", xadd32, 4, 6, "RWWW"},
  {"cross-word xadd64 ro", xadd64, 8, 3, "RWWW"}, {"cross-word cas64 ro", cas64, 8, 5, "RWWW"}, {"cross-word xchg16 ro", xchg16, 2, 7, "RWWW"},
  {"line-split cas32 ro", cas32, 4, 62, "RWWW"}, {"line-split xadd64 ro", xadd64, 8, 61, "RWWW"},
  {"page-edge xadd64 second ro", xadd64, 8, PAGE - 3, "WRWW"}, {"page-edge xadd64 first ro", xadd64, 8, PAGE - 3, "RWWW"},
  {"page-edge xadd32 second none", xadd32, 4, PAGE - 2, "WNWW"}, {"page-edge cas32 first none", cas32, 4, PAGE - 1, "NWWW"},
  {"inword xadd32 none", xadd32, 4, 1, "NWWW"}, {"inword xadd16 unmapped", xadd16, 2, 3, "UWWW"}, {"cross-word xadd64 unmapped", xadd64, 8, 2, "UWWW"},
  {"page-edge xadd64 second unmapped", xadd64, 8, PAGE - 5, "WUWW"},
};
int main(void) {
  region = mmap(0, 4 * PAGE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_sigaction = on_segv; sa.sa_flags = SA_SIGINFO; sigaction(SIGSEGV, &sa, 0);
  for (unsigned c = 0; c < sizeof cases / sizeof cases[0]; c++) {
    const Case *k = &cases[c];
    for (int p = 0; p < 4; p++) {
      if (page_state[p]) { mmap(region + p * PAGE, PAGE, PROT_READ | PROT_WRITE, MAP_FIXED | MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); page_state[p] = 0; }
      mprotect(region + p * PAGE, PAGE, PROT_READ | PROT_WRITE);
    }
    for (int i = 0; i < 4 * PAGE; i++) region[i] = (unsigned char)(0x31 + 7 * (i & 255) + c);
    // an offset under 128 is inside page 0 at +64 (so that the 8-byte window before it exists); a larger one is from the start of the region
    unsigned char *at = region + (k->offset < 128 ? 64 + k->offset : k->offset);
    memcpy(snap, at - 8, 24);
    op_start = (unsigned long)at; op_width = k->width; hits = 0; last_code = 0; last_inrange = 0; last_unchanged = 1;
    int readable = 1;
    for (int p = 0; p < 4; p++) {
      char s = k->prot[p];
      if (s == 'R') mprotect(region + p * PAGE, PAGE, PROT_READ);
      else if (s == 'N') { mprotect(region + p * PAGE, PAGE, PROT_NONE); readable = 0; }
      else if (s == 'U') { munmap(region + p * PAGE, PAGE); page_state[p] = 1; readable = 0; }
    }
    check_unchanged = readable;
    unsigned long r = k->fn(at, 0x1122334455667788ul);
    char hexv[64]; for (int i = 0; i < 24; i++) sprintf(hexv + 2 * i, "%02x", at[i - 8]);
    printf("%s: hits=%d code=%d inrange=%d unchanged=%d result=%016lx mem=%s\n", k->name, hits, last_code, last_inrange, last_unchanged, r, hexv);
  }
  return 0;
}
