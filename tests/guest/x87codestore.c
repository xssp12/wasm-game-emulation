// x87 stores that the kernel has to re-run. Compiled code leaves at a denied store with the state
// committed up to the instruction before it, and the kernel re-runs that one instruction. x87 work earlier in the same unit (fld, fadd) must be part of
// that committed state. Pages that are readable, writable AND executable are denied by design (the access table never grants W on an executable
// mapping), so every store to one takes that path; the same stores to a RW page do not and are the control. Each case does `fld a; fadd b; STORE; fnstsw`
// in ONE asm statement (one unit), the store being FST/FSTP m32/m64/m80 or FIST/FISTP/FISTTP m16/m32/m64, and prints the 16 bytes around the store
// (a sentinel 0xa5 shows the width), the TOP field of the status word, and whether the stack was empty after. Further cases: a store across a page
// edge with the pages differently protected, x87 stores that write machine code which is then called (the first body was called and translated
// before), and a PROT_READ page whose SIGSEGV handler makes it writable: the faulting store is retried and must see the x87 work before it.
// Build: gcc -O1 -static -no-pie -o x87codestore x87codestore.c      x87codestore [N]   (N: case N only)
#define _GNU_SOURCE
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

static void sentinel(unsigned char *p) { memset(p, 0xa5, 16); }
static void bytes(char *out, const unsigned char *p) { for (int i = 0; i < 16; i++) sprintf(out + 2 * i, "%02x", p[i]); }

// st0 = a + b; STORE; the status word. Only TOP (bits 11-13) is kept: the exception flags are a different defect (RESULT group 3).
#define STORE_CASE(name, store)                                                                                           \
  __attribute__((noinline)) static unsigned short name(void *dst, const double *s) {                                      \
    unsigned short sw;                                                                                                    \
    __asm__ volatile("fldl (%1)\n\tfaddl 8(%1)\n\t" store "\n\tfnstsw %0" : "=a"(sw) : "r"(s), "r"(dst) : "memory", "st", "st(1)"); \
    return sw;                                                                                                            \
  }
STORE_CASE(f_fst32, "fsts (%2)\n\tfstp %%st(0)")
STORE_CASE(f_fstp32, "fstps (%2)")
STORE_CASE(f_fst64, "fstl (%2)\n\tfstp %%st(0)")
STORE_CASE(f_fstp64, "fstpl (%2)")
STORE_CASE(f_fstp80, "fstpt (%2)")
STORE_CASE(f_fist16, "fists (%2)\n\tfstp %%st(0)")
STORE_CASE(f_fist32, "fistl (%2)\n\tfstp %%st(0)")
STORE_CASE(f_fistp16, "fistps (%2)")
STORE_CASE(f_fistp32, "fistpl (%2)")
STORE_CASE(f_fistp64, "fistpll (%2)")
STORE_CASE(f_fisttp16, "fisttps (%2)")
STORE_CASE(f_fisttp32, "fisttpl (%2)")
STORE_CASE(f_fisttp64, "fisttpll (%2)")

typedef unsigned short (*store_fn)(void *, const double *);
static const struct { const char *name; store_fn fn; } STORES[] = {
  {"fst.m32", f_fst32}, {"fstp.m32", f_fstp32}, {"fst.m64", f_fst64}, {"fstp.m64", f_fstp64}, {"fstp.m80", f_fstp80},
  {"fist.m16", f_fist16}, {"fist.m32", f_fist32}, {"fistp.m16", f_fistp16}, {"fistp.m32", f_fistp32}, {"fistp.m64", f_fistp64},
  {"fisttp.m16", f_fisttp16}, {"fisttp.m32", f_fisttp32}, {"fisttp.m64", f_fisttp64}};
#define NSTORES (int)(sizeof STORES / sizeof *STORES)
static const double INPUTS[2][2] = {{3.25, 0.5}, {-2.5, -0.25}};     // 3.75 -> fist 4, fisttp 3; -2.75 -> fist -3, fisttp -2 (all exact in x87 and in a double)

static unsigned short fsw_now(void) { unsigned short s; __asm__ volatile("fnstsw %0" : "=a"(s)); return s; }

static void report(const char *name, const char *page, int set, const unsigned char *dst, unsigned short sw) {
  char hex[33]; bytes(hex, dst);
  printf("%s %s set%d %s top=%x empty=%d\n", name, page, set, hex, (sw >> 11) & 7, (fsw_now() & 0x3800) == 0);
  fflush(stdout);
}

static int only = -1, number = 0;
static int want(void) { return only < 0 || only == number++; }

static void cases_pages(void) {
  struct { const char *name; int prot; } pages[] = {{"rwx", PROT_READ | PROT_WRITE | PROT_EXEC}, {"rw", PROT_READ | PROT_WRITE}};
  for (int p = 0; p < 2; p++) {
    unsigned char *page = mmap(0, 8192, pages[p].prot, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    for (int i = 0; i < NSTORES; i++) for (int set = 0; set < 2; set++) {
      if (!want()) continue;
      unsigned char *dst = page + 64 * i; sentinel(dst);
      unsigned short sw = STORES[i].fn(dst, INPUTS[set]);
      report(STORES[i].name, pages[p].name, set, dst, sw);
    }
    munmap(page, 8192);
  }
}

// A store across the edge between two pages that are protected differently (first/second): the kernel must take the whole store or none.
static void cases_cross(void) {
  struct { const char *name; int first, second; } mixes[] = {
    {"rw|rwx", PROT_READ | PROT_WRITE, PROT_READ | PROT_WRITE | PROT_EXEC},
    {"rwx|rw", PROT_READ | PROT_WRITE | PROT_EXEC, PROT_READ | PROT_WRITE},
    {"rwx|rwx", PROT_READ | PROT_WRITE | PROT_EXEC, PROT_READ | PROT_WRITE | PROT_EXEC}};
  for (int m = 0; m < 3; m++) {
    unsigned char *base = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    mprotect(base, 4096, mixes[m].first); mprotect(base + 4096, 4096, mixes[m].second);
    for (int i = 0; i < NSTORES; i++) {
      if (STORES[i].fn != f_fstp64 && STORES[i].fn != f_fstp80 && STORES[i].fn != f_fistp32) continue;
      if (!want()) continue;
      unsigned char *dst = base + 4096 - 3;
      memset(base + 4096 - 16, 0xa5, 32);
      unsigned short sw = STORES[i].fn(dst, INPUTS[0]);
      char hex[65]; for (int k = 0; k < 16; k++) sprintf(hex + 2 * k, "%02x", base[4096 - 8 + k]);
      printf("%s cross %s %s top=%x empty=%d\n", STORES[i].name, mixes[m].name, hex, (sw >> 11) & 7, (fsw_now() & 0x3800) == 0);
      fflush(stdout);
    }
    munmap(base, 8192);
  }
}

// Other accesses and exits of a unit after x87 work in the same unit: an integer store, an SSE store, LOCK ADD / XCHG / CMPXCHG, PUSH and POP on a stack that is a
// RWX page, REP MOVSB, and a raw SYSCALL (which also leaves the unit). `fld a; fadd b; ACCESS; fstp r`: r must be a + b whatever the access did.
#define OTHER_CASE(name, access, ...)                                                                                       \
  __attribute__((noinline)) static void name(unsigned char *p, const double *s, double *r) {                              \
    __asm__ volatile("fldl (%[s])\n\tfaddl 8(%[s])\n\t" access "\n\tfstpl (%[r])" : : [s] "r"(s), [r] "r"(r), [p] "r"(p) : "memory", "st", "st(1)", __VA_ARGS__); \
  }
OTHER_CASE(o_mov, "movl $0x11223344, (%[p])", "cc")
OTHER_CASE(o_movups, "pcmpeqd %%xmm0, %%xmm0\n\tmovups %%xmm0, (%[p])", "xmm0")
OTHER_CASE(o_lockadd, "lock addl $5, (%[p])", "cc")
OTHER_CASE(o_xchg, "movl $0x55667788, %%edx\n\txchgl %%edx, (%[p])", "rdx")
OTHER_CASE(o_cmpxchg, "movl $0x01010101, %%eax\n\tmovl $0x0a0b0c0d, %%edx\n\tlock cmpxchgl %%edx, (%[p])", "rax", "rdx")
OTHER_CASE(o_push, "mov %%rsp, %%rbx\n\tlea 2048(%[p]), %%rsp\n\tmovq $0x1122, %%rcx\n\tpush %%rcx\n\tpop %%rdx\n\tmov %%rbx, %%rsp", "rbx", "rcx", "rdx")
OTHER_CASE(o_rep, "mov %[p], %%rdi\n\tlea 64(%[s]), %%rsi\n\tmov $16, %%ecx\n\tcld\n\trep movsb", "rdi", "rsi", "rcx")
OTHER_CASE(o_fxsave, "fxsave (%[p])", "cc")
OTHER_CASE(o_syscall, "mov $39, %%eax\n\tsyscall", "rax", "rcx", "r11")
static const struct { const char *name; void (*fn)(unsigned char *, const double *, double *); } OTHERS[] = {
  {"mov", o_mov}, {"movups", o_movups}, {"lock-add", o_lockadd}, {"xchg", o_xchg}, {"lock-cmpxchg", o_cmpxchg}, {"push-pop", o_push}, {"rep-movsb", o_rep}, {"fxsave", o_fxsave}, {"syscall", o_syscall}};
static void cases_other(void) {
  struct { const char *name; int prot; } pages[] = {{"rwx", PROT_READ | PROT_WRITE | PROT_EXEC}, {"rw", PROT_READ | PROT_WRITE}};
  double in[10] = {3.25, 0.5};
  for (int p = 0; p < 2; p++) for (int i = 0; i < (int)(sizeof OTHERS / sizeof *OTHERS); i++) {
    if (!want()) continue;
    unsigned char *page = mmap(0, 4096, pages[p].prot, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    memset(page, 0x01, 4096); for (int k = 0; k < 16; k++) ((unsigned char *)in)[64 + k] = (unsigned char)(0xc0 + k);
    double r = -1; OTHERS[i].fn(page, in, &r);
    char hex[33], hex2[33]; bytes(hex, page); bytes(hex2, page + 2040);
    if (OTHERS[i].fn == o_fxsave) strcpy(hex, "-"), strcpy(hex2, "-");           // the image differs from the hardware's in places; only the x87 state around it is compared
    printf("%s %s result=%g %s %s empty=%d\n", OTHERS[i].name, pages[p].name, r, hex, hex2, (fsw_now() & 0x3800) == 0);
    fflush(stdout);
    munmap(page, 4096);
  }
}

// x87 stores write `mov eax, N; ret`; the body was run (and translated) with N = 7 before.
__attribute__((noinline)) static unsigned short copy64(void *dst, const unsigned long *src) { unsigned short sw; __asm__ volatile("fildll (%1)\n\tfistpll (%2)\n\tfnstsw %0" : "=a"(sw) : "r"(src), "r"(dst) : "memory", "st"); return sw; }
__attribute__((noinline)) static unsigned short copy64f(void *dst, const unsigned long *src) { unsigned short sw; __asm__ volatile("fldl (%1)\n\tfstpl (%2)\n\tfnstsw %0" : "=a"(sw) : "r"(src), "r"(dst) : "memory", "st"); return sw; }
static void cases_code(void) {
  if (!want()) return;
  unsigned char *code = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  static const unsigned char seven[8] = {0xb8, 7, 0, 0, 0, 0xc3, 0, 0};
  memcpy(code, seven, 8);
  int (*call)(void) = (int (*)(void))code;
  int r0 = call();                                                      // translated now, with 7
  unsigned long v42 = 0x0000c30000002ab8ul;                             // bytes b8 2a 00 00 00 c3 00 00 (mov eax, 42; ret)
  unsigned short sw1 = copy64(code, &v42);                              // fild / fistp m64 into the body just run
  int r1 = call();
  unsigned long v43 = 0x0000c30000002bb8ul;                             // mov eax, 43; ret, as the bits of a double (tiny, not a NaN, not changed by fld/fstp)
  unsigned short sw2 = copy64f(code, &v43);
  int r2 = call();
  printf("code first=%d fistp=%d fstp=%d top=%x,%x empty=%d\n", r0, r1, r2, (sw1 >> 11) & 7, (sw2 >> 11) & 7, (fsw_now() & 0x3800) == 0);
  fflush(stdout);
  munmap(code, 4096);
}

// A PROT_READ page: the store faults, the handler makes the page writable, the kernel retries the store, which must see the x87 work before it.
static unsigned char *guarded; static volatile int hits;
static void on_segv(int sig, siginfo_t *info, void *context) { (void)sig; (void)info; (void)context; hits++; mprotect(guarded, 4096, PROT_READ | PROT_WRITE); }
// The same for a load: fld a; fadd b; fadd [guarded] (PROT_NONE); fstp r.
__attribute__((noinline)) static void load_case(const double *s, const double *g, double *r) {
  __asm__ volatile("fldl (%0)\n\tfaddl 8(%0)\n\tfaddl (%1)\n\tfstpl (%2)" : : "r"(s), "r"(g), "r"(r) : "memory", "st", "st(1)");
}
static void cases_signal(void) {
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_sigaction = on_segv; sa.sa_flags = SA_SIGINFO; sigaction(SIGSEGV, &sa, 0);
  for (int i = 0; i < NSTORES; i++) {
    if (STORES[i].fn != f_fstp64 && STORES[i].fn != f_fstp80 && STORES[i].fn != f_fistp32 && STORES[i].fn != f_fst32) continue;
    if (!want()) continue;
    guarded = mmap(0, 4096, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); hits = 0;
    unsigned char *dst = guarded + 8;
    unsigned short sw = STORES[i].fn(dst, INPUTS[0]);
    char hex[33]; bytes(hex, dst);
    printf("%s handler hits=%d %s top=%x empty=%d\n", STORES[i].name, hits, hex, (sw >> 11) & 7, (fsw_now() & 0x3800) == 0);
    fflush(stdout);
    munmap(guarded, 4096);
  }
  if (!want()) return;
  guarded = mmap(0, 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); hits = 0;
  double in[2] = {3.25, 0.5}, r = -1;
  mprotect(guarded, 4096, PROT_READ | PROT_WRITE); *(double *)(guarded + 16) = 0.25; mprotect(guarded, 4096, PROT_NONE);
  load_case(in, (double *)(guarded + 16), &r);
  printf("load handler hits=%d result=%g empty=%d\n", hits, r, (fsw_now() & 0x3800) == 0);
  fflush(stdout);
  munmap(guarded, 4096);
}

int main(int argc, char **argv) {
  if (argc > 1) only = (int)strtol(argv[1], 0, 10);
  cases_pages(); cases_cross(); cases_other(); cases_code(); cases_signal();
  return 0;
}
