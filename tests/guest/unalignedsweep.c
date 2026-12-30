// Locked read-modify-writes on every alignment. x86 runs a LOCK RMW, an XCHG with memory and a LOCK CMPXCHG on any
// address: inside one 8-byte word, across a word edge, across a 64-byte line. For each operation and width (2, 4, 8 bytes) and each of 34 offsets from a 64-byte
// aligned buffer (0..17 and 56..71: aligned, misaligned inside a word, across a word, across a line) it fills a 40-byte window with a pattern, runs the one instruction
// and prints the result register, the flags it leaves (SF ZF AF PF CF from LAHF, OF from SETO) and the 24 bytes around the operand, so a neighbour that was disturbed
// shows. Then two-thread counts: a 4-byte counter inside a word that both threads increment, and a 4-byte counter against a 2-byte ALIGNED atomic counter that
// share one 8-byte word (neither may lose an increment: a misaligned operation may only be retried by a neighbour's update, never overwrite it).
//   gcc -O1 -static -no-pie -pthread -o unalignedsweep unalignedsweep.c      unalignedsweep [sweep|count]
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
static unsigned char buf[320] __attribute__((aligned(64)));
#define BASE 64
typedef unsigned long (*op_fn)(void *p, unsigned long v, unsigned *fl);
// two-operand forms: lock OP reg, mem  (t takes the old value for xadd and xchg)
#define OP2(NAME, MNEM, S, T) \
  static unsigned long NAME##S(void *p, unsigned long v, unsigned *fl) { \
    T t = (T)v; unsigned a; \
    __asm__ volatile(MNEM " %2, %1\n\tlahf\n\tseto %%al" : "=a"(a), "+m"(*(T *)p), "+r"(t) :: "cc"); \
    *fl = a & 0xd5ffu; return (T)t; }
// xchg has no flags: lahf/seto still run, they report whatever the previous instruction left, so xchg is built without them
#define XCHG(S, T) \
  static unsigned long xchg##S(void *p, unsigned long v, unsigned *fl) { \
    T t = (T)v; __asm__ volatile("xchg" #S " %0, %1" : "+r"(t), "+m"(*(T *)p) :: "memory"); *fl = 0; return (T)t; }
#define ONE(NAME, MNEM, S, T) \
  static unsigned long NAME##S(void *p, unsigned long v, unsigned *fl) { \
    unsigned a; (void)v; \
    __asm__ volatile(MNEM " %1\n\tlahf\n\tseto %%al" : "=a"(a), "+m"(*(T *)p) :: "cc"); \
    *fl = a & 0xd5ffu; return 0; }
#define FAMILY(S, T) \
  OP2(xadd, "lock xadd" #S, S, T) OP2(add, "lock add" #S, S, T) OP2(sub, "lock sub" #S, S, T) OP2(and, "lock and" #S, S, T) OP2(or, "lock or" #S, S, T) \
  OP2(xor, "lock xor" #S, S, T) OP2(bts, "lock bts" #S, S, T) OP2(btr, "lock btr" #S, S, T) OP2(btc, "lock btc" #S, S, T) XCHG(S, T) \
  ONE(neg, "lock neg" #S, S, T) ONE(not, "lock not" #S, S, T) ONE(inc, "lock inc" #S, S, T) ONE(dec, "lock dec" #S, S, T)
FAMILY(w, uint16_t)
FAMILY(l, uint32_t)
FAMILY(q, uint64_t)
// cmpxchg hit and miss: the old value in the accumulator and ZF
#define CASX(S, T) \
  static unsigned long cashit##S(void *p, unsigned long v, unsigned *fl) { \
    T cur = *(volatile T *)p, want = (T)v, acc = cur; unsigned char z; \
    __asm__ volatile("lock cmpxchg" #S " %3, %1\n\tsetz %2" : "+a"(acc), "+m"(*(T *)p), "=q"(z) : "r"(want) : "cc"); *fl = z; return (T)acc; } \
  static unsigned long casmiss##S(void *p, unsigned long v, unsigned *fl) { \
    T cur = *(volatile T *)p, want = (T)v, acc = (T)(cur ^ 1); unsigned char z; \
    __asm__ volatile("lock cmpxchg" #S " %3, %1\n\tsetz %2" : "+a"(acc), "+m"(*(T *)p), "=q"(z) : "r"(want) : "cc"); *fl = z; return (T)acc; }
CASX(w, uint16_t)
CASX(l, uint32_t)
CASX(q, uint64_t)
// cmpxchg flags: after a lock cmpxchg they are those of CMP acc, mem; all six are read
#define CASF(S, T) \
  static unsigned long casflags##S(void *p, unsigned long v, unsigned *fl) { \
    T cur = *(volatile T *)p, want = (T)v, acc = (T)(cur + 3); unsigned a; \
    __asm__ volatile("lock cmpxchg" #S " %3, %1\n\tlahf\n\tseto %%al" : "=a"(a), "+m"(*(T *)p) : "0"(acc), "r"(want) : "cc"); *fl = a & 0xd5ffu; return 0; }
CASF(w, uint16_t)
CASF(l, uint32_t)
CASF(q, uint64_t)
typedef struct { const char *name; op_fn fn[3]; unsigned mask; } Row;   // widths 2, 4, 8; the flag bits x86 defines for the instruction
#define ROW(n, m) {#n, {n##w, n##l, n##q}, m}
static const Row rows[] = {ROW(xadd, 0xd5ff), ROW(add, 0xd5ff), ROW(sub, 0xd5ff), ROW(and, 0xc5ff), ROW(or, 0xc5ff), ROW(xor, 0xc5ff), ROW(bts, 0x0100), ROW(btr, 0x0100), ROW(btc, 0x0100),
  ROW(xchg, 0), ROW(neg, 0xd5ff), ROW(not, 0), ROW(inc, 0xd4ff), ROW(dec, 0xd4ff),
  {"cashit", {cashitw, cashitl, cashitq}, 0xffff}, {"casmiss", {casmissw, casmissl, casmissq}, 0xffff}, {"casflags", {casflagsw, casflagsl, casflagsq}, 0xd5ff}};
static void hex(char *out, const unsigned char *p, int n) { for (int i = 0; i < n; i++) sprintf(out + 2 * i, "%02x", p[i]); }
static void sweep(void) {
  static const int widths[3] = {2, 4, 8};
  for (unsigned r = 0; r < sizeof rows / sizeof rows[0]; r++)
    for (int wi = 0; wi < 3; wi++)
      for (int k = 0; k < 34; k++) {
        int off = k < 18 ? k : 56 + (k - 18);
        for (int i = 0; i < 320; i++) buf[i] = (unsigned char)(0x31 + 7 * i + r);
        unsigned char *p = buf + BASE + off; unsigned fl = 0;
        // the operand value: bts/btr/btc take a bit index within the operand (3), the others a value that touches the top byte of the operand
        unsigned long v = (r >= 6 && r <= 8) ? 3 : (0x0102030405060708ul * (r + 1)) ^ 0x8000000000000001ul;
        unsigned long res = rows[r].fn[wi](p, v, &fl);
        char win[64]; hex(win, buf + BASE + off - 8, 24);
        printf("%s w%d o%d r=%016lx f=%04x %s\n", rows[r].name, widths[wi], off, res, fl & rows[r].mask, win);
      }
}
static unsigned char *c4; static unsigned char *c2;
static void *w4(void *arg) { (void)arg; for (int i = 0; i < 100000; i++) { uint32_t one = 1; __asm__ volatile("lock xaddl %0, %1" : "+r"(one), "+m"(*(uint32_t *)c4) :: "cc"); } return 0; }
static void *w2(void *arg) { (void)arg; for (int i = 0; i < 30000; i++) { uint16_t one = 1; __asm__ volatile("lock xaddw %0, %1" : "+r"(one), "+m"(*(uint16_t *)c2) :: "cc"); } return 0; }
static void count(void) {
  // A: 4 bytes at offset 1 of a word (inside it), both threads
  memset(buf, 0, sizeof buf); c4 = buf + BASE + 1;
  pthread_t t[2]; for (int k = 0; k < 2; k++) pthread_create(&t[k], 0, w4, 0); for (int k = 0; k < 2; k++) pthread_join(t[k], 0);
  printf("inword4 count %u (want 200000)\n", *(uint32_t *)c4);
  // B: 4 bytes at offset 1 (bytes 1..4) against an ALIGNED 2-byte counter at offset 6 (bytes 6..7) of the same 8-byte word
  memset(buf, 0, sizeof buf); c4 = buf + BASE + 1; c2 = buf + BASE + 6;
  pthread_create(&t[0], 0, w4, 0); pthread_create(&t[1], 0, w2, 0); pthread_join(t[0], 0); pthread_join(t[1], 0);
  printf("neighbour count4 %u (want 100000) count2 %u (want 30000) bytes0,5 %02x %02x\n", *(uint32_t *)c4, *(uint16_t *)c2, buf[BASE], buf[BASE + 5]);
  // C: 2 bytes at offset 3 (bytes 3..4) against an aligned 2-byte counter at offset 6, and a 2-byte at offset 1 on the same word
  memset(buf, 0, sizeof buf); c4 = buf + BASE + 2; c2 = buf + BASE + 6;
  pthread_create(&t[0], 0, w4, 0); pthread_create(&t[1], 0, w2, 0); pthread_join(t[0], 0); pthread_join(t[1], 0);
  printf("neighbour2 count4 %u (want 100000) count2 %u (want 30000)\n", *(uint32_t *)c4, *(uint16_t *)c2);
}
int main(int argc, char **argv) {
  if (argc < 2 || !strcmp(argv[1], "sweep")) sweep();
  if (argc < 2 || !strcmp(argv[1], "count")) count();
  return 0;
}
