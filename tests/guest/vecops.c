// Differential test of SSE2 register operations: PSLL/PSRL/PSRA by an immediate at word, dword and qword width (counts at
// and beyond the element width included), MOVQ xmm, xmm (keeps the low quadword, zeroes the rest) and PCMPEQ/PCMPGT at
// byte, word and dword width, and moves of one element to a general register (MOVQ, MOVD, PEXTRB/W/D/Q).
// Freestanding, no libc; SSE appears only inside the inline assembly.
// Each line: <insn> <input vectors> -> <result vector>

typedef unsigned long u64;
typedef unsigned char u8;

static char out[1 << 17];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void bytes(const u8 *data) {
  for (int n = 0; n < 16 && used + 2 < sizeof out; n++) {
    out[used++] = "0123456789abcdef"[data[n] >> 4];
    out[used++] = "0123456789abcdef"[data[n] & 15];
  }
}

static long sys_write(u64 fd, const void *buffer, u64 length) {
  long ret;
  __asm__ volatile("syscall" : "=a"(ret) : "a"(1ul), "D"(fd), "S"(buffer), "d"(length) : "rcx", "r11", "memory");
  return ret;
}

static void sys_exit(u64 code) {
  __asm__ volatile("syscall" : : "a"(60ul), "D"(code) : "rcx", "r11", "memory");
  __builtin_unreachable();
}

// xmm0 <- a, xmm1 <- b; one instruction; xmm0 -> r.
#define OP1(insn) do { \
    __asm__ volatile("movups (%[a]), %%xmm0\n\t" insn "\n\tmovups %%xmm0, (%[r])" : : [a] "r"(a), [r] "r"(r) : "xmm0", "memory"); \
    put(insn); put(" "); bytes(a); put(" -> "); bytes(r); put("\n"); } while (0)
#define OP2(insn) do { \
    __asm__ volatile("movups (%[a]), %%xmm0\n\tmovups (%[b]), %%xmm1\n\t" insn "\n\tmovups %%xmm0, (%[r])" \
      : : [a] "r"(a), [b] "r"(b), [r] "r"(r) : "xmm0", "xmm1", "memory"); \
    put(insn); put(" "); bytes(a); put(" "); bytes(b); put(" -> "); bytes(r); put("\n"); } while (0)

// xmm0 <- a; one move of an element to rax; rax -> r (8 bytes, zero extension visible). The 32-bit build moves to eax (its upper 4 bytes 0).
#ifdef __x86_64__
#define AX "rax"
#else
#define AX "eax"
#endif
#define TO_GPR(insn) do { \
    unsigned long value; \
    __asm__ volatile("movups (%[a]), %%xmm0\n\tmov $-1, %%" AX "\n\t" insn "\n\tmov %%" AX ", %[v]" : [v] "=r"(value) : [a] "r"(a) : "xmm0", AX, "memory"); \
    for (int n = 0; n < 16; n++) r[n] = n < 8 ? (u8)((u64)value >> (8 * n)) : 0; \
    put(insn); put(" "); bytes(a); put(" -> "); bytes(r); put("\n"); } while (0)

#define SHIFTS(mnemonic) \
  OP1(mnemonic " $0, %%xmm0"); OP1(mnemonic " $1, %%xmm0"); OP1(mnemonic " $7, %%xmm0"); OP1(mnemonic " $15, %%xmm0"); \
  OP1(mnemonic " $16, %%xmm0"); OP1(mnemonic " $31, %%xmm0"); OP1(mnemonic " $32, %%xmm0"); OP1(mnemonic " $63, %%xmm0"); \
  OP1(mnemonic " $64, %%xmm0"); OP1(mnemonic " $255, %%xmm0");

void _start(void) {
  u8 a[16], b[16], r[16];
  u64 state = 0x9e3779b97f4a7c15ul;
  for (int round = 0; round < 6; round++) {
    for (int n = 0; n < 16; n++) {
      state ^= state << 13; state ^= state >> 7; state ^= state << 17;
      a[n] = (u8)state;
      // b equals a in some bytes, is close to it in others, and crosses the sign in the rest
      b[n] = n % 3 == 0 ? a[n] : n % 3 == 1 ? (u8)(a[n] + 1) : (u8)(a[n] ^ 0x80);
    }
    if (round == 0) for (int n = 0; n < 16; n++) a[n] = n < 8 ? 0x80 : 0x7f;     // sign and saturation edges
    SHIFTS("psllw") SHIFTS("psrlw") SHIFTS("psraw")
    SHIFTS("pslld") SHIFTS("psrld") SHIFTS("psrad")
    SHIFTS("psllq") SHIFTS("psrlq")
    OP2("movq %%xmm1, %%xmm0");
    OP2("pcmpeqb %%xmm1, %%xmm0"); OP2("pcmpeqw %%xmm1, %%xmm0"); OP2("pcmpeqd %%xmm1, %%xmm0");
    OP2("pcmpgtb %%xmm1, %%xmm0"); OP2("pcmpgtw %%xmm1, %%xmm0"); OP2("pcmpgtd %%xmm1, %%xmm0");
#ifdef __x86_64__
    TO_GPR("movq %%xmm0, %%rax");
#endif
    TO_GPR("movd %%xmm0, %%eax");
#ifdef __x86_64__
    TO_GPR("pextrq $1, %%xmm0, %%rax");
#endif
    TO_GPR("pextrd $3, %%xmm0, %%eax"); TO_GPR("pextrw $5, %%xmm0, %%eax"); TO_GPR("pextrb $9, %%xmm0, %%eax");
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
