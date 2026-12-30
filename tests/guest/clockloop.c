// Clock value check for frame loops: 10^6 clock_gettime(CLOCK_MONOTONIC) calls in a tight loop, as a game's
// QueryPerformanceCounter-style timing does. Freestanding (raw system calls), as sleepread.c. Output (the same natively): the call count and how many reads
// were non-decreasing; the harness times the run (wclock on / off).
typedef unsigned long u64;
static long sys6(long n, long a, long b, long c, long d, long e, long f) {
  long ret; register long r10 __asm__("r10") = d; register long r8 __asm__("r8") = e; register long r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(ret) : "a"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return ret;
}
struct ts { long sec, nsec; };
static char out[128]; static int used;
static void put(const char *t) { while (*t && used < (int)sizeof out) out[used++] = *t++; }
static void num(u64 v) { char d[24]; int n = 0; do { d[n++] = '0' + v % 10; v /= 10; } while (v); while (n) out[used++] = d[--n]; }
void _start(void) {
  long n = 1000000, ok = 0, last = 0;
  for (long i = 0; i < n; i++) {
    struct ts t; if (sys6(228, 1, (long)&t, 0, 0, 0, 0) != 0) continue;
    long v = t.sec * 1000000000L + t.nsec; if (v >= last) ok++; last = v;
  }
  put("clockloop "); num(n); put(" nondecreasing "); num(ok); put("\n");
  sys6(1, 1, (long)out, used, 0, 0, 0);
  sys6(60, 0, 0, 0, 0, 0, 0);
}
