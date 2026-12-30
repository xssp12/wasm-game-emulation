// XINUSE census: the XSTATE_BV word XSAVE writes (RFBM = 7) and the one in a signal frame's XSAVE header, after short
// all-asm sequences that put the x87 / SSE / AVX components in or out of their initial state. Each case runs its setup and the XSAVE (or the kill
// syscall) in one asm block, so no libc code (which uses AVX and vzeroupper) runs between them. Prints "case xsave=N" or "case frame=N".
#define _GNU_SOURCE
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <ucontext.h>
#include <unistd.h>
static uint8_t area[4096] __attribute__((aligned(64)));
static volatile uint64_t frame_bv;
static void handler(int sig, siginfo_t* info, void* context) {
  (void)sig; (void)info;
  const uint8_t* fp = (const uint8_t*)((ucontext_t*)context)->uc_mcontext.fpregs;
  uint32_t magic; memcpy(&magic, fp + 464, 4);
  uint64_t bv = ~0ull; if (magic == 0x46505853u) memcpy(&bv, fp + 512, 8);
  frame_bv = bv;
}
static const uint32_t ones[8] __attribute__((aligned(32))) = {1, 2, 3, 4, 5, 6, 7, 8};
static const uint32_t zeros[8] __attribute__((aligned(32))) = {0};
static const uint32_t high[8] __attribute__((aligned(32))) = {0, 0, 0, 0, 0, 0, 0, 9};   /* the upper half non-zero only in its top 64 bits */
// setup sequences (AT&T); each ends with the component states the case names
#define INIT_ALL "fninit\n\tvzeroall\n\tldmxcsr %[mx]\n\t"          /* x87 init, every xmm / ymm zero, MXCSR default */
#define S_INIT INIT_ALL
#define S_X87 INIT_ALL "fld1\n\t"
#define S_FCW INIT_ALL "fldcw %[cw]\n\t"
#define S_XMM INIT_ALL "movdqa %[one], %%xmm3\n\t"
#define S_XMMZERO INIT_ALL "movdqa %[one], %%xmm3\n\tpxor %%xmm3, %%xmm3\n\t"
#define S_MXCSR INIT_ALL "ldmxcsr %[mx2]\n\t"
#define S_YMM INIT_ALL "vmovdqu %[one8], %%ymm5\n\t"
#define S_YMMZERO256 INIT_ALL "vmovdqu %[one8], %%ymm5\n\tvmovdqu %[zero8], %%ymm5\n\t"
#define S_YMMVEX128 INIT_ALL "vmovdqu %[one8], %%ymm5\n\tvmovdqa %[one], %%xmm5\n\t"
#define S_YMMVZU INIT_ALL "vmovdqu %[one8], %%ymm5\n\tvzeroupper\n\t"
#define S_YMMSSE INIT_ALL "vmovdqu %[one8], %%ymm5\n\tmovdqa %[one], %%xmm5\n\t"
#define S_XRSTOR0 INIT_ALL "vmovdqu %[one8], %%ymm5\n\tfld1\n\tmovl $0x1f80, 24(%[a])\n\tmovq $0, 512(%[a])\n\tmovq $0, 520(%[a])\n\tmov $7, %%eax\n\txor %%edx, %%edx\n\txrstor (%[a])\n\tmov $39, %%eax\n\tsyscall\n\t"   /* getpid: ends the block (XRSTOR + XSAVE in one unit exceed the translator's local cap) */
#define S_VEX128 INIT_ALL "vmovdqa %[one], %%xmm5\n\t"
#define S_VZUVEX128 INIT_ALL "vmovdqu %[one8], %%ymm5\n\tvzeroupper\n\tvmovdqa %[one], %%xmm5\n\tvpaddd %%xmm5, %%xmm5, %%xmm3\n\t"
#define S_HIGHLANE INIT_ALL "vmovdqu %[hi8], %%ymm5\n\t"
#define S_YMM15 INIT_ALL "vmovdqu %[one8], %%ymm15\n\t"
#define S_LEGACYSSE INIT_ALL "movdqa %[one], %%xmm5\n\tpaddd %%xmm5, %%xmm3\n\t"
#define OPS(setup) setup
#define XS(name, setup) static void name(void) {                                                                     \
    memset(area, 0, sizeof area);                                                                                   \
    __asm__ volatile(setup "mov $7, %%eax\n\txor %%edx, %%edx\n\txsave (%[a])"                                      \
                     : : [a] "r"(area), [mx] "m"(mxdef), [mx2] "m"(mxalt), [cw] "m"(cw), [one] "m"(ones), [one8] "m"(ones), [zero8] "m"(zeros), [hi8] "m"(high) \
                     : "rax", "rdx", "memory", "xmm3", "xmm5", "xmm15", "st");                                                \
    uint64_t bv; memcpy(&bv, area + 512, 8); printf("%-15s xsave=%llu\n", #name, (unsigned long long)bv); }
/* xrstor_init: bits 0 / 1 read 0 or 3 run to run right after XRSTOR of the initial state (probably: a context switch restores them as in use), so only
 * bit 2 is printed for it */
#define XS4(name, setup) static void name(void) {                                                                    \
    memset(area, 0, sizeof area);                                                                                   \
    __asm__ volatile(setup "mov $7, %%eax\n\txor %%edx, %%edx\n\txsave (%[a])"                                      \
                     : : [a] "r"(area), [mx] "m"(mxdef), [mx2] "m"(mxalt), [cw] "m"(cw), [one] "m"(ones), [one8] "m"(ones), [zero8] "m"(zeros), [hi8] "m"(high) \
                     : "rax", "rcx", "rdx", "r11", "memory", "xmm3", "xmm5", "xmm15", "st");                                       \
    uint64_t bv; memcpy(&bv, area + 512, 8); printf("%-15s xsave&4=%llu\n", #name, (unsigned long long)(bv & 4)); }
#define SG(name, setup) static void name##_sig(void) {                                                               \
    memset(area, 0, sizeof area); frame_bv = 99; long pid = getpid();                                                                               \
    __asm__ volatile(setup "mov $62, %%eax\n\tmov %[p], %%rdi\n\tmov $10, %%esi\n\tsyscall"                          \
                     : : [a] "r"(area), [p] "r"(pid), [mx] "m"(mxdef), [mx2] "m"(mxalt), [cw] "m"(cw), [one] "m"(ones), [one8] "m"(ones), [zero8] "m"(zeros), [hi8] "m"(high) \
                     : "rax", "rdx", "rdi", "rsi", "rcx", "r11", "memory", "xmm3", "xmm5", "xmm15", "st");                          \
    printf("%-15s frame=%llu\n", #name, (unsigned long long)(frame_bv & 7)); }   /* the emulator XCR0 = 7 (this CPU adds PKRU, bit 9) */
static const uint32_t mxdef = 0x1f80, mxalt = 0x1f80 | 0x6000;   /* round toward zero */
static const uint16_t cw = 0x27f;                                /* precision control 53-bit */
#define BOTH(name, setup) XS(name, setup) SG(name, setup)
BOTH(init, S_INIT) BOTH(x87_fld1, S_X87) BOTH(x87_fcw, S_FCW) BOTH(xmm_nonzero, S_XMM) BOTH(xmm_rezeroed, S_XMMZERO) BOTH(mxcsr_only, S_MXCSR)
BOTH(ymm_nonzero, S_YMM) BOTH(ymm_zero256, S_YMMZERO256) BOTH(ymm_vex128, S_YMMVEX128) BOTH(ymm_vzeroupper, S_YMMVZU) BOTH(ymm_sse_write, S_YMMSSE)
XS4(xrstor_init, S_XRSTOR0) SG(xrstor_init, S_XRSTOR0)
BOTH(vex128_only, S_VEX128) BOTH(vzu_then_vex128, S_VZUVEX128) BOTH(legacy_sse, S_LEGACYSSE) BOTH(ymm_high_lane, S_HIGHLANE) BOTH(ymm15_only, S_YMM15)
int main(void) {
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_sigaction = handler; sa.sa_flags = SA_SIGINFO; sigaction(SIGUSR1, &sa, 0);
  init(); x87_fld1(); x87_fcw(); xmm_nonzero(); xmm_rezeroed(); mxcsr_only(); ymm_nonzero(); ymm_zero256(); ymm_vex128(); ymm_vzeroupper(); ymm_sse_write(); xrstor_init(); vex128_only(); vzu_then_vex128(); legacy_sse(); ymm_high_lane(); ymm15_only();
  init_sig(); x87_fld1_sig(); x87_fcw_sig(); xmm_nonzero_sig(); xmm_rezeroed_sig(); mxcsr_only_sig(); ymm_nonzero_sig(); ymm_zero256_sig(); ymm_vex128_sig();
  ymm_vzeroupper_sig(); ymm_sse_write_sig(); xrstor_init_sig(); vex128_only_sig(); vzu_then_vex128_sig(); legacy_sse_sig(); ymm_high_lane_sig(); ymm15_only_sig();
  return 0;
}
