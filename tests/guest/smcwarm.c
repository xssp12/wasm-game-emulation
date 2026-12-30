// Code rewritten while the interpreter runs it and before it is compiled. One thread,
// static, no PIE: an RWX page holds `mov eax, imm32; ret`; it is called a few times (far below the promotion threshold), the immediate is
// rewritten, and it is called again. Each line is the value every call of one round returned. Two cases: `rwx` (the page stays RWX) and
// `wx` (W^X: the page is made RW, written, made RX again, as JITs do). Deterministic output; exit 0.
//   gcc -O1 -static -no-pie -o t0smc t0smc.c ; t0smc rwx|wx
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

static unsigned char *page;
static void write_imm(int value, int wx) {
  if (wx && mprotect(page, 4096, PROT_READ | PROT_WRITE)) { perror("mprotect rw"); _exit(2); }
  memcpy(page + 1, &value, 4);
  if (wx && mprotect(page, 4096, PROT_READ | PROT_EXEC)) { perror("mprotect rx"); _exit(2); }
}

int main(int argc, char **argv) {
  int wx = argc > 1 && strcmp(argv[1], "wx") == 0;
  page = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED) { perror("mmap"); return 2; }
  page[0] = 0xb8; page[5] = 0xc3;                     // mov eax, imm32 ; ret
  write_imm(1, 0);
  if (wx && mprotect(page, 4096, PROT_READ | PROT_EXEC)) { perror("mprotect rx"); return 2; }
  int (*fn)(void) = (int (*)(void))page;
  for (int round = 1; round <= 10; round++) {
    int seen[5];
    for (int call = 0; call < 5; call++) seen[call] = fn();
    printf("round %d:", round);
    for (int call = 0; call < 5; call++) printf(" %d", seen[call]);
    printf("\n");
    write_imm(round + 1, wx);
  }
  return 0;
}
