// Extended AF census. Each case: an ADD sets AF = 1 with a result whose bit 4 is P (preset 0x0f + 0x01 = 0x10,
// P = 1; or 0x0f + 0x11 = 0x20, P = 0), then one instruction runs on runtime operands chosen so its own result's bit 4 is 0 or 1. The line prints
// AF and PF after it (bits 4 and 2 of RFLAGS), so an AF taken from the wrong result word (stale PF) shows.
#include <stdint.h>
#include <stdio.h>

#define CASE(name, body)                                                                                   \
  static void name(uint64_t pa, uint64_t pb, uint64_t c, uint64_t d) {                                     \
    uint64_t f, a = pa, b = pb, cc = c, dd = d;                                                             \
    __asm__ volatile("add %[b], %[a]\n\t" body "\n\tpushfq\n\tpop %[f]"                                   \
                     : [f] "=r"(f), [a] "+r"(a), [b] "+r"(b), [c] "+r"(cc), [d] "+c"(dd) : : "rax", "rdx", "cc", "memory"); \
    printf("%-10s pre=%02llx c=%04llx AF=%d PF=%d\n", #name, (unsigned long long)(pa + pb),            \
           (unsigned long long)c, (int)(f >> 4 & 1), (int)(f >> 2 & 1));                                   \
  }
uint64_t mem[2] __attribute__((used));
CASE(and_rr, "and %[c], %[b]") CASE(or_rr, "or %[c], %[b]") CASE(xor_rr, "xor %[c], %[b]") CASE(test_rr, "test %[c], %[b]")
CASE(and_8, "andb %b[c], %b[b]") CASE(or_16, "orw %w[c], %w[b]") CASE(xor_m, "mov %[c], mem(%%rip)\n\txor %[b], mem(%%rip)")
CASE(test_m, "mov %[c], mem(%%rip)\n\ttestq %[b], mem(%%rip)")
CASE(shl_i, "shl $1, %[c]") CASE(shr_cl, "shr %%cl, %[c]") CASE(shrd_i, "shrd $3, %[b], %[c]") CASE(shld_i, "shld $3, %[b], %[c]")
CASE(mul_1, "mov %[c], %%rax\n\tmul %[b]") CASE(imul_1, "mov %[c], %%rax\n\timul %[b]") CASE(imul_2, "imul %[b], %[c]")
CASE(mul_8, "mov %[c], %%rax\n\tmulb %b[b]")
CASE(bsf_r, "bsf %[c], %[b]") CASE(bsr_r, "bsr %[c], %[b]") CASE(lzcnt_r, "lzcnt %[c], %[b]") CASE(tzcnt_r, "tzcnt %[c], %[b]")
CASE(bt_r, "bt $2, %[c]") CASE(bts_r, "bts $2, %[c]") CASE(btr_r, "btr $2, %[c]") CASE(btc_r, "btc $2, %[c]")
CASE(bt_m, "mov %[c], mem(%%rip)\n\tbtq $2, mem(%%rip)") CASE(bts_m, "mov %[c], mem(%%rip)\n\tbtsq $2, mem(%%rip)")
CASE(andn_r, "andn %[c], %[b], %[b]") CASE(bextr_r, "bextr %[d], %[c], %[b]") CASE(bzhi_r, "bzhi %[d], %[c], %[b]")
CASE(blsi_r, "blsi %[c], %[b]") CASE(blsmsk_r, "blsmsk %[c], %[b]") CASE(blsr_r, "blsr %[c], %[b]")
// A count of 0 in CL leaves every flag unchanged (AF stays 1); mov sets CL without touching the flags
CASE(shl_cl0, "mov $0, %%ecx\n\tshl %%cl, %[c]") CASE(sar_cl0, "mov $0, %%ecx\n\tsar %%cl, %[c]") CASE(shld_cl0, "mov $0, %%ecx\n\tshld %%cl, %[b], %[c]")

typedef void (*fn)(uint64_t, uint64_t, uint64_t, uint64_t);
int main(void) {
  static const struct { fn f; } cases[] = {
    {and_rr}, {or_rr}, {xor_rr}, {test_rr}, {and_8}, {or_16}, {xor_m}, {test_m}, {shl_i}, {shr_cl}, {shrd_i}, {shld_i},
    {mul_1}, {imul_1}, {imul_2}, {mul_8}, {bsf_r}, {bsr_r}, {lzcnt_r}, {tzcnt_r}, {bt_r}, {bts_r}, {btr_r}, {btc_r}, {bt_m}, {bts_m},
    {andn_r}, {bextr_r}, {bzhi_r}, {blsi_r}, {blsmsk_r}, {blsr_r}, {shl_cl0}, {sar_cl0}, {shld_cl0}};
  static const uint64_t pre[2][2] = {{0x0f, 0x01}, {0x0f, 0x11}};       // preset result 0x10 (bit 4 = 1) and 0x20 (bit 4 = 0), AF = 1 both
  static const uint64_t vals[3] = {0x0010, 0x0023, 0x0f3c};              // operands giving results with bit 4 = 1 and = 0 across the cases
  for (unsigned i = 0; i < sizeof cases / sizeof cases[0]; i++)
    for (int p = 0; p < 2; p++)
      for (int v = 0; v < 3; v++) cases[i].f(pre[p][0], pre[p][1], vals[v], 0x0404);
  return 0;
}
