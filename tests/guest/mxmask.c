// MXCSR_MASK census: bytes 24..31 (MXCSR, MXCSR_MASK) of the area FXSAVE (with and
// without REX.W) and XSAVE (RFBM 7, 3, 2, 4, 1) write, over an area filled with 0xa5 first. MXCSR is printed as its control bits (& 0xffc0): the emulator
// does not keep the exception flags (D-MXCSR-FLAGS). XSAVE writes MXCSR and MXCSR_MASK only when RFBM requests SSE or AVX, so RFBM 1 leaves the fill.
// Also the XSAVE image in a signal frame. Prints "case mxcsr=X mask=Y".
#define _GNU_SOURCE
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <ucontext.h>
#include <unistd.h>
static uint8_t area[4096] __attribute__((aligned(64)));
static volatile uint32_t frame_mx, frame_mask;
static void show(const char *name, const uint8_t *p, int control) {
  uint32_t mx, mask; memcpy(&mx, p + 24, 4); memcpy(&mask, p + 28, 4);
  printf("%-10s mxcsr=%08x mask=%08x\n", name, control ? mx & 0xffc0 : mx, mask); }
static void handler(int sig, siginfo_t *info, void *context) {
  (void)sig; (void)info; const uint8_t *fp = (const uint8_t *)((ucontext_t *)context)->uc_mcontext.fpregs;
  memcpy((void *)&frame_mx, fp + 24, 4); memcpy((void *)&frame_mask, fp + 28, 4); }
static void xs(const char *name, uint32_t rfbm) {
  memset(area, 0xa5, sizeof area);
  __asm__ volatile("xor %%edx, %%edx\n\txsave (%0)" : : "r"(area), "a"(rfbm) : "rdx", "memory");
  show(name, area, rfbm & 6); }
int main(void) {
  static const uint32_t rz = 0x7f80;   /* round toward zero, all exceptions masked */
  uint32_t old; __asm__ volatile("stmxcsr %0\n\tldmxcsr %1" : "=m"(old) : "m"(rz));
  memset(area, 0xa5, sizeof area); __asm__ volatile("fxsave (%0)" : : "r"(area) : "memory"); show("fxsave", area, 1);
  memset(area, 0xa5, sizeof area); __asm__ volatile("fxsave64 (%0)" : : "r"(area) : "memory"); show("fxsave64", area, 1);
  xs("xsave7", 7); xs("xsave3", 3); xs("xsave2", 2); xs("xsave4", 4); xs("xsave1", 1);
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_sigaction = handler; sa.sa_flags = SA_SIGINFO; sigaction(SIGUSR1, &sa, 0);
  kill(getpid(), SIGUSR1); printf("%-10s mxcsr=%08x mask=%08x\n", "frame", frame_mx & 0xffc0, frame_mask);
  __asm__ volatile("ldmxcsr %0" : : "m"(old));
  return 0; }
