// Fused multiply-add with results around and below the smallest normal numbers, where the last place is not the 53rd bit: x * y + z in double and
// single precision, checked against the processor by a checksum over 1,000 cases a line. Random mantissas; the exponents are chosen so that the
// result lies from 2^-1090 to 2^-1010 (2^-160 to 2^-118), z often almost cancels the product.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
static uint64_t s = 88172645463325252ull;
static uint64_t rnd(void) { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s; }
static double d(int e, int bits) { uint64_t m = rnd() & 0xFFFFFFFFFFFFFull; if (bits < 52) m &= ~0ull << (52 - bits); uint64_t v = (rnd() & 1) << 63; double r; if (e > -1023) v |= (uint64_t)(e + 1023) << 52 | m; else if (e >= -1074) v |= (1ull << 52 | m) >> (-1022 - e); memcpy(&r, &v, 8); return r; }
static float f(int e, int bits) { uint32_t m = rnd() & 0x7FFFFF; if (bits < 23) m &= ~0u << (23 - bits); uint32_t v = (uint32_t)(rnd() & 1) << 31; float r; if (e > -127) v |= (uint32_t)(e + 127) << 23 | m; else if (e >= -149) v |= (1u << 23 | m) >> (-126 - e); memcpy(&r, &v, 4); return r; }
static double fd(double x, double y, double z) { __asm__("vfmadd213sd %2, %1, %0" : "+x"(x) : "x"(y), "x"(z)); return x; }
static float fs(float x, float y, float z) { __asm__("vfmadd213ss %2, %1, %0" : "+x"(x) : "x"(y), "x"(z)); return x; }
int main(void)
{
	static const int width[] = { 52, 52, 30, 8, 1 };
	for (int line = 0; line < 200; line++) {
		uint64_t sum = 0, sums = 0; int w = width[line % 5];
		for (int n = 0; n < 1000; n++) {
			int to = -1090 + (int)(rnd() % 81), a = -(int)(rnd() % 1000), k = (int)(rnd() % 8), ez = k == 0 ? to + 1 : k == 1 ? to - 60 : k == 2 ? to - 1 : to + (int)(rnd() % 7) - 3;
			double x = d(a, w), y = d(to - a, w), z = k == 3 ? 0 : d(ez, width[rnd() % 5]); uint64_t b; double r = fd(x, y, z); memcpy(&b, &r, 8); sum = (sum << 7 | sum >> 57) ^ b * 0x9E3779B97F4A7C15ull;
			int ts = -160 + (int)(rnd() % 43), as = -(int)(rnd() % 100); float p = f(as, w), q = f(ts - as, w), o = k == 3 ? 0 : f(ts + (int)(rnd() % 7) - 3, 23); uint32_t c; float t = fs(p, q, o); memcpy(&c, &t, 4); sums = (sums << 7 | sums >> 57) ^ c * 0x9E3779B97F4A7C15ull;
		}
		printf("%3d width %2d double %016llx single %016llx\n", line, w, (unsigned long long)sum, (unsigned long long)sums);
	}
	return 0;
}
