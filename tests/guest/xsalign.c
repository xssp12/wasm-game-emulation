// XSAVE and XRSTOR on an area 16 bytes off 64-byte alignment: #GP, delivered as SIGSEGV, before the second line is written.
// A translator without the 64-byte alignment rule prints "after". Freestanding; build as the other guests with -mavx -mxsave.
// xsalign N   (0: XSAVE, 1: XRSTOR of a valid area)
static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static unsigned char area[1024 + 64] __attribute__((aligned(64)));
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  const int restore = argc > 1 && argv[1][0] == '1';
  if (restore) for (int i = 512 + 16; i < 576 + 16; i++) area[i] = 0;   // a valid header (XSTATE_BV 0) at the misaligned area
  system_call(1, 1, (long)"start\n", 6);
  if (restore) __asm__ volatile("xrstor (%0)" :: "r"(area + 16), "a"(7), "d"(0) : "memory");
  else __asm__ volatile("xsave (%0)" :: "r"(area + 16), "a"(7), "d"(0) : "memory");
  system_call(1, 1, (long)"after\n", 6);
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
