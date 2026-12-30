// Differential test of single-element vector memory accesses: MOVHPS/MOVLPS loads and stores and
// PINSR/PEXTR with a memory operand at every element size, checking the lane written and that the other
// lanes are preserved. Freestanding, no libc; SSE appears only inside the inline assembly.
// Each line: <insn> <lane> <value or memory before> -> <xmm or memory after>

typedef unsigned long u64;
typedef unsigned char u8;

static char out[1 << 16];
static u64 used;

static void put(const char *text) {
  while (*text && used < sizeof out) out[used++] = *text++;
}

static void bytes(const u8 *data, int count) {
  for (int n = 0; n < count && used + 2 < sizeof out; n++) {
    out[used++] = "0123456789abcdef"[data[n] >> 4];
    out[used++] = "0123456789abcdef"[data[n] & 15];
  }
}

static void report(const char *insn, const char *lane, const u8 *before, int beforeCount, const u8 *after, int afterCount) {
  put(insn); put(" "); put(lane); put(" "); bytes(before, beforeCount); put(" -> "); bytes(after, afterCount); put("\n");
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

static void fill(u8 *data, int count, u8 seed) {
  for (int n = 0; n < count; n++) data[n] = (u8)(seed + 17 * n);
}

// xmm0 <- base; one load into xmm0 from mem; xmm0 -> result.
#define LOAD_CASE(insn, text) do { \
    __asm__ volatile("movups (%[b]), %%xmm0\n\t" text "\n\tmovups %%xmm0, (%[r])" \
      : : [b] "r"(base), [m] "r"(mem), [r] "r"(result) : "xmm0", "memory"); \
    report(insn, lane, mem, 16, result, 16); } while (0)

// xmm0 <- base; one store from xmm0 into mem; mem (16 bytes, so neighbours show) -> result.
#define STORE_CASE(insn, text) do { \
    fill(mem, 16, 0x31); \
    __asm__ volatile("movups (%[b]), %%xmm0\n\t" text : : [b] "r"(base), [m] "r"(mem) : "xmm0", "memory"); \
    report(insn, lane, base, 16, mem, 16); } while (0)

// -DONLY=n builds a program that runs only case n (1-16), to isolate a failing case.
#ifdef ONLY
#define CASE(n) if (ONLY == n)
#else
#define CASE(n)
#endif

void _start(void) {
  u8 base[16], mem[16], result[16];
  const char *lane;
  for (u8 seed = 1; seed < 40; seed += 13) {
    fill(base, 16, seed);
    fill(mem, 16, (u8)(seed * 7 + 3));
    CASE(1) { lane = "1"; LOAD_CASE("movhps-load", "movhps (%[m]), %%xmm0"); }
    CASE(2) { lane = "0"; LOAD_CASE("movlps-load", "movlps (%[m]), %%xmm0"); }
#ifdef __x86_64__
    CASE(3) { lane = "1"; LOAD_CASE("pinsrq-load", "pinsrq $1, (%[m]), %%xmm0"); }
#endif
#ifdef __x86_64__
    CASE(4) { lane = "0"; LOAD_CASE("pinsrq-load", "pinsrq $0, (%[m]), %%xmm0"); }
#endif
    CASE(5) { lane = "3"; LOAD_CASE("pinsrd-load", "pinsrd $3, (%[m]), %%xmm0"); }
    CASE(6) { lane = "1"; LOAD_CASE("pinsrd-load", "pinsrd $1, (%[m]), %%xmm0"); }
    CASE(7) { lane = "7"; LOAD_CASE("pinsrw-load", "pinsrw $7, (%[m]), %%xmm0"); }
    CASE(8) { lane = "2"; LOAD_CASE("pinsrw-load", "pinsrw $2, (%[m]), %%xmm0"); }
    CASE(9) { lane = "15"; LOAD_CASE("pinsrb-load", "pinsrb $15, (%[m]), %%xmm0"); }
    CASE(10) { lane = "5"; LOAD_CASE("pinsrb-load", "pinsrb $5, (%[m]), %%xmm0"); }
    CASE(11) { lane = "1"; STORE_CASE("movhps-store", "movhps %%xmm0, (%[m])"); }
    CASE(12) { lane = "0"; STORE_CASE("movlps-store", "movlps %%xmm0, (%[m])"); }
#ifdef __x86_64__
    CASE(13) { lane = "1"; STORE_CASE("pextrq-store", "pextrq $1, %%xmm0, (%[m])"); }
#endif
    CASE(14) { lane = "2"; STORE_CASE("pextrd-store", "pextrd $2, %%xmm0, (%[m])"); }
    CASE(15) { lane = "6"; STORE_CASE("pextrw-store", "pextrw $6, %%xmm0, (%[m])"); }
    CASE(16) { lane = "11"; STORE_CASE("pextrb-store", "pextrb $11, %%xmm0, (%[m])"); }
  }
  sys_write(1, out, used);
  sys_exit(used >= sizeof out ? 2 : 0);
}
