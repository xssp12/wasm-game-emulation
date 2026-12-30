// VEX / legacy cvtsi2ss / cvtsi2sd with register and memory sources, 32- and 64-bit integers. Prints the result lane bits and the upper lane.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
static void show(const char* n, const uint8_t* x) { uint64_t a, b; memcpy(&a, x, 8); memcpy(&b, x + 8, 8); printf("%-22s %016llx %016llx\n", n, (unsigned long long)b, (unsigned long long)a); }
int main(void) {
  static const int32_t i32[4] = {-7, 123456789, -2147483647 - 1, 16777217};
  static const int64_t i64[4] = {-7, 9007199254740993ll, -9223372036854775807ll - 1, 123456789012ll};
  uint8_t out[16] __attribute__((aligned(16)));
  static const uint8_t fill[16] __attribute__((aligned(16))) = {1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16};
  for (int k = 0; k < 4; k++) {
    char n[32];
#define CASE(name, insn, src) \
    __asm__ volatile("movdqa %[f], %%xmm14\n\tpxor %%xmm3, %%xmm3\n\t" insn "\n\tmovdqa %%xmm3, %[o]" : [o] "=m"(out) : [f] "m"(fill), [s] "m"(src) : "xmm3", "xmm14", "rax"); \
    snprintf(n, sizeof n, "%s/%d", name, k); show(n, out);
    CASE("vcvtsi2ss_m32", "vcvtsi2ssl %[s], %%xmm14, %%xmm3", i32[k])
    CASE("vcvtsi2ss_m64", "vcvtsi2ssq %[s], %%xmm14, %%xmm3", i64[k])
    CASE("vcvtsi2sd_m32", "vcvtsi2sdl %[s], %%xmm14, %%xmm3", i32[k])
    CASE("vcvtsi2sd_m64", "vcvtsi2sdq %[s], %%xmm14, %%xmm3", i64[k])
    CASE("vcvtsi2ss_r32", "movl %[s], %%eax\n\tvcvtsi2ssl %%eax, %%xmm14, %%xmm3", i32[k])
    CASE("vcvtsi2sd_r64", "movq %[s], %%rax\n\tvcvtsi2sdq %%rax, %%xmm14, %%xmm3", i64[k])
    CASE("cvtsi2ss_m32", "movdqa %%xmm14, %%xmm3\n\tcvtsi2ssl %[s], %%xmm3", i32[k])
    CASE("cvtsi2sd_m64", "movdqa %%xmm14, %%xmm3\n\tcvtsi2sdq %[s], %%xmm3", i64[k])
  }
  return 0;
}
