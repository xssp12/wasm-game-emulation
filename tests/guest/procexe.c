// readlink of /proc/self/exe and /proc/PID/exe. Prints whether
// each answer is the program's own path (argv[0], an absolute path in both runs) and the answer's length; exits 0 natively.
//   gcc -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -no-pie -fno-asynchronous-unwind-tables -o procexe procexe.c
static long sys(long n, long a, long b, long c) {
  long r; __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory"); return r;
}
static char out[512]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void num(long v) { char d[24]; int n = 0; if (v < 0) { out[at++] = '-'; v = -v; } do d[n++] = '0' + v % 10; while (v /= 10); while (n) out[at++] = d[--n]; }
static void flush(void) { out[at++] = '\n'; sys(1, 1, (long)out, at); at = 0; }
static long length(const char *s) { long n = 0; while (s[n]) n++; return n; }
static int prefix(const char *a, long n, const char *b) { for (long k = 0; k < n; k++) if (a[k] != b[k]) return 0; return b[n] == 0; }
static void check(const char *label, const char *path, const char *self) {
  char buffer[256]; long n = sys(89, (long)path, (long)buffer, sizeof buffer);
  text(label); text(" "); num(n < 0 ? n : 0); text(" self "); num(n > 0 && prefix(buffer, n, self)); text(" length-ok "); num(n == length(self)); flush();
}
__attribute__((force_align_arg_pointer)) void entry(long *stack) {
  const char *self = (const char *)stack[1];
  int given = 0; for (const char *a = self; a[0] && a[1] && a[2]; a++) if (a[0] == '/' && a[1] == '.' && a[2] == '.') given = 1;
  if (!given) check("self", "/proc/self/exe", self);   // argv[0] is the canonical path only when it has no ".."
  char pidPath[64] = "/proc/"; long pid = sys(39, 0, 0, 0), digits = 0, p = pid; char d[24];
  do d[digits++] = '0' + p % 10; while (p /= 10);
  int k = 6; while (digits) pidPath[k++] = d[--digits]; const char *tail = "/exe"; while (*tail) pidPath[k++] = *tail++; pidPath[k] = 0;
  if (!given) check("pid", pidPath, self);
  { char b[64]; long n = sys(89, (long)"/proc", (long)b, sizeof b); text("proc "); num(n); flush(); }                 // a directory: -22
  { char b[64]; long n = sys(89, (long)"/proc/self", (long)b, sizeof b), value = 0, ok = n > 0; for (long q = 0; ok && q < n; q++) { ok = b[q] >= '0' && b[q] <= '9'; value = value * 10 + b[q] - '0'; }
    text("self-link is pid "); num(ok && value == pid); flush(); }                                                    // the PID
  { char b[256]; long n = sys(89, (long)"/proc/self/exe", (long)b, sizeof b), dots = 0, given = 0;                  // canonical: no "/.." even when started
    for (long q = 0; q + 2 < n; q++) if (b[q] == '/' && b[q + 1] == '.' && b[q + 2] == '.') dots = 1;                //   through one (argv[0] has it)
    for (const char *a = self; a[0] && a[1] && a[2]; a++) if (a[0] == '/' && a[1] == '.' && a[2] == '.') given = 1;
    text("canonical given-dots "); num(given); text(" link-dots "); num(dots); flush(); }
  char small[4]; long n = sys(89, (long)"/proc/self/exe", (long)small, sizeof small);
  text("truncated "); num(n); flush();                                        // readlink truncates without a terminator: 4
  sys(60, 0, 0, 0);
}
__asm__(".text\n.globl _start\n_start:\n\tmov %rsp, %rdi\n\tand $-16, %rsp\n\tcall entry\n");
