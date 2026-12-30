// A compute-bound guest for speed measurements: a mixing loop over a 64 KiB buffer, no system call until the end.
// Prints one 64-bit checksum, so the run is also checked against the native CPU.
//   spin [ROUNDS]   (default 64 rounds of 8192 words)
typedef unsigned long u64;

static u64 words[8192];

static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}

__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  u64 rounds = 64;
  if (argc > 1) { rounds = 0; for (const char *c = argv[1]; *c; c++) rounds = rounds * 10 + (u64)(*c - '0'); }
  u64 h = 0x9e3779b97f4a7c15ul;
  for (unsigned n = 0; n < 8192; n++) words[n] = h = h * 6364136223846793005ul + 1442695040888963407ul;
  for (u64 r = 0; r < rounds; r++)
    for (unsigned n = 0; n < 8192; n++) {
      u64 x = words[n] ^ (h >> 29);
      x *= 0xbf58476d1ce4e5b9ul;
      h = (h << 7 | h >> 57) + x;
      words[(n * 7 + 3) & 8191] ^= x >> 31;
    }
  char line[17];
  for (int n = 0; n < 16; n++) line[n] = "0123456789abcdef"[(h >> (60 - 4 * n)) & 15];
  line[16] = '\n';
  system_call(1, 1, (long)line, 17);
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}

// The kernel enters _start with RSP pointing at argc, then argv.
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
