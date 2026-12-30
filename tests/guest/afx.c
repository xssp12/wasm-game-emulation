// AF after the instructions that leave it architecturally undefined. Each case first sets AF = 1 with an ADD whose
// low nibbles carry (0x0f + 0x01), then runs one instruction and prints the resulting AF (bit 4 of RFLAGS), and the defined flags for context.
// The native output is what this CPU does; the emulator matches it where it can, and a family it does not match is listed in docs/LIMITS.md.
#include <stdint.h>
#include <stdio.h>

#define CASE(name, body)                                                              \
  static void name(void) {                                                            \
    uint64_t f, a = 0x0f, b = 0x01, c = 0x1234, d = 3;                                \
    __asm__ volatile("add %[b], %[a]\n\t" body "\n\tpushfq\n\tpop %[f]"              \
                     : [f] "=r"(f), [a] "+r"(a), [b] "+r"(b), [c] "+r"(c), [d] "+c"(d) \
                     : : "rax", "rdx", "cc");                                         \
    printf("%-14s AF=%d (CF=%d ZF=%d SF=%d OF=%d)\n", #name, (int)(f >> 4 & 1),     \
           (int)(f & 1), (int)(f >> 6 & 1), (int)(f >> 7 & 1), (int)(f >> 11 & 1));  \
  }

CASE(and_rr, "and %[c], %[b]")
CASE(or_rr, "or %[c], %[b]")
CASE(xor_rr, "xor %[c], %[b]")
CASE(test_rr, "test %[c], %[b]")
CASE(test_ri, "test $1, %[c]")
CASE(and_8, "andb $0x0f, %b[c]")
CASE(shl_1, "shl $1, %[c]")
CASE(shl_cl, "shl %%cl, %[c]")
CASE(shr_imm, "shr $3, %[c]")
CASE(sar_imm, "sar $3, %[c]")
CASE(shl_cl0, "xor %%ecx, %%ecx\n\tshl %%cl, %[c]")
CASE(shld_imm, "shld $3, %[b], %[c]")
CASE(rol_imm, "rol $3, %[c]")
CASE(mul_r, "mov %[c], %%rax\n\tmul %[b]")
CASE(imul_rr, "imul %[b], %[c]")
CASE(imul_ri, "imul $7, %[c], %[c]")
CASE(div_r, "mov %[c], %%rax\n\txor %%edx, %%edx\n\tdiv %[d]")
CASE(bsf_r, "bsf %[c], %[b]")
CASE(bsr_r, "bsr %[c], %[b]")
CASE(bt_r, "bt $2, %[c]")
CASE(popcnt_r, "popcnt %[c], %[b]")
CASE(lzcnt_r, "lzcnt %[c], %[b]")
CASE(tzcnt_r, "tzcnt %[c], %[b]")
CASE(andn_r, "andn %[c], %[b], %[b]")
CASE(bzhi_r, "bzhi %[d], %[c], %[b]")

int main(void) {
  and_rr(); or_rr(); xor_rr(); test_rr(); test_ri(); and_8();
  shl_1(); shl_cl(); shr_imm(); sar_imm(); shl_cl0(); shld_imm(); rol_imm();
  mul_r(); imul_rr(); imul_ri(); div_r();
  bsf_r(); bsr_r(); bt_r(); popcnt_r(); lzcnt_r(); tzcnt_r(); andn_r(); bzhi_r();
  return 0;
}
