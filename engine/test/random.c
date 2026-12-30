// Random blocks of instructions, compared with a real processor. The program makes blocks from a seed, runs each one from a random state and
// prints a checksum of all registers, the defined flags and the memory. Its output on the emulator has to equal the native output.
//   random SEED COUNT [CLASS]    CLASS: 0 all, 1 integer, 2 SSE, 3 AVX2 and BMI, 4 one VEX instruction per block; 10 more: their memory is the last page before a gap     random SEED -N CLASS: only block N, with its bytes and the whole state
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64;
#ifdef __x86_64__
enum { M64 = 1, NREG = 16, NX = 16 }; typedef u64 word;
#else
enum { M64 = 0, NREG = 8, NX = 8 }; typedef u32 word;
#endif
enum { CF = 1, PF = 4, AF = 16, ZF = 64, SF = 128, OF = 2048, ALL = 2261, SZP = 196 };

struct state { word r[16]; word flags; word sp; u8 x[16][16] __attribute__((aligned(16))); } S __attribute__((aligned(16)));
u8 H[16][16] __attribute__((aligned(16))); int avx;   // the upper halves of YMM
enum { AREA = 8192 }; u8 area[AREA + 4096] __attribute__((aligned(4096))); u32 shift;       // `shift`: nobody may touch the third page, and the blocks work close in front of it
extern void enter_block(void *code);
extern u8 leave_block[];
#ifdef __x86_64__
__asm__(".text\n.globl enter_block\nenter_block: push %rbx; push %rbp; push %r12; push %r13; push %r14; push %r15; mov %rsp, S+136; pushq S+128; pop -72(%rsp); mov %rdi, S+128\n"
  " movaps S+144,%xmm0; movaps S+160,%xmm1; movaps S+176,%xmm2; movaps S+192,%xmm3; movaps S+208,%xmm4; movaps S+224,%xmm5; movaps S+240,%xmm6; movaps S+256,%xmm7\n"
  " movaps S+272,%xmm8; movaps S+288,%xmm9; movaps S+304,%xmm10; movaps S+320,%xmm11; movaps S+336,%xmm12; movaps S+352,%xmm13; movaps S+368,%xmm14; movaps S+384,%xmm15\n"
  " cmpl $0,avx; je 1f; vinsertf128 $1,H+0,%ymm0,%ymm0; vinsertf128 $1,H+16,%ymm1,%ymm1; vinsertf128 $1,H+32,%ymm2,%ymm2; vinsertf128 $1,H+48,%ymm3,%ymm3; vinsertf128 $1,H+64,%ymm4,%ymm4; vinsertf128 $1,H+80,%ymm5,%ymm5; vinsertf128 $1,H+96,%ymm6,%ymm6; vinsertf128 $1,H+112,%ymm7,%ymm7; vinsertf128 $1,H+128,%ymm8,%ymm8; vinsertf128 $1,H+144,%ymm9,%ymm9; vinsertf128 $1,H+160,%ymm10,%ymm10; vinsertf128 $1,H+176,%ymm11,%ymm11; vinsertf128 $1,H+192,%ymm12,%ymm12; vinsertf128 $1,H+208,%ymm13,%ymm13; vinsertf128 $1,H+224,%ymm14,%ymm14; vinsertf128 $1,H+240,%ymm15,%ymm15; 1: pushq S+136; pop %rax; pushq -8-64(%rax); popfq\n"
  " mov S,%rax; mov S+8,%rcx; mov S+16,%rdx; mov S+24,%rbx; mov S+40,%rbp; mov S+48,%rsi; mov S+56,%rdi; mov S+64,%r8; mov S+72,%r9; mov S+80,%r10; mov S+88,%r11; mov S+96,%r12; mov S+104,%r13; mov S+112,%r14; mov S+120,%r15; jmp *S+128\n"
  ".globl leave_block\nleave_block: mov %rax,S; mov %rcx,S+8; mov %rdx,S+16; mov %rbx,S+24; mov %rbp,S+40; mov %rsi,S+48; mov %rdi,S+56; mov %r8,S+64; mov %r9,S+72; mov %r10,S+80; mov %r11,S+88; mov %r12,S+96; mov %r13,S+104; mov %r14,S+112; mov %r15,S+120; pushfq; popq S+128; cmpl $0,avx; je 1f; vextractf128 $1,%ymm0,H+0; vextractf128 $1,%ymm1,H+16; vextractf128 $1,%ymm2,H+32; vextractf128 $1,%ymm3,H+48; vextractf128 $1,%ymm4,H+64; vextractf128 $1,%ymm5,H+80; vextractf128 $1,%ymm6,H+96; vextractf128 $1,%ymm7,H+112; vextractf128 $1,%ymm8,H+128; vextractf128 $1,%ymm9,H+144; vextractf128 $1,%ymm10,H+160; vextractf128 $1,%ymm11,H+176; vextractf128 $1,%ymm12,H+192; vextractf128 $1,%ymm13,H+208; vextractf128 $1,%ymm14,H+224; vextractf128 $1,%ymm15,H+240; 1:\n"
  " movaps %xmm0,S+144; movaps %xmm1,S+160; movaps %xmm2,S+176; movaps %xmm3,S+192; movaps %xmm4,S+208; movaps %xmm5,S+224; movaps %xmm6,S+240; movaps %xmm7,S+256\n"
  " movaps %xmm8,S+272; movaps %xmm9,S+288; movaps %xmm10,S+304; movaps %xmm11,S+320; movaps %xmm12,S+336; movaps %xmm13,S+352; movaps %xmm14,S+368; movaps %xmm15,S+384\n"
  " mov S+136,%rsp; cld; pop %r15; pop %r14; pop %r13; pop %r12; pop %rbp; pop %rbx; ret\n");
#else
__asm__(".text\n.globl enter_block\nenter_block: mov 4(%esp),%eax; push %ebx; push %ebp; push %esi; push %edi; mov %esp, S+68; pushl S+64; popl -64(%esp); mov %eax, S+64\n"
  " movaps S+80,%xmm0; movaps S+96,%xmm1; movaps S+112,%xmm2; movaps S+128,%xmm3; movaps S+144,%xmm4; movaps S+160,%xmm5; movaps S+176,%xmm6; movaps S+192,%xmm7\n"
  " cmpl $0,avx; je 1f; vinsertf128 $1,H+0,%ymm0,%ymm0; vinsertf128 $1,H+16,%ymm1,%ymm1; vinsertf128 $1,H+32,%ymm2,%ymm2; vinsertf128 $1,H+48,%ymm3,%ymm3; vinsertf128 $1,H+64,%ymm4,%ymm4; vinsertf128 $1,H+80,%ymm5,%ymm5; vinsertf128 $1,H+96,%ymm6,%ymm6; vinsertf128 $1,H+112,%ymm7,%ymm7; 1: mov S+68,%eax; pushl -4-60(%eax); popf\n"
  " mov S,%eax; mov S+4,%ecx; mov S+8,%edx; mov S+12,%ebx; mov S+20,%ebp; mov S+24,%esi; mov S+28,%edi; jmp *S+64\n"
  ".globl leave_block\nleave_block: mov %eax,S; mov %ecx,S+4; mov %edx,S+8; mov %ebx,S+12; mov %ebp,S+20; mov %esi,S+24; mov %edi,S+28; pushf; popl S+64; cmpl $0,avx; je 1f; vextractf128 $1,%ymm0,H+0; vextractf128 $1,%ymm1,H+16; vextractf128 $1,%ymm2,H+32; vextractf128 $1,%ymm3,H+48; vextractf128 $1,%ymm4,H+64; vextractf128 $1,%ymm5,H+80; vextractf128 $1,%ymm6,H+96; vextractf128 $1,%ymm7,H+112; 1:\n"
  " movaps %xmm0,S+80; movaps %xmm1,S+96; movaps %xmm2,S+112; movaps %xmm3,S+128; movaps %xmm4,S+144; movaps %xmm5,S+160; movaps %xmm6,S+176; movaps %xmm7,S+192\n"
  " mov S+68,%esp; cld; pop %edi; pop %esi; pop %ebp; pop %ebx; ret\n");
#endif

static u64 seed; static u32 rnd(u32 n) { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; return (u32)(seed >> 11) % n; }
static u64 rnd64(void) { rnd(2); return seed * 0x2545F4914F6CDD1Dull; }
static u8 *out; static u32 undef;                     // where code goes; flags with no defined value now
static void b(u32 v) { *out++ = v; }
static void imm(u32 n) { u64 v = rnd(3) ? rnd64() : rnd(4) ? rnd(256) : (u64)-1; while (n--) { b(v); v >>= 8; } }

// Registers: rBX, rBP, R12 and R13 point into the area, rSI is a small multiple of 16, rSP is the stack; the block never writes them.
static u32 any(void) { u32 r; do r = rnd(NREG); while (r == 4); return r; }
static u32 dst(void) { u32 r; do r = rnd(NREG); while (r == 3 || r == 4 || r == 5 || r == 6 || r == 12 || r == 13 || r == 15 || (!M64 && r == 7)); return r; }

struct form { u8 pre, map, op, ext, kind, imm, size; u16 r, w, u; };
// kind: 0 rm written, reg read; 1 reg written, rm read; 2 rm written, no reg (ext); 3 rm read only (ext); 4 both written; 5 rm read, reg read; 6 xmm reg, xmm/m128; 7 xmm, m32/m64 (size); 8 xmm rm written, reg read;
//       9 gpr reg written, xmm rm read (register only); 10 xmm reg, gpr rm; 11 gpr rm written, xmm reg; 12 xmm rm, no reg (ext), register only; 13 as 7, but the register form is excluded; 14: gpr reg, xmm/m (size)
// size: 0 by operand size, else bytes of the memory operand
enum { N = 255 };
static const struct form F[] = {
#define ALU(n, rr) {0,0,n,N,0,0,1,rr,ALL,0}, {0,0,n+1,N,0,0,0,rr,ALL,0}, {0,0,n+2,N,1,0,1,rr,ALL,0}, {0,0,n+3,N,1,0,0,rr,ALL,0}
#define LOG(n) {0,0,n,N,0,0,1,0,ALL,AF}, {0,0,n+1,N,0,0,0,0,ALL,AF}, {0,0,n+2,N,1,0,1,0,ALL,AF}, {0,0,n+3,N,1,0,0,0,ALL,AF}
  ALU(0x00, 0), LOG(0x08), ALU(0x10, CF), ALU(0x18, CF), LOG(0x20), ALU(0x28, 0), LOG(0x30), {0,0,0x38,N,5,0,1,0,ALL,0}, {0,0,0x39,N,5,0,0,0,ALL,0}, {0,0,0x3A,N,5,0,1,0,ALL,0}, {0,0,0x3B,N,5,0,0,0,ALL,0},
#define IMM(e, rr, uu, k) {0,0,0x80,e,k,1,1,rr,ALL,uu}, {0,0,0x81,e,k,4,0,rr,ALL,uu}, {0,0,0x83,e,k,1,0,rr,ALL,uu}
  IMM(0, 0, 0, 2), IMM(1, 0, AF, 2), IMM(2, CF, 0, 2), IMM(3, CF, 0, 2), IMM(4, 0, AF, 2), IMM(5, 0, 0, 2), IMM(6, 0, AF, 2), IMM(7, 0, 0, 3),
  {0,0,0x84,N,5,0,1,0,ALL,AF}, {0,0,0x85,N,5,0,0,0,ALL,AF}, {0,0,0xF6,0,3,1,1,0,ALL,AF}, {0,0,0xF7,0,3,4,0,0,ALL,AF}, {0,0,0x86,N,4,0,1,0,0,0}, {0,0,0x87,N,4,0,0,0,0,0},
  {0,0,0x88,N,0,0,1,0,0,0}, {0,0,0x89,N,0,0,0,0,0,0}, {0,0,0x8A,N,1,0,1,0,0,0}, {0,0,0x8B,N,1,0,0,0,0,0}, {0,0,0xC6,0,2,1,1,0,0,0}, {0,0,0xC7,0,2,4,0,0,0,0},
  {0,0,0xFE,0,2,0,1,0,ALL-CF,0}, {0,0,0xFF,0,2,0,0,0,ALL-CF,0}, {0,0,0xFE,1,2,0,1,0,ALL-CF,0}, {0,0,0xFF,1,2,0,0,0,ALL-CF,0},
  {0,0,0xF6,2,2,0,1,0,0,0}, {0,0,0xF7,2,2,0,0,0,0,0}, {0,0,0xF6,3,2,0,1,0,ALL,0}, {0,0,0xF7,3,2,0,0,0,ALL,0},
  {0,0,0xF6,4,3,0,1,0,CF|OF,ALL-CF-OF}, {0,0,0xF7,4,3,0,0,0,CF|OF,ALL-CF-OF}, {0,0,0xF6,5,3,0,1,0,CF|OF,ALL-CF-OF}, {0,0,0xF7,5,3,0,0,0,CF|OF,ALL-CF-OF}, {0,0,0xF7,4,3,0,0,0,CF|OF,ALL-CF-OF}, {0,0,0xF7,5,3,0,0,0,CF|OF,ALL-CF-OF},
#define SH(e, rr, ww, uu) {0,0,0xC0,e,2,1,1,rr,ww,uu}, {0,0,0xC1,e,2,1,0,rr,ww,uu}, {0,0,0xD0,e,2,0,1,rr,ww,uu&~OF}, {0,0,0xD1,e,2,0,0,rr,ww,uu&~OF}, {0,0,0xD2,e,2,0,1,rr,0,uu}, {0,0,0xD3,e,2,0,0,rr,0,uu}
  SH(0, 0, 0, OF), SH(1, 0, 0, OF), SH(2, CF, 0, OF), SH(3, CF, 0, OF), SH(4, 0, 0, OF|AF), SH(5, 0, 0, OF|AF), SH(7, 0, 0, OF|AF),
  {0,1,0xA4,N,0,1,4,0,0,OF|AF}, {0,1,0xA5,N,0,0,4,0,0,OF|AF}, {0,1,0xAC,N,0,1,4,0,0,OF|AF}, {0,1,0xAD,N,0,0,4,0,0,OF|AF},
  {0,1,0xAF,N,1,0,0,0,CF|OF,ALL-CF-OF}, {0,0,0x69,N,1,4,0,0,CF|OF,ALL-CF-OF}, {0,0,0x6B,N,1,1,0,0,CF|OF,ALL-CF-OF},
  {0,1,0xB6,N,1,0,101,0,0,0}, {0,1,0xB7,N,1,0,102,0,0,0}, {0,1,0xBE,N,1,0,101,0,0,0}, {0,1,0xBF,N,1,0,102,0,0,0},
  {0,1,0xBA,4,3,1,0,0,CF,OF|SF|AF|PF}, {0,1,0xBA,5,2,1,0,0,CF,OF|SF|AF|PF}, {0,1,0xBA,6,2,1,0,0,CF,OF|SF|AF|PF}, {0,1,0xBA,7,2,1,0,0,CF,OF|SF|AF|PF},
  {0,1,0xA3,N,5,0,200,0,CF,OF|SF|AF|PF}, {0,1,0xAB,N,0,0,200,0,CF,OF|SF|AF|PF}, {0,1,0xB3,N,0,0,200,0,CF,OF|SF|AF|PF}, {0,1,0xBB,N,0,0,200,0,CF,OF|SF|AF|PF},
  {0,1,0xBC,N,1,0,4,0,ZF,ALL-ZF}, {0,1,0xBD,N,1,0,4,0,ZF,ALL-ZF}, {0xF3,1,0xB8,N,1,0,0,0,ALL,0},
  {0,1,0xC0,N,4,0,1,0,ALL,0}, {0,1,0xC1,N,4,0,0,0,ALL,0}, {0,1,0xB0,N,0,0,1,0,ALL,0}, {0,1,0xB1,N,0,0,0,0,ALL,0},
#define CC4(o, k, s) {0,1,o,N,k,0,s,OF,0,0}, {0,1,o+1,N,k,0,s,OF,0,0}, {0,1,o+2,N,k,0,s,CF,0,0}, {0,1,o+3,N,k,0,s,CF,0,0}, {0,1,o+4,N,k,0,s,ZF,0,0}, {0,1,o+5,N,k,0,s,ZF,0,0}, {0,1,o+6,N,k,0,s,CF|ZF,0,0}, {0,1,o+7,N,k,0,s,CF|ZF,0,0}, \
  {0,1,o+8,N,k,0,s,SF,0,0}, {0,1,o+9,N,k,0,s,SF,0,0}, {0,1,o+10,N,k,0,s,PF,0,0}, {0,1,o+11,N,k,0,s,PF,0,0}, {0,1,o+12,N,k,0,s,SF|OF,0,0}, {0,1,o+13,N,k,0,s,SF|OF,0,0}, {0,1,o+14,N,k,0,s,ZF|SF|OF,0,0}, {0,1,o+15,N,k,0,s,ZF|SF|OF,0,0}
  CC4(0x40, 1, 0), CC4(0x90, 2, 1), {0,2,0xF0,N,1,0,201,0,0,0}, {0,2,0xF1,N,0,0,201,0,0,0},
};
static const struct form X[] = {
#define V(p, o) {p,1,o,N,6,0,16,0,0,0}
#define VI(p, o) {p,1,o,N,6,1,16,0,0,0}
#define FP(o) V(0,o), V(0x66,o), {0xF3,1,o,N,7,0,4,0,0,0}, {0xF2,1,o,N,7,0,8,0,0,0}
  FP(0x58), FP(0x59), FP(0x5C), FP(0x5D), FP(0x5E), FP(0x5F), FP(0x51), V(0,0x54), V(0x66,0x54), V(0,0x55), V(0x66,0x55), V(0,0x56), V(0x66,0x56), V(0,0x57), V(0x66,0x57),
  VI(0,0xC2), VI(0x66,0xC2), {0xF3,1,0xC2,N,7,1,4,0,0,0}, {0xF2,1,0xC2,N,7,1,8,0,0,0}, VI(0,0xC6), VI(0x66,0xC6), V(0,0x14), V(0x66,0x14), V(0,0x15), V(0x66,0x15),
  V(0,0x28), V(0x66,0x28), V(0,0x10), V(0x66,0x10), V(0x66,0x6F), V(0xF3,0x6F), {0xF3,1,0x10,N,7,0,4,0,0,0}, {0xF2,1,0x10,N,7,0,8,0,0,0},
  {0,1,0x11,N,8,0,16,0,0,0}, {0x66,1,0x11,N,8,0,16,0,0,0}, {0xF3,1,0x11,N,8,0,4,0,0,0}, {0xF2,1,0x11,N,8,0,8,0,0,0}, {0x66,1,0x7F,N,8,0,16,0,0,0}, {0xF3,1,0x7F,N,8,0,16,0,0,0}, {0,1,0x29,N,8,0,16,0,0,0}, {0x66,1,0xD6,N,8,0,8,0,0,0},
  {0,1,0x12,N,7,0,8,0,0,0}, {0,1,0x16,N,7,0,8,0,0,0}, {0x66,1,0x12,N,13,0,8,0,0,0}, {0x66,1,0x16,N,13,0,8,0,0,0}, {0xF2,1,0x12,N,7,0,8,0,0,0}, V(0xF3,0x12), V(0xF3,0x16), {0xF3,1,0x7E,N,7,0,8,0,0,0},
  V(0,0x5A), V(0x66,0x5A), {0xF3,1,0x5A,N,7,0,4,0,0,0}, {0xF2,1,0x5A,N,7,0,8,0,0,0}, V(0,0x5B), V(0x66,0x5B), V(0xF3,0x5B), V(0x66,0xE6), V(0xF3,0xE6), V(0xF2,0xE6),
  {0xF3,1,0x2A,N,10,0,0,0,0,0}, {0xF2,1,0x2A,N,10,0,0,0,0,0}, {0xF3,1,0x2C,N,14,0,4,0,0,0}, {0xF2,1,0x2C,N,14,0,8,0,0,0}, {0xF3,1,0x2D,N,14,0,4,0,0,0}, {0xF2,1,0x2D,N,14,0,8,0,0,0},
  {0,1,0x2E,N,15,0,4,0,ALL,0}, {0x66,1,0x2E,N,15,0,8,0,ALL,0}, {0,1,0x2F,N,15,0,4,0,ALL,0}, {0x66,1,0x2F,N,15,0,8,0,ALL,0},
  {0x66,1,0x6E,N,10,0,0,0,0,0}, {0x66,1,0x7E,N,11,0,0,0,0,0}, {0,1,0x50,N,9,0,0,0,0,0}, {0x66,1,0x50,N,9,0,0,0,0,0}, {0x66,1,0xD7,N,9,0,0,0,0,0}, {0x66,1,0xC4,N,10,1,2,0,0,0}, {0x66,1,0xC5,N,9,1,0,0,0,0},
  VI(0x66,0x70), VI(0xF3,0x70), VI(0xF2,0x70), V(0x66,0x7C), V(0xF2,0x7C), V(0x66,0x7D), V(0xF2,0x7D), V(0x66,0xD0), V(0xF2,0xD0),
#define P8(o) V(0x66,o), V(0x66,o+1), V(0x66,o+2), V(0x66,o+3)
  P8(0x60), P8(0x64), P8(0x68), V(0x66,0x6C), V(0x66,0x6D), V(0x66,0x74), V(0x66,0x75), V(0x66,0x76), V(0x66,0xD1), V(0x66,0xD2), V(0x66,0xD3), V(0x66,0xD4), V(0x66,0xD5), P8(0xD8), P8(0xDC), P8(0xE0), V(0x66,0xE4), V(0x66,0xE5), P8(0xE8), P8(0xEC),
  V(0x66,0xF1), V(0x66,0xF2), V(0x66,0xF3), V(0x66,0xF4), V(0x66,0xF5), V(0x66,0xF6), P8(0xF8), V(0x66,0xFC), V(0x66,0xFD), V(0x66,0xFE),
#define SI(o, e) {0x66,1,o,e,12,1,0,0,0,0}
  SI(0x71,2), SI(0x71,4), SI(0x71,6), SI(0x72,2), SI(0x72,4), SI(0x72,6), SI(0x73,2), SI(0x73,3), SI(0x73,6), SI(0x73,7),
#define T(o) {0x66,2,o,N,6,0,16,0,0,0}
  T(0x00), T(0x01), T(0x02), T(0x03), T(0x04), T(0x05), T(0x06), T(0x07), T(0x08), T(0x09), T(0x0A), T(0x0B), T(0x10), T(0x14), T(0x15), T(0x1C), T(0x1D), T(0x1E), T(0x20), T(0x21), T(0x22), T(0x23), T(0x24), T(0x25), T(0x28), T(0x29), T(0x2B),
  T(0x30), T(0x31), T(0x32), T(0x33), T(0x34), T(0x35), T(0x38), T(0x39), T(0x3A), T(0x3B), T(0x3C), T(0x3D), T(0x3E), T(0x3F), T(0x40), T(0x41), {0x66,2,0x17,N,15,0,16,0,ALL,0},
#define Q(o) {0x66,3,o,N,6,1,16,0,0,0}
  Q(0x08), Q(0x09), {0x66,3,0x0A,N,7,1,4,0,0,0}, {0x66,3,0x0B,N,7,1,8,0,0,0}, Q(0x0C), Q(0x0D), Q(0x0E), Q(0x0F), {0x66,3,0x14,N,11,1,1,0,0,0}, {0x66,3,0x15,N,11,1,2,0,0,0}, {0x66,3,0x16,N,11,1,4,0,0,0}, {0x66,3,0x20,N,10,1,1,0,0,0}, {0x66,3,0x21,N,7,1,4,0,0,0}, {0x66,3,0x22,N,10,1,4,0,0,0}, Q(0x41), Q(0x42),   // not DPPS: with more than one NaN the result differs between two kinds of core of one processor
};

// VEX forms. kind: 0 dst, v, rm; 1 dst, rm; 2 rm = reg (store); 3 GPR: reg, v, rm; 4 GPR: reg, rm, v; 5 GPR: v, rm (ext in w); 6 gpr reg, ymm rm; 7: v = shift of rm by imm (ext in w); 8 GPR reg, rm, imm
struct vform { u8 pp, map, op, w, l, kind, imm, size; u16 r, wr, un; };   // l: 0, 1, 2 any; size of the memory operand, 0: by l
static const struct vform Y[] = {
#define A3(pp, o) {pp,1,o,0,2,0,0,0}
  A3(0,0x58), A3(1,0x58), A3(0,0x5C), A3(1,0x59), A3(0,0x5E), A3(1,0x5F), A3(0,0x5D), A3(0,0x54), A3(1,0x55), A3(0,0x57), {2,1,0x58,0,0,0,0,4}, {3,1,0x59,0,0,0,0,8}, {2,1,0x51,0,0,0,0,4}, {3,1,0x5D,0,0,0,0,8}, {2,1,0x5A,0,0,0,0,4}, {3,1,0x5A,0,0,0,0,8},
  {0,1,0xC6,0,2,0,1,0}, {1,1,0xC6,0,2,0,1,0}, A3(0,0x14), A3(1,0x15), {0,1,0xC2,0,2,0,2,0}, {1,1,0xC2,0,2,0,2,0}, A3(1,0x7C), A3(3,0x7D), A3(1,0xD0),
  A3(1,0x60), A3(1,0x61), A3(1,0x62), A3(1,0x63), A3(1,0x64), A3(1,0x67), A3(1,0x68), A3(1,0x69), A3(1,0x6A), A3(1,0x6B), A3(1,0x6C), A3(1,0x6D), A3(1,0x74), A3(1,0x75), A3(1,0x76), A3(1,0xD4), A3(1,0xD5), A3(1,0xDA), A3(1,0xDB), A3(1,0xDF), A3(1,0xE4), A3(1,0xE5), A3(1,0xEB), A3(1,0xEF), A3(1,0xF4), A3(1,0xF5), A3(1,0xF6), A3(1,0xF8), A3(1,0xFA), A3(1,0xFB), A3(1,0xFE),
  {1,1,0xD2,0,2,0,0,16}, {1,1,0xF3,0,2,0,0,16}, {1,1,0xE1,0,2,0,0,16}, {1,1,0x71,2,2,7,1,0}, {1,1,0x72,4,2,7,1,0}, {1,1,0x73,3,2,7,1,0}, {1,1,0x73,7,2,7,1,0}, {1,1,0x73,6,2,7,1,0},
#define M1(pp, o, s) {pp,1,o,0,2,1,0,s}
  M1(0,0x10,0), M1(1,0x28,0), M1(1,0x6F,0), M1(2,0x6F,0), M1(0,0x51,0), M1(2,0x12,0), M1(3,0x12,0), {0,1,0x5A,0,0,1,0,8}, {0,1,0x5A,0,1,1,0,16}, M1(1,0x5A,0), M1(0,0x5B,0), M1(2,0x5B,0), {2,1,0xE6,0,0,1,0,8}, {2,1,0xE6,0,1,1,0,16}, M1(1,0xE6,0), M1(3,0xE6,0), {1,1,0x70,0,2,1,1,0}, {2,1,0x70,0,2,1,1,0}, {2,1,0x7E,0,0,1,0,8},
  {0,1,0x11,0,2,2,0,0}, {1,1,0x29,0,2,2,0,0}, {2,1,0x7F,0,2,2,0,0}, {1,1,0xD6,0,0,2,0,8}, {0,1,0x50,0,2,6,0,0}, {1,1,0x50,0,2,6,0,0}, {1,1,0xD7,0,2,6,0,0},
#define B3(o) {1,2,o,0,2,0,0,0}
  B3(0x00), B3(0x01), B3(0x02), B3(0x04), B3(0x08), B3(0x0B), B3(0x0C), B3(0x0D), B3(0x28), B3(0x29), B3(0x2B), B3(0x37), B3(0x38), B3(0x3B), B3(0x3D), B3(0x40), B3(0x45), B3(0x47), B3(0x46), {1,2,0x45,1,2,0,0,0}, {1,2,0x47,1,2,0,0,0}, {1,2,0x36,0,1,0,0,0}, {1,2,0x16,0,1,0,0,0},
  {1,2,0x18,0,2,1,0,4}, {1,2,0x19,0,1,1,0,8}, {1,2,0x1A,0,1,9,0,16}, {1,2,0x58,0,2,1,0,4}, {1,2,0x59,0,2,1,0,8}, {1,2,0x5A,0,1,9,0,16}, {1,2,0x78,0,2,1,0,1}, {1,2,0x79,0,2,1,0,2}, {1,2,0x1C,0,2,1,0,0}, {1,2,0x1E,0,2,1,0,0},
  {1,2,0x20,0,1,1,0,16}, {1,2,0x21,0,1,1,0,8}, {1,2,0x22,0,1,1,0,4}, {1,2,0x23,0,1,1,0,16}, {1,2,0x25,0,1,1,0,16}, {1,2,0x30,0,1,1,0,16}, {1,2,0x31,0,1,1,0,8}, {1,2,0x33,0,1,1,0,16}, {1,2,0x34,0,1,1,0,8}, {1,2,0x35,0,1,1,0,16}, {1,2,0x33,0,0,1,0,8}, {1,2,0x13,0,1,1,0,16}, {1,2,0x13,0,0,1,0,8},
  {1,2,0x17,0,2,1,0,0,0,ALL,0}, {1,2,0x0E,0,2,1,0,0,0,ALL,0}, {1,2,0x0F,0,2,1,0,0,0,ALL,0},
  {1,3,0x00,1,1,1,1,0}, {1,3,0x01,1,1,1,1,0}, {1,3,0x02,0,2,0,1,0}, {1,3,0x04,0,2,1,1,0}, {1,3,0x05,0,2,1,1,0}, {1,3,0x06,0,1,0,1,0}, {1,3,0x46,0,1,0,1,0}, {1,3,0x18,0,1,0,1,16}, {1,3,0x38,0,1,0,1,16}, {1,3,0x19,0,1,2,1,16}, {1,3,0x39,0,1,2,1,16}, {1,3,0x0C,0,2,0,1,0}, {1,3,0x0D,0,2,0,1,0}, {1,3,0x0E,0,2,0,1,0}, {1,3,0x0F,0,2,0,1,0}, {1,3,0x42,0,2,0,1,0}, {1,3,0x4A,0,2,0,3,0}, {1,3,0x4B,0,2,0,3,0}, {1,3,0x4C,0,2,0,3,0}, {1,3,0x08,0,2,1,4,0}, {1,3,0x09,0,2,1,4,0},
  {0,2,0xF2,9,0,3,0,0,0,ALL-AF-PF,AF|PF}, {0,2,0xF3,1,0,5,0,0,0,ALL-AF-PF,AF|PF}, {0,2,0xF3,2,0,5,0,0,0,ALL-AF-PF,AF|PF}, {0,2,0xF3,3,0,5,0,0,0,ALL-AF-PF,AF|PF}, {0,2,0xF5,9,0,4,0,0,0,ALL-AF-PF,AF|PF}, {2,2,0xF5,9,0,3,0,0}, {3,2,0xF5,9,0,3,0,0}, {3,2,0xF6,9,0,3,0,0}, {0,2,0xF7,9,0,4,0,0,0,CF|ZF|OF,ALL-CF-ZF-OF}, {1,2,0xF7,9,0,4,0,0}, {2,2,0xF7,9,0,4,0,0}, {3,2,0xF7,9,0,4,0,0}, {3,3,0xF0,9,0,8,1,0},
#define FM(o) {1,2,o,0,2,0,0,0}, {1,2,o,1,2,0,0,0}
#define FS(o) {1,2,o,0,0,0,0,4}, {1,2,o,1,0,0,0,8}
  FM(0x98), FM(0xAC), FM(0xBA), FM(0xA6), FM(0xB7), FM(0x9E), FS(0x99), FS(0xA9), FS(0xBB), FS(0xAD), FS(0x9F),
};
static void vex(void);
static void memory(u32 reg, u32 align) {   // ModRM with a memory operand; the REX bits were given by the caller
  static const u8 bases[] = {3, 5, 12, 13};
  extern u32 mem_base, mem_index;
  u32 base = bases[mem_base], disp = align > 1 ? (rnd(16) - 8) * (avx ? 32 : 16) : rnd(256) - 128; int wide = rnd(3) == 0;
  if (!wide && (disp + 128) > 255) wide = 1;
  u32 mode = wide ? 2 : disp == 0 && (base & 7) != 5 ? 0 : 1;
  if (mem_index || (base & 7) == 4) { b(mode << 6 | (reg & 7) << 3 | 4); b((mem_index ? rnd(4) << 6 | 6 << 3 : 4 << 3) | (base & 7)); } else b(mode << 6 | (reg & 7) << 3 | (base & 7));
  if (mode == 1) b(disp); else if (mode == 2) { b(disp); b(disp >> 8); b(disp >> 16); b(disp >> 24); }
}
u32 mem_base, mem_index;

static void vex(void) {
  static const u8 bases[] = {3, 5, 12, 13}; const struct vform *f = &Y[rnd(sizeof Y / sizeof *Y)];
  int gpr = f->kind == 3 || f->kind == 4 || f->kind == 5 || f->kind == 8, l = f->l == 2 ? rnd(2) : f->l, w = gpr ? M64 && rnd(2) : f->kind == 7 ? 0 : f->w;
  int mem = f->kind == 9 || (f->kind != 6 && f->kind != 7 && rnd(2));
  u32 reg = f->kind == 7 ? f->w : f->kind == 5 ? f->w : gpr || f->kind == 6 ? dst() : rnd(NX), rm = gpr ? any() : rnd(NX), v = f->kind == 5 ? dst() : gpr ? f->op == 0xF6 ? dst() : any() : f->kind == 0 || f->kind == 7 ? rnd(NX) : 0;
  if (f->op == 0xF6 && v == reg) return;
  mem_base = rnd(M64 ? 4 : 2); mem_index = rnd(3) == 0;
  int R = f->kind != 7 && f->kind != 5 && reg > 7, X = 0, BB = mem ? bases[mem_base] > 7 : rm > 7, unused = f->kind == 1 || f->kind == 2 || f->kind == 6 || f->kind == 8 || f->kind == 9;
  u32 vv = unused ? 15 : ~v & 15;
  if (f->map == 1 && !w && !BB && rnd(2)) { b(0xC5); b((R ? 0 : 0x80) | vv << 3 | l << 2 | f->pp); }
  else { b(0xC4); b((R ? 0 : 0x80) | (X ? 0 : 0x40) | (BB ? 0 : 0x20) | f->map); b(w << 7 | vv << 3 | l << 2 | f->pp); }
  b(f->op);
  if (mem) memory(reg, 16); else b(0xC0 | (reg & 7) << 3 | (rm & 7));
  if (f->imm == 1) imm(1); else if (f->imm == 2) b(rnd(8)); else if (f->imm == 3) b(rnd(NX) << 4); else if (f->imm == 4) b(rnd(12));
  undef = (undef & ~f->wr) | f->un;
}
static void one(int class) {
  if (class == 3 && rnd(5)) { vex(); return; }
  if (class == 3) class = 1;
  int sse = class == 2 || (class == 0 && rnd(2)); const struct form *f;
  do f = sse ? &X[rnd(sizeof X / sizeof *X)] : &F[rnd(sizeof F / sizeof *F)]; while (f->r & undef);
  u32 kind = f->kind, size = f->size, osize = 4, rexw = 0, reg, rm, regonly = kind == 9 || kind == 12 || size == 200 || (size == 201 ? 0 : 0), memonly = kind == 13 || size == 201, xmm = kind >= 6;
  if (!xmm && size != 1 && size != 4 && size != 200) { u32 k = rnd(4); osize = k == 0 ? 2 : k == 1 && M64 ? 8 : 4; }
  if (!xmm && (size == 4 || size == 200) && M64 && rnd(2)) osize = 8;
  if ((kind == 10 || kind == 11 || kind == 14) && !(f->map == 3 && f->op != 0x16 && f->op != 0x22) && !(f->op == 0xC4) && M64 && rnd(2)) rexw = 1;
  int mem = memonly || (!regonly && rnd(2)), lock = 0;
  int bytes = size == 1 || size == 101 || (f->map == 3 && size == 1);
  reg = f->ext != N ? f->ext : kind == 1 || kind == 4 || kind == 9 || kind == 14 ? dst() : xmm ? rnd(NX) : any();
  if (kind == 10 || kind == 6 || kind == 7 || kind == 8 || kind == 11 || kind == 13 || kind == 15) reg = rnd(NX);
  rm = kind == 0 || kind == 2 || kind == 4 || kind == 11 ? dst() : kind == 10 ? any() : xmm ? rnd(NX) : any();
  if (kind == 6 && f->map == 2 && (f->op == 0x10 || f->op == 0x14 || f->op == 0x15) && reg == 0) reg = 1;
  // MUL and IMUL write rAX and rDX, CMPXCHG writes rAX: fine, both may be written
  mem_base = rnd(M64 ? 4 : 2); mem_index = rnd(3) == 0;
  if (mem && !xmm && kind != 1 && kind != 5 && kind != 3 && rnd(4) == 0) {
    u32 o = f->op, e = f->ext; int ok = f->map == 0 ? (o < 0x34 && (o & 7) < 2 && o != 0x38 && o != 0x39) || (o >= 0x80 && o <= 0x83 && e != 7) || (o >= 0xF6 && (e == 2 || e == 3 || (o >= 0xFE && e < 2))) : f->map == 1 && (o == 0xC0 || o == 0xC1 || o == 0xB0 || o == 0xB1 || (o == 0xBA && e > 4));
    lock = ok;
  }
  if (lock) b(0xF0);
  if (!xmm && osize == 2) b(0x66);
  if (f->pre) b(f->pre);
  if (M64) {
    static const u8 bases[] = {3, 5, 12, 13};
    u32 rex = (osize == 8 || rexw ? 8 : 0) | (f->ext == N && reg > 7 ? 4 : 0) | (mem ? (bases[mem_base] > 7 ? 1 : 0) : rm > 7 ? 1 : 0);
    if (bytes && ((f->ext == N && reg > 3 && reg < 8 && !xmm) || (!mem && rm > 3 && rm < 8))) rex |= 0x40;
    if (rex || rnd(8) == 0) b(0x40 | rex);
  } else if (bytes) { if (!xmm && f->ext == N && reg > 3) reg &= 3; if (!mem && rm > 3) rm &= 3; if ((rm & 3) == 3 && !mem) rm = rnd(3); if (!xmm && f->ext == N && (reg & 3) == 3 && kind != 0 && kind != 5) reg = rnd(3); }
  if (f->map) b(0x0F);
  if (f->map == 2) b(0x38); else if (f->map == 3) b(0x3A);
  b(f->op);
  if (mem) memory(reg, xmm && (size == 16 || size == 0 || 1) ? 16 : 1); else b(0xC0 | (reg & 7) << 3 | (rm & 7));
  if (f->imm == 4) imm(osize == 2 ? 2 : 4); else if (f->imm == 1) { if (f->map == 1 && f->op == 0xC2) b(rnd(8)); else if (f->map == 3 && f->op >= 8 && f->op < 12) b(rnd(16)); else imm(1); }
  undef = (undef & ~f->w) | f->u;
}
static void other(void) {
  switch (rnd(9)) {
    case 0: if (M64 && rnd(2)) b(0x48); b(0x98 + rnd(2)); break;
    case 1: { u32 r = dst(); if (M64) b(0x40 | rnd(2) << 3 | r >> 3); b(0x0F); b(0xC8 | (r & 7)); break; }
    case 2: { u32 r = dst(); if (M64) b(0x40 | r >> 3); b(0xB8 | (r & 7)); imm(4); break; }
    case 3: { u32 r = dst(); u32 w = M64 && rnd(2); mem_base = rnd(M64 ? 4 : 2); mem_index = rnd(2); static const u8 bases[] = {3, 5, 12, 13}; if (M64) b(0x40 | w << 3 | (r >> 3) << 2 | bases[mem_base] >> 3); b(0x8D); memory(r, 1); break; }
    case 4: if (!(undef & CF)) { b(0xF5); } else { b(0xF8 + rnd(2)); undef &= ~CF; } break;
    case 5: if (!(undef & (ALL - OF))) b(0x9F); break;
    case 6: { u32 r = any(), s = dst(); if (M64 && r > 7) b(0x41); b(0x50 | (r & 7)); if (M64 && s > 7) b(0x41); b(0x58 | (s & 7)); break; }
    case 7: if (M64) { u32 r = dst(), s = any(); b(0x40 | rnd(2) << 3 | (r >> 3) << 2 | s >> 3); b(0x63); b(0xC0 | (r & 7) << 3 | (s & 7)); } break;
    case 8: { b(0x31); b(0xD2); u32 r = rnd(2) ? 1 : 1; b(0x83); b(0xC8 | r); b(1); b(0xF7); b(0xF0 | r); undef = ALL; break; }   // XOR edx, edx; OR ecx, 1; DIV ecx
  }
}
// classes from 20: the blocks call short functions, which get other code again and again: from outside between two blocks, and from the running block right before
// it calls (their first instruction is ADD eax, number; the block writes another number there). Four of them lie in one page.
#define CALLED 64
static u8 *callee[CALLED]; static int called = 0;
static void word4(u32 v) { b(v); b(v >> 8); b(v >> 16); b(v >> 24); }
static void make(int k, int class) {
  u8 *before = out; u32 was = undef; out = callee[k]; b(0x05); word4(rnd64()); undef = ALL; for (u32 m = rnd(5); m; m--) one(class); b(0xC3); out = before; undef = was;
}
static void call(void) {
  int k = rnd(CALLED); u32 to = (u32)(uintptr_t)callee[k];
  if (rnd(6) == 0) { b(0xC7); if (M64) { b(0x04); b(0x25); } else b(0x05); word4(to + 1); word4(rnd64()); }      // MOV dword [the number], another one
  b(0xE8); word4(to - (u32)(uintptr_t)(out + 4)); undef = ALL;
}
static void block(int class) {
  if (class == 4) { undef = 0; vex(); return; }
  u32 count = 1 + rnd(rnd(4) ? 6 : 20); undef = 0;
  for (u32 n = 0; n < count; n++) {
    u32 k = rnd(16); if (called && rnd(3) == 0) call();
    if (k == 0 && class != 2) other();
    else if (k == 1) {   // a jump over one to three instructions
      static const u16 reads[8] = {OF, CF, ZF, CF | ZF, SF, PF, SF | OF, ZF | SF | OF}; u32 c = rnd(16); if (reads[c >> 1] & undef) continue;
      b(0x70 | c); u8 *at = out; b(0); u32 before = undef; for (u32 m = 1 + rnd(3); m; m--) one(class); *at = out - at - 1; undef |= before;
    } else if (k == 2) {  // a loop; R15 (EDI) counts
      u32 times = 1 + rnd(5); if (M64) b(0x41); b(0xB8 | 7); b(times); b(0); b(0); b(0);
      u8 *head = out; undef = ALL; for (u32 m = 1 + rnd(4); m; m--) { one(class); if (called && rnd(3) == 0) call(); }
      if (M64) { b(0x41); b(0xFF); b(0xCF); } else b(0x4F);
      undef = (undef & CF); b(0x0F); b(0x85); u32 d = head - (out + 4); b(d); b(d >> 8); b(d >> 16); b(d >> 24);
    } else one(class);
  }
}
static u64 mix(u64 h, const void *p, u32 n) { const u8 *q = p; while (n--) h = (h ^ *q++) * 1099511628211ull; return h; }
static void random_state(void) {
  for (u32 n = 0; n < 16; n++) S.r[n] = rnd(4) == 0 ? rnd(300) : rnd(8) == 0 ? (word)1 << rnd(8 * sizeof(word)) : rnd(8) == 0 ? (word)-rnd(3) : (word)rnd64();
  S.r[3] = (word)(uintptr_t)(area + shift + 1024); S.r[5] = (word)(uintptr_t)(area + shift + 1536); S.r[12] = (word)(uintptr_t)(area + shift + 2048); S.r[13] = (word)(uintptr_t)(area + shift + 2560); S.r[6] = rnd(8) * (avx ? 32 : 16); for (u32 n = 0; n < 16; n++) for (u32 k = 0; k < 16; k++) H[n][k] = rnd64();
  S.flags = 0x202 | (rnd(4096) & ALL);
  for (u32 n = 0; n < AREA / 4; n++) ((u32 *)area)[n] = rnd64();
  static const u32 f[] = {0, 1u << 31, 0x3F800000, 0xBF800000, 0x7F800000, 0xFF800000, 0x7FC00000, 0x4F000000, 0xCF000000, 0x3FC00000, 0x40200000, 0x00000001, 0x7F7FFFFF};
  static const u64 d[] = {0, 1ull << 63, 0x3FF0000000000000, 0xBFF0000000000000, 0x7FF0000000000000, 0xFFF0000000000000, 0x7FF8000000000000, 0x41E0000000000000, 0xC1E0000000000000, 0x3FF8000000000000, 0x4004000000000000, 0x43E0000000000000, 1};
  for (int m = 0; m < 16 + 60; m++) {
    u8 *x = m < 16 ? S.x[m] : area + shift + 700 + 4 - 700 % 16 + 32 * (m - 16); u32 k = rnd(5);
    for (int l = 0; l < 4; l++) { u32 v = k == 0 ? f[rnd(13)] : k == 1 ? (rnd(2) << 31 | (rnd(60) + 100) << 23 | (u32)rnd64() >> 9) : (u32)rnd64(); memcpy(x + 4 * l, &v, 4); }
    if (k == 2) for (int l = 0; l < 2; l++) { u64 v = d[rnd(13)]; memcpy(x + 8 * l, &v, 8); }
    if (k == 3) for (int l = 0; l < 2; l++) { u64 v = (u64)rnd(2) << 63 | (u64)(rnd(90) + 980) << 52 | rnd64() >> 12; memcpy(x + 8 * l, &v, 8); }
  }
}
static u8 code[1 << 24] __attribute__((aligned(4096)));
long mprotect_all(void *p, unsigned long n), mprotect_none(void *p, unsigned long n), yield_(void);
#ifdef __x86_64__
__asm__(".globl mprotect_all\nmprotect_all: mov $10,%eax; mov $7,%edx; syscall; ret\n"
  ".globl yield_\nyield_: mov $24,%eax; syscall; ret\n.globl mprotect_none\nmprotect_none: mov $10,%eax; xor %edx,%edx; syscall; ret\n");
#else
__asm__(".globl mprotect_all\nmprotect_all: push %ebx; mov 8(%esp),%ebx; mov 12(%esp),%ecx; mov $7,%edx; mov $125,%eax; int $0x80; pop %ebx; ret\n"
  ".globl yield_\nyield_: mov $158,%eax; int $0x80; ret\n.globl mprotect_none\nmprotect_none: push %ebx; mov 8(%esp),%ebx; mov 12(%esp),%ecx; xor %edx,%edx; mov $125,%eax; int $0x80; pop %ebx; ret\n");
#endif
int main(int argc, char **argv) {
  long base = argc > 1 ? atol(argv[1]) : 1, count = argc > 2 ? atol(argv[2]) : 1000, class = argc > 3 ? atol(argv[3]) : 0, only = -1; if (class >= 20) { class -= 20; called = 1; } if (class >= 10) { class -= 10; shift = 3200; } avx = class >= 3;
  if (count < 0) { only = -count; count = only + 1; }
  if (mprotect_all(code, sizeof code)) { printf("no executable memory\n"); return 1; }
  if (shift && mprotect_none(area + AREA, 4096)) { printf("no gap\n"); return 1; }
  out = code; if (called) { for (int k = 0; k < CALLED; k++) callee[k] = code + 1024 * k; seed = base * 77 + 5; for (int k = 0; k < CALLED; k++) make(k, class); out = code + 1024 * CALLED; }
  static u32 starts[1 << 17]; static u16 masks[1 << 17]; if (count > 1 << 17) count = 1 << 17; long made = 0;
  for (; made < count && out < code + sizeof code - 4096; made++) {
    seed = (u64)base * 0x9E3779B97F4A7C15ull + (u64)(made + 1) * 0xD1B54A32D192ED03ull; for (int k = 0; k < 4; k++) rnd(2);
    starts[made] = out - code; block(class); masks[made] = ALL & ~undef;
    b(0xE9); u32 d = (u32)(leave_block - (out + 4)); b(d); b(d >> 8); b(d >> 16); b(d >> 24);
  }
  if (called) {      // every block sixty times, in turns, so that each is compiled at some time and called functions have changed before and after
    static u64 sums[1 << 17]; for (long n = 0; n < made; n++) sums[n] = 14695981039346656037ull;
    for (long round = 0; round < 60; round++) for (long n = 0; n < made; n++) {
      seed = ~((u64)base * 0x9E3779B97F4A7C15ull + (u64)(n + 1 + round * made) * 0xD1B54A32D192ED03ull); for (int k = 0; k < 4; k++) rnd(2);
      if (rnd(12) == 0) make(rnd(CALLED), class); if (n % 8 == 0) yield_();      // a thread can move into another Worker at a system call
      random_state(); S.r[4] = 0; enter_block(code + starts[n]); S.r[4] = 0; S.flags &= masks[n];
      sums[n] = mix(mix(mix(mix(sums[n], S.r, sizeof S.r), &S.flags, sizeof S.flags), S.x, NX * 16), area, AREA);
    }
    for (long n = 0; n < made; n++) printf("%d %016llx\n", (int)n, (unsigned long long)sums[n]);
    return 0;
  }
  for (long n = only >= 0 ? only : 0; n < made; n++) {
    seed = ~((u64)base * 0x9E3779B97F4A7C15ull + (u64)(n + 1) * 0xD1B54A32D192ED03ull); for (int k = 0; k < 4; k++) rnd(2);
    random_state();
    if (only >= 0) { printf("block %d at %x:", (int)n, (u32)(uintptr_t)(code + starts[n])); for (u8 *p = code + starts[n]; p < (n + 1 < made ? code + starts[n + 1] : out) - 5; p++) printf(" %02x", *p); printf("\n"); for (u32 k = 0; k < NREG; k++) printf("in r%d %016llx\n", k, (unsigned long long)S.r[k]); for (u32 k = 0; k < NX; k++) printf("in x%d %016llx%016llx\n", k, *(unsigned long long *)(S.x[k] + 8), *(unsigned long long *)S.x[k]); printf("in flags %x\n", (u32)S.flags); }
    S.r[4] = 0; enter_block(code + starts[n]); S.r[4] = 0; S.flags &= masks[n];
    u64 h = mix(mix(mix(14695981039346656037ull, S.r, sizeof S.r), &S.flags, sizeof S.flags), S.x, NX * 16); if (avx) h = mix(h, H, NX * 16); h = mix(h, area, AREA);
    if (only >= 0) { for (u32 k = 0; k < NREG; k++) printf("r%d %016llx\n", k, (unsigned long long)S.r[k]); for (u32 k = 0; k < NX; k++) printf("x%d %016llx%016llx\n", k, *(unsigned long long *)(S.x[k] + 8), *(unsigned long long *)S.x[k]); for (u32 k = 0; avx && k < NX; k++) printf("h%d %016llx%016llx\n", k, *(unsigned long long *)(H[k] + 8), *(unsigned long long *)H[k]); printf("flags %x of %x\n", (u32)S.flags, masks[n]); for (u32 k = 0; k < 4096; k += 32) printf("m%x %016llx %016llx %016llx %016llx\n", k, ((unsigned long long *)(area + k))[0], ((unsigned long long *)(area + k))[1], ((unsigned long long *)(area + k))[2], ((unsigned long long *)(area + k))[3]); }
    else printf("%d %016llx\n", (int)n, (unsigned long long)h);
  }
  return 0;
}
