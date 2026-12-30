// Trap-like instructions in user mode: INT3 (cc), INT 3 (cd 03), INT1 / ICEBP
// (f1), HLT (f4), IN al,dx (ec), OUT dx,al (ee), INT 0x41 (cd 41): the signal, si_code, si_addr, the trap number and the error code
// from the frame, and where the saved RIP points relative to the instruction. Execution continues after the instruction (the
// handler moves RIP past it when it points at it). Deterministic output.
//   gcc -O1 -static -no-pie -o trapx trapx.c
#define _GNU_SOURCE
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <ucontext.h>
extern char at_cc[], at_cd3[], at_f1[], at_f4[], at_ec[], at_ee[], at_cd41[];
static volatile uintptr_t where; static volatile int length;
static void on(int s, siginfo_t *i, void *u) {
  ucontext_t *c = u; uintptr_t rip = c->uc_mcontext.gregs[REG_RIP];
  long addr = i->si_addr ? (long)((uintptr_t)i->si_addr - where) : -999;
  printf("  sig %d code %d addr %s trapno %lld err %lld rip %+ld rf %lld\n", s, i->si_code, addr == -999 ? "0" : addr == 0 ? "+0" : addr > 0 ? "after" : "before",
         (long long)c->uc_mcontext.gregs[REG_TRAPNO], (long long)c->uc_mcontext.gregs[REG_ERR], (long)(rip - where),
         (long long)(c->uc_mcontext.gregs[REG_EFL] >> 16 & 1));
  if (rip == where) c->uc_mcontext.gregs[REG_RIP] = rip + length;
}
#define CASE(name, label, bytes, n) do { printf("%s\n", name); where = (uintptr_t)label; length = n; \
  __asm__ volatile(".globl " #label "\n" #label ":\n\t.byte " bytes ::: "memory"); } while (0)
int main(void) {
  struct sigaction a; memset(&a, 0, sizeof a); a.sa_sigaction = on; a.sa_flags = SA_SIGINFO | SA_NODEFER;
  sigaction(SIGTRAP, &a, 0); sigaction(SIGSEGV, &a, 0); sigaction(SIGILL, &a, 0);
  setvbuf(stdout, 0, _IONBF, 0);
  CASE("int3", at_cc, "0xcc", 1);
  CASE("int 3", at_cd3, "0xcd, 0x03", 2);
  CASE("int1", at_f1, "0xf1", 1);
  CASE("hlt", at_f4, "0xf4", 1);
  CASE("in", at_ec, "0xec", 1);
  CASE("out", at_ee, "0xee", 1);
  CASE("int 0x41", at_cd41, "0xcd, 0x41", 2);
  printf("done\n");
  return 0;
}
