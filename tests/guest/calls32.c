// i386 system call results: what EAX holds after int 0x80, compared with the native kernel. 32-bit only (-m32).
// Lines: write's count; write to a closed descriptor (-EBADF); an unknown call number (-ENOSYS); uname's status and sysname.
typedef unsigned u32;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[128]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void number(long v) { char d[12]; int n = 0; u32 m = v < 0 ? (u32)-v : (u32)v; if (v < 0) out[at++] = '-'; do d[n++] = '0' + m % 10; while (m /= 10); while (n) out[at++] = d[--n]; }
static void flush(void) { out[at++] = '\n'; sys3(4, 1, (long)out, at); at = 0; }
static char name[390];
__attribute__((force_align_arg_pointer)) void entry(void) {
  long written = sys3(4, 1, (long)"abc\n", 4);
  text("write "); number(written); flush();
  text("write-badfd "); number(sys3(4, 77, (long)"x", 1)); flush();
  text("unknown "); number(sys3(999, 0, 0, 0)); flush();
  long status = sys3(122, (long)name, 0, 0);
  text("uname "); number(status); text(" "); text(name); flush();
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
