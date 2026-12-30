// A time read after a sleep is never earlier than the sleep's end.
// Freestanding (raw system calls), as mirrorx.c. Two processes (the parent and one forked child) each run every section; each prints one line per section
// with its role (the harness sorts the output). Sections:
//   abs-mono  10^4 x: clock_gettime(MONOTONIC) = t; clock_nanosleep(MONOTONIC, TIMER_ABSTIME, t + d); clock_gettime(MONOTONIC) >= t + d
//   rel-sleep 10^4 x: clock_gettime(MONOTONIC) = t; nanosleep(d); clock_gettime(MONOTONIC) >= t + d
//   abs-real  2000 x: the same as abs-mono with CLOCK_REALTIME
//   order     10^4 x: clock_gettime(REALTIME) = a; gettimeofday = v; time = s; clock_gettime(REALTIME) = b: a <= v <= b (at us), a.sec <= s <= b.sec;
//             and MONOTONIC / BOOTTIME / REALTIME each non-decreasing over the section
// d = 50 + 37 * (i % 7) us. Output: "<role> <section> <ok>/<n>"; natively every count is full.
typedef unsigned long u64;
#define NS 1000000000L
static long sys6(long n, long a, long b, long c, long d, long e, long f) {
  long ret; register long r10 __asm__("r10") = d; register long r8 __asm__("r8") = e; register long r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(ret) : "a"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return ret;
}
struct ts { long sec, nsec; };
static char out[512]; static int used;
static void put(const char *t) { while (*t && used < (int)sizeof out) out[used++] = *t++; }
static void num(u64 v) { char d[24]; int n = 0; do { d[n++] = '0' + v % 10; v /= 10; } while (v); while (n) out[used++] = d[--n]; }
static void flush(void) { sys6(1, 1, (long)out, used, 0, 0, 0); used = 0; }
static long now(int id) { struct ts t; if (sys6(228, id, (long)&t, 0, 0, 0, 0) != 0) return -1; return t.sec * NS + t.nsec; }
static void line(const char *role, const char *what, long ok, long n) { put(role); put(" "); put(what); put(" "); num(ok); put("/"); num(n); put("\n"); flush(); }
static void run(const char *role) {
  long ok = 0, n = 10000;
  for (long i = 0; i < n; i++) {
    long d = (50 + 37 * (i % 7)) * 1000L, t = now(1), target = t + d;
    struct ts at = {target / NS, target % NS};
    while (sys6(230, 1, 1 /* TIMER_ABSTIME */, (long)&at, 0, 0, 0) == -4) {}
    if (t >= 0 && now(1) >= target) ok++;
  }
  line(role, "abs-mono", ok, n);
  ok = 0;
  for (long i = 0; i < n; i++) {
    long d = (50 + 37 * (i % 7)) * 1000L, t = now(1);
    struct ts rq = {0, d}, rem;
    while (sys6(35, (long)&rq, (long)&rem, 0, 0, 0, 0) == -4) rq = rem;
    if (t >= 0 && now(1) >= t + d) ok++;
  }
  line(role, "rel-sleep", ok, n);
  ok = 0; n = 2000;
  for (long i = 0; i < n; i++) {
    long d = (50 + 37 * (i % 7)) * 1000L, t = now(0), target = t + d;
    struct ts at = {target / NS, target % NS};
    while (sys6(230, 0, 1, (long)&at, 0, 0, 0) == -4) {}
    if (t >= 0 && now(0) >= target) ok++;
  }
  line(role, "abs-real", ok, n);
  ok = 0; n = 10000;
  long lm = 0, lb = 0, lr = 0, mono = 0;
  for (long i = 0; i < n; i++) {
    long a = now(0); struct ts tv; long g = sys6(96, (long)&tv, 0, 0, 0, 0, 0); long s = sys6(201, 0, 0, 0, 0, 0, 0); long b = now(0);
    long v = tv.sec * NS + tv.nsec * 1000L, m = now(1), bt = now(7);
    if (a >= 0 && g == 0 && v >= a / 1000 * 1000 && v <= b && s >= a / NS && s <= b / NS) ok++;
    if (m >= lm && bt >= lb && a >= lr) mono++;
    lm = m; lb = bt; lr = b;
  }
  line(role, "order", ok, n);
  line(role, "nondecreasing", mono, n);
}
void _start(void) {
  long pid = sys6(57, 0, 0, 0, 0, 0, 0);
  run(pid == 0 ? "child" : "parent");
  if (pid != 0) { int status = 0; sys6(61, pid, (long)&status, 0, 0, 0, 0); }
  sys6(60, 0, 0, 0, 0, 0, 0);
}
