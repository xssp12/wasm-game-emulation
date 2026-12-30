// A system-call-bound guest for speed measurements: N getppid calls (each a full round trip through the kernel), nothing else.
// Prints how many calls returned a non-negative value, so the output is the same natively and in the emulator.
//   sysloop [N]   (default 1000)
typedef unsigned long u64;

static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}

__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  u64 calls = 1000, good = 0;
  if (argc > 1) { calls = 0; for (const char *c = argv[1]; *c; c++) calls = calls * 10 + (u64)(*c - '0'); }
  for (u64 n = 0; n < calls; n++) if (system_call(110, 0, 0, 0) >= 0) good++;
  char line[24]; int at = 23;
  line[at] = '\n';
  do { line[--at] = (char)('0' + good % 10); good /= 10; } while (good);
  system_call(1, 1, (long)(line + at), 24 - at);
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}

// The kernel enters _start with RSP pointing at argc, then argv.
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
