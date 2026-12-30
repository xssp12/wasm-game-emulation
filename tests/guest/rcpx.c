// RCPPS / RCPSS / RSQRTPS / RSQRTSS. The estimates' low bits are implementation-specific, so normal inputs are
// judged against the architectural bound (|relative error| <= 1.5 * 2^-12) and only counted; the special inputs, whose results x86 defines
// exactly (+-inf, +-0, quiet NaNs, the default NaN, flushed tiny results), are printed as bits, as are the untouched upper lanes of the scalar forms.
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <xmmintrin.h>

static uint32_t bits(float f) { uint32_t u; memcpy(&u, &f, 4); return u; }
static float fl(uint32_t u) { float f; memcpy(&f, &u, 4); return f; }

static const uint32_t special[] = {
  0x00000000, 0x80000000, 0x00000001, 0x80000001, 0x007fffff, 0x807fffff,   // +-0, denormals
  0x00800000, 0x80800000, 0x3f800000, 0xbf800000,                         // min normal, +-1
  0x7e800000, 0xfe800000, 0x7f000000, 0xff000000, 0x7f7fffff, 0xff7fffff, // 2^126, 2^127, max: tiny reciprocals
  0x7f800000, 0xff800000,                                                 // +-inf
  0x7fc00001, 0xffc12345, 0x7f800001, 0xff812345,                         // quiet and signalling NaNs with payloads
  0x40800000, 0xc0800000, 0x3e800000,                                     // 4, -4, 0.25
};
enum { N = sizeof special / sizeof special[0] };

static void exact(const char *what, __m128 (*op)(__m128)) {
  for (int i = 0; i < N; i += 4) {
    float in[4], out[4];
    for (int k = 0; k < 4; k++) in[k] = fl(special[(i + k) % N]);
    _mm_storeu_ps(out, op(_mm_loadu_ps(in)));
    for (int k = 0; k < 4 && i + k < N; k++) {
      uint32_t x = special[i + k], r = bits(out[k]);
      // finite non-tiny results are estimates: print only their class
      int finite_normal = (r & 0x7f800000) != 0x7f800000 && (r & 0x7f800000) != 0;
      if (finite_normal) printf("%s %08x -> finite\n", what, x); else printf("%s %08x -> %08x\n", what, x, r);
    }
  }
}
static __m128 rcp(__m128 v) { return _mm_rcp_ps(v); }
static __m128 rsqrt4(__m128 v) { return _mm_rsqrt_ps(v); }

static uint32_t seed = 12345;
static uint32_t next(void) { seed = seed * 1103515245u + 12345u; return seed; }

static void bound(const char *what, int root) {
  int in = 0, out = 0;
  for (int i = 0; i < 4096; i += 4) {
    float x[4], r[4];
    for (int k = 0; k < 4; k++) {
      uint32_t exponent = 2 + next() % 248, sign = root ? 0 : (next() & 1) << 31;   // normal, away from the 2^126 flush edge
      x[k] = fl(sign | exponent << 23 | (next() & 0x7fffff));
    }
    __m128 v = _mm_loadu_ps(x);
    _mm_storeu_ps(r, root ? _mm_rsqrt_ps(v) : _mm_rcp_ps(v));
    for (int k = 0; k < 4; k++) {
      double want = root ? 1.0 / sqrt((double)x[k]) : 1.0 / (double)x[k];
      if (fabs(((double)r[k] - want) / want) <= 1.5 / 4096.0) in++; else out++;
    }
  }
  printf("%s bound: %d within, %d outside\n", what, in, out);
}

static void scalar(void) {
  // RCPSS / RSQRTSS: register and memory operands; the upper three lanes come from the destination
  __m128 d = _mm_setr_ps(fl(0x11111111), fl(0x22222222), fl(0x33333333), fl(0x44444444));
  float m[4] = {0.0f, 5.0f, 6.0f, 7.0f}, out[4];
  __m128 r;
  __asm__("rcpss %1, %0" : "=x"(r) : "m"(m[0]), "0"(d));
  _mm_storeu_ps(out, r);
  printf("rcpss mem 0 -> %08x %08x %08x %08x\n", bits(out[0]), bits(out[1]), bits(out[2]), bits(out[3]));
  __m128 s = _mm_setr_ps(-0.0f, 9.0f, 9.0f, 9.0f);
  __asm__("rsqrtss %1, %0" : "=x"(r) : "x"(s), "0"(d));
  _mm_storeu_ps(out, r);
  printf("rsqrtss reg -0 -> %08x %08x %08x %08x\n", bits(out[0]), bits(out[1]), bits(out[2]), bits(out[3]));
  __m128 n = _mm_setr_ps(-4.0f, 9.0f, 9.0f, 9.0f);
  __asm__("rsqrtss %1, %0" : "=x"(r) : "x"(n), "0"(d));
  _mm_storeu_ps(out, r);
  printf("rsqrtss reg -4 -> %08x %08x %08x %08x\n", bits(out[0]), bits(out[1]), bits(out[2]), bits(out[3]));
  float q[4] = {4.0f, 0, 0, 0};
  __asm__("rsqrtss %1, %0" : "=x"(r) : "m"(q[0]), "0"(d));
  _mm_storeu_ps(out, r);
  double e = fabs(((double)out[0] - 0.5) / 0.5);
  printf("rsqrtss mem 4 -> %s, upper %08x %08x %08x\n", e <= 1.5 / 4096.0 ? "within" : "outside", bits(out[1]), bits(out[2]), bits(out[3]));
}

int main(void) {
  exact("rcpps", rcp);
  exact("rsqrtps", rsqrt4);
  bound("rcpps", 0);
  bound("rsqrtps", 1);
  scalar();
  return 0;
}
