// A store into code in a mapping that is not writable: natively SIGSEGV with
// SEGV_ACCERR at the stored byte, and the code is unchanged and still runs. Deterministic output.
//   gcc -O1 -static -no-pie -o smcfault smcfault.c
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static sigjmp_buf back;
static volatile uintptr_t faultAddress;
static volatile int faultCode;

__attribute__((noinline)) static int constant(void) { return 7; }

static void onSegv(int signal, siginfo_t *info, void *context) {
  (void)signal; (void)context;
  faultAddress = (uintptr_t)info->si_addr;
  faultCode = info->si_code;
  siglongjmp(back, 1);
}

int main(void) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = onSegv;
  action.sa_flags = SA_SIGINFO;
  sigaction(SIGSEGV, &action, 0);
  volatile uint8_t *code = (volatile uint8_t *)(uintptr_t)constant;
  uint8_t before = code[0];
  printf("call %d\n", constant());
  if (!sigsetjmp(back, 1)) {
    code[0] = 0xc3;   // the text segment is RX: this store must fault
    printf("stored (unexpected)\n");
  } else {
    printf("fault code %d at +%ld\n", faultCode, (long)(faultAddress - (uintptr_t)code));
  }
  printf("unchanged %d call %d\n", code[0] == before, constant());
  return 0;
}
