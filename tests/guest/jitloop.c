// A guest that makes and removes code, as JITs do, writing only to memory that is not executable at the time (write xor execute: a store into executable
// memory takes the reference path, which the host test door does not have). Every round maps a page read/write, writes `mov eax, imm32; ret`, makes it
// read/execute, calls it and unmaps it (phase 1); then, on one kept page, every round takes execute away, rewrites it, gives execute back and calls it (phase 2).
// Each unmap and each loss of execute is a decrease of executable memory the kernel retires. Those calls go through `jumped_call`, whose SYSCALL instruction is
// reached by a jump, so a unit starts at it (the per-unit SYSCALL route, as through a libc wrapper). Prints the two sums of the values the generated code returned.
//   jitloop [ROUNDS]   (default 100)
typedef unsigned long u64;

static long system_call6(long number, long a, long b, long c, long d, long e, long f) {
  long result;
  register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return result;
}
// number, a, b, c -> the system call's result; the SYSCALL is the target of a jump.
long jumped_call(long number, long a, long b, long c);
__asm__(".globl jumped_call\njumped_call:\n\tmov %rdi, %rax\n\tmov %rsi, %rdi\n\tmov %rdx, %rsi\n\tmov %rcx, %rdx\n\tjmp 1f\n\t.p2align 4\n1:\tsyscall\n\tret\n");
#define MMAP 9
#define MPROTECT 10
#define MUNMAP 11

static void emit(unsigned char *code, unsigned value) {
  code[0] = 0xb8; code[1] = value; code[2] = value >> 8; code[3] = value >> 16; code[4] = value >> 24; code[5] = 0xc3;
}
static void decimal(char *line, int *at, u64 value) { char digits[24]; int n = 0; do { digits[n++] = (char)('0' + value % 10); value /= 10; } while (value); while (n) line[(*at)++] = digits[--n]; }

__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  u64 rounds = 100, first = 0, second = 0;
  if (argc > 1) { rounds = 0; for (const char *c = argv[1]; *c; c++) rounds = rounds * 10 + (u64)(*c - '0'); }
  for (u64 r = 0; r < rounds; r++) {
    unsigned char *page = (unsigned char *)system_call6(MMAP, 0, 4096, 3, 0x22, -1, 0);
    if ((long)page < 0) system_call6(60, 1, 0, 0, 0, 0, 0);
    emit(page, (unsigned)(r * 2654435761u));
    system_call6(MPROTECT, (long)page, 4096, 5, 0, 0, 0);
    first += ((unsigned (*)(void))page)();
    jumped_call(MUNMAP, (long)page, 4096, 0);
  }
  unsigned char *kept = (unsigned char *)system_call6(MMAP, 0, 4096, 5, 0x22, -1, 0);
  for (u64 r = 0; r < rounds; r++) {
    jumped_call(MPROTECT, (long)kept, 4096, 3);                                    // read/write: execute taken away
    emit(kept, (unsigned)(r * 40503u + 7));
    system_call6(MPROTECT, (long)kept, 4096, 5, 0, 0, 0);                          // read/execute
    second += ((unsigned (*)(void))kept)();
  }
  char line[64]; int at = 0;
  decimal(line, &at, first); line[at++] = ' '; decimal(line, &at, second); line[at++] = '\n';
  system_call6(1, 1, (long)line, at, 0, 0, 0);
  system_call6(60, 0, 0, 0, 0, 0, 0);
  __builtin_unreachable();
}

// The kernel enters _start with RSP pointing at argc, then argv.
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
