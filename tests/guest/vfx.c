// The VEX scalar compares whose predicate is a negation (NLT, NLE,
// NGT, NGE), ss and sd, register and memory operands, plus other scalar-float forms. Each case sets xmm0 /
// xmm1 / xmm11 / xmm14, runs one instruction and prints xmm0 and xmm1 as bits (the upper lanes must be kept from the first source).
#include <stdint.h>
#include <stdio.h>
#include <string.h>
static const float a4[4] __attribute__((aligned(16))) = {1.5f, -2.0f, 3.0f, 4.0f};
static const float b4[4] __attribute__((aligned(16))) = {2.5f, -2.0f, 0.0f, -1.0f};
static const float n4[4] __attribute__((aligned(16))) = {__builtin_nanf(""), 7.0f, 8.0f, 9.0f};
static const double ad[2] __attribute__((aligned(16))) = {1.5, -2.0};
static const double bd[2] __attribute__((aligned(16))) = {2.5, 3.0};
static const float m1 = 2.0f, mlo = 1.0f;
static const double md = 2.0;
static void run(const char* name, int k) {
  uint8_t o0[16], o1[16]; uint64_t x[4];
#define C(K, I) case K: __asm__ volatile("vmovaps %[a], %%xmm0\n\tvmovaps %[b], %%xmm1\n\tvmovaps %[b], %%xmm14\n\tvmovaps %[a], %%xmm11\n\t" I "\n\tvmovdqu %%xmm0, %[o0]\n\tvmovdqu %%xmm1, %[o1]" \
     : [o0] "=m"(o0), [o1] "=m"(o1) : [a] "m"(a4), [b] "m"(b4), [nan] "m"(n4), [ad] "m"(ad), [bd] "m"(bd), [m] "m"(m1), [lo] "m"(mlo), [md] "m"(md) : "xmm0", "xmm1", "xmm2", "xmm11", "xmm14"); break;
  switch (k) {
    C(0, "vcmpnltss %%xmm0, %%xmm14, %%xmm1") C(1, "vcmpnless %%xmm0, %%xmm14, %%xmm1") C(2, "vcmpngtss %%xmm0, %%xmm14, %%xmm1")
    C(3, "vcmpngess %%xmm0, %%xmm14, %%xmm1") C(4, "vcmpnltss %[m], %%xmm14, %%xmm1") C(5, "vcmpnless %[lo], %%xmm0, %%xmm1")
    C(6, "vmovaps %[nan], %%xmm14\n\tvcmpnless %%xmm0, %%xmm14, %%xmm1") C(7, "vmovaps %[nan], %%xmm14\n\tvcmpngtss %%xmm0, %%xmm14, %%xmm1")
    C(8, "vmovapd %[ad], %%xmm0\n\tvmovapd %[bd], %%xmm14\n\tvcmpnltsd %%xmm0, %%xmm14, %%xmm1")
    C(9, "vmovapd %[ad], %%xmm0\n\tvmovapd %[bd], %%xmm14\n\tvcmpnlesd %[md], %%xmm14, %%xmm1")
    C(10, "vmovapd %[ad], %%xmm0\n\tvmovapd %[bd], %%xmm14\n\tvcmpngesd %%xmm0, %%xmm14, %%xmm1")
    C(11, "cmpnless %%xmm14, %%xmm0\n\tvmovaps %%xmm0, %%xmm1") C(12, "vcmpltss %[m], %%xmm14, %%xmm1") C(13, "vcmpordss %%xmm0, %%xmm0, %%xmm1")
    C(14, "vblendvps %%xmm1, %%xmm0, %%xmm11, %%xmm0") C(15, "vmovshdup %%xmm0, %%xmm2\n\tvmovaps %%xmm2, %%xmm1") C(16, "vandnps %%xmm0, %%xmm1, %%xmm0")
    C(17, "vcmpeqss %%xmm1, %%xmm0, %%xmm2\n\tvmovaps %%xmm2, %%xmm1") C(18, "vsubss %%xmm0, %%xmm1, %%xmm1\n\tvaddss %%xmm1, %%xmm0, %%xmm0")
    C(19, "vcmpnless %%xmm0, %%xmm14, %%xmm1\n\tvpsrldq $4, %%xmm1, %%xmm1")
  }
  memcpy(x, o0, 16); memcpy(x + 2, o1, 16);
  printf("%-14s xmm0 %016llx%016llx xmm1 %016llx%016llx\n", name, (unsigned long long)x[1], (unsigned long long)x[0], (unsigned long long)x[3], (unsigned long long)x[2]);
}
int main(void) {
  static const char* names[] = {"nltss", "nless", "ngtss", "ngess", "nltss_m", "nless_m", "nless_nan", "ngtss_nan", "nltsd", "nlesd_m", "ngesd",
                                "sse_cmpnless", "ltss_m", "ordss", "blendvps", "movshdup", "andnps", "eqss", "subadd", "nless_shift"};
  for (int k = 0; k < 20; k++) run(names[k], k);
  return 0;
}
