// MAP_SHARED|MAP_ANONYMOUS across fork: parent and child see each other's writes to a shared anonymous
// mapping; a private one stays private. Each case prints what the reader saw. Freestanding; build as the other guests.   shmfork [N]
//   0: the child writes, exits; the parent reads after wait4      1: the parent writes after fork; the child reads after a pipe message
//   2: three children in turn add 1 to a shared counter          3: control: a MAP_PRIVATE mapping, the child's write is not seen
//   4: the second page made read-only before fork; the child writes the first page    5: the child writes, then unmaps, then exits
//   6: a grandchild writes; the parent reads after both have ended                    7: the parent's write before fork is seen by the child
//   8: read-only at fork; the child makes it writable again, writes, exits; the parent reads
//   9: a word the parent wrote before fork and changes after it: the child reads the new value (after a pipe message)
typedef unsigned long u64;
static long system_call6(long number, long first, long second, long third, long fourth, long fifth, long sixth) {
  long result; register long r10 __asm__("r10") = fourth, r8 __asm__("r8") = fifth, r9 __asm__("r9") = sixth;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third), "r"(r10), "r"(r8), "r"(r9)
                   : "rcx", "r11", "memory");
  return result;
}
static long system_call(long number, long first, long second, long third) { return system_call6(number, first, second, third, 0, 0, 0); }
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void line(const char *name, u64 a, u64 b) { at = 0; text(name); text(" "); hex(a); text(" "); hex(b); text("\n"); system_call(1, 1, (long)out, at); }

static volatile u64 *map(int flags) { return (volatile u64 *)system_call6(9, 0, 8192, 3, flags, -1, 0); }   // 8 KiB, read-write
static long fork(void) { return system_call(57, 0, 0, 0); }
static void quit(long code) { system_call(60, code, 0, 0); }
static u64 reap(long child) { int status = 0; system_call6(61, child, (long)&status, 0, 0, 0, 0); return (u64)(unsigned)status; }
enum { SHARED = 0x21, PRIVATE = 0x22 };
static int run(unsigned n) {
  switch (n) {
  case 0: { volatile u64 *m = map(SHARED); m[0] = 1; long c = fork(); if (c == 0) { m[0] = 0x1111; m[600] = 0x2222; quit(0); }
          u64 s = reap(c); line("child.wrote", m[0], m[600]); line("child.status", s, 0); } return 1;
  case 1: { volatile u64 *m = map(SHARED); int p[2]; system_call(22, (long)p, 0, 0); long c = fork();
          if (c == 0) { char b; system_call(0, p[0], (long)&b, 1); quit(m[1] == 0x3333 && m[900] == 0x4444 ? 7 : 9); }
          m[1] = 0x3333; m[900] = 0x4444; system_call(1, p[1], (long)"x", 1); line("parent.wrote", reap(c), 0); } return 1;
  case 2: { volatile u64 *m = map(SHARED); m[3] = 0;
          for (int i = 0; i < 3; i++) { long c = fork(); if (c == 0) { m[3] = m[3] + 1; quit(0); } reap(c); }
          line("counter", m[3], 0); } return 1;
  case 3: { volatile u64 *m = map(PRIVATE); m[0] = 5; long c = fork(); if (c == 0) { m[0] = 6; quit(0); } reap(c); line("private", m[0], 0); } return 1;
  case 4: { volatile u64 *m = map(SHARED); m[0] = 1; system_call(10, (long)m + 4096, 4096, 1); long c = fork();
          if (c == 0) { m[2] = 0x5555; quit(0); } reap(c); line("split", m[2], m[512]); } return 1;
  case 5: { volatile u64 *m = map(SHARED); long c = fork(); if (c == 0) { m[4] = 0x6666; system_call(11, (long)m, 8192, 0); quit(0); }
          reap(c); line("unmapped", m[4], 0); } return 1;
  case 6: { volatile u64 *m = map(SHARED); long c = fork();
          if (c == 0) { long g = fork(); if (g == 0) { m[5] = 0x7777; quit(0); } reap(g); quit(0); }
          reap(c); line("grandchild", m[5], 0); } return 1;
  case 7: { volatile u64 *m = map(SHARED); m[6] = 0x8888; long c = fork(); if (c == 0) quit(m[6] == 0x8888 ? 3 : 4);
          line("before.fork", reap(c), 0); } return 1;
  case 8: { volatile u64 *m = map(SHARED); system_call(10, (long)m, 8192, 1); long c = fork();
          if (c == 0) { system_call(10, (long)m, 8192, 3); m[7] = 0x9999; quit(0); } reap(c); line("reprotected", m[7], 0); } return 1;
  case 9: { volatile u64 *m = map(SHARED); int p[2]; system_call(22, (long)p, 0, 0); m[8] = 0xaaaa; long c = fork();
          if (c == 0) { char b; system_call(0, p[0], (long)&b, 1); quit(m[8] == 0xbbbb ? 5 : m[8] == 0xaaaa ? 6 : 8); }
          m[8] = 0xbbbb; system_call(1, p[1], (long)"x", 1); line("rewritten", reap(c), 0); } return 1;
  default: return 0;
  }
}
__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  if (argc > 1) { unsigned n = 0; for (const char *c = argv[1]; *c; c++) n = n * 10 + (unsigned)(*c - '0'); run(n); }
  else for (unsigned n = 0; run(n); n++) {}
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
