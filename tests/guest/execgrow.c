// The kernel's executable map outgrowing its table while another thread is live.
// Prints its lines and exits 0 natively.
//   execgrow          a second thread (waiting on a futex), 96 separate executable mappings, then vfork + exec of itself ("child")
//   execgrow nothread the same without the thread
//   execgrow child    (the exec'd child) prints one line
//   gcc -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -no-pie -fno-asynchronous-unwind-tables -o execgrow execgrow.c
typedef unsigned long u64;
static long sys(long n, long a, long b, long c, long d, long e, long f) {
  long r; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory"); return r;
}
static char out[256]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void num(long v) { char d[24]; int n = 0; if (v < 0) { out[at++] = '-'; v = -v; } do d[n++] = '0' + v % 10; while (v /= 10); while (n) out[at++] = d[--n]; }
static void flush(void) { out[at++] = '\n'; sys(1, 1, (long)out, at, 0, 0, 0); at = 0; }
static int same(const char *a, const char *b) { for (; *a && *a == *b; a++, b++) {} return *a == *b; }
static volatile int release, threadDone;
static char threadStack[16384] __attribute__((aligned(16)));

// A thread that waits on `release` (futex), then exits. It runs no C code: it has no stack frame of its own.
static long startThread(void) {
  long r;
  __asm__ volatile(
    "mov $56, %%eax\n\tmov $0x50f00, %%edi\n\tmov %1, %%rsi\n\txor %%edx, %%edx\n\txor %%r10d, %%r10d\n\txor %%r8d, %%r8d\n\tsyscall\n\t"
    "test %%rax, %%rax\n\tjnz 2f\n"
    "1:\n\tmov $202, %%eax\n\tlea %2, %%rdi\n\txor %%esi, %%esi\n\txor %%edx, %%edx\n\txor %%r10d, %%r10d\n\tsyscall\n\t"
    "cmpl $0, %2\n\tje 1b\n\tmovl $1, %3\n\tmov $60, %%eax\n\txor %%edi, %%edi\n\tsyscall\n"
    "2:\n"
    : "=&a"(r) : "r"(threadStack + sizeof threadStack), "m"(release), "m"(threadDone) : "rcx", "rdx", "rsi", "rdi", "r8", "r10", "r11", "memory");
  return r;
}
// vfork, then exec `path` with `argv` in the child (no C code between the two); the parent gets the child's pid
static long spawn(const char *path, char **argv, char **envp) {
  long r;
  __asm__ volatile(
    "mov $58, %%eax\n\tsyscall\n\ttest %%rax, %%rax\n\tjnz 1f\n\t"
    "mov $59, %%eax\n\tmov %1, %%rdi\n\tmov %2, %%rsi\n\tmov %3, %%rdx\n\tsyscall\n\tmov $60, %%eax\n\tmov $127, %%edi\n\tsyscall\n"
    "1:\n"
    : "=&a"(r) : "r"(path), "r"(argv), "r"(envp) : "rcx", "rdx", "rsi", "rdi", "r11", "memory");
  return r;
}

__attribute__((force_align_arg_pointer)) void entry(long *stack) {
  long argc = stack[0]; char **argv = (char **)(stack + 1), **envp = argv + argc + 1;
  const char *which = argc > 1 ? argv[1] : "";
  if (same(which, "child")) { text("child ran"); flush(); sys(60, 0, 0, 0, 0, 0, 0); }
  const int thread = !same(which, "nothread");
  if (thread) { long t = startThread(); text("thread "); num(t > 0 ? 0 : t); flush(); }
  // 96 separate executable mappings: two pages placed by the kernel, the upper one unmapped again, so no two merge
  long failures = 0, first = 0;
  for (int n = 0; n < 96; n++) {
    long m = sys(9, 0, 0x2000, 5, 0x22, -1, 0);
    if (m < 0 || (m & 0xfff)) { if (!failures) first = m; failures++; continue; }
    long u = sys(11, m + 0x1000, 0x1000, 0, 0, 0, 0);
    if (u) { if (!failures) first = u; failures++; }
  }
  text("maps 96 failures "); num(failures); text(" first "); num(first); flush();
  char *childArgv[] = {argv[0], "child", 0};
  long pid = spawn(argv[0], childArgv, envp);
  int status = -1; long waited = pid > 0 ? sys(61, pid, (long)&status, 0, 0, 0, 0) : pid;
  text("spawn "); num(pid > 0 ? 0 : pid); text(" wait "); num(waited == pid ? 0 : waited); text(" status "); num(status); flush();
  if (thread) {
    release = 1; sys(202, (long)&release, 1, 1, 0, 0, 0);
    for (long spins = 0; !threadDone && spins < 100000000; spins++) sys(24, 0, 0, 0, 0, 0, 0);   // sched_yield until it exits
    text("thread done "); num(threadDone); flush();
  }
  sys(231, 0, 0, 0, 0, 0, 0);
}
__asm__(".text\n.globl _start\n_start:\n\tmov %rsp, %rdi\n\tand $-16, %rsp\n\tcall entry\n");
