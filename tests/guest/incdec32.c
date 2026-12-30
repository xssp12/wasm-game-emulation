// One-byte INC and DEC: opcodes 40..4f, which are REX prefixes in 64-bit mode, on EAX ECX EDX EBX
// ESI EDI at 32 bits and (with 66) at 16 bits, on edge values, with CF set and clear coming in (INC and DEC leave CF; they set OF SF ZF AF
// PF). Each line: <insn> <reg> <value in> <CF in> -> <value out> <flags out (CF PF AF ZF SF OF)>. 32-bit only (-m32), freestanding; build as
// calls32.c. The opcodes are checked in the binary: every form must assemble to its one-byte encoding.
typedef unsigned u32;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[1 << 15]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v, int digits) { for (int n = 4 * (digits - 1); n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void flush(void) { sys3(4, 1, (long)out, at); at = 0; }

// CF in through STC / CLC; the flags out through PUSHF into a memory word (every general register but ESP may be the operand).
#define STEP(name, insn, reg, cons) static u32 name(u32 value, u32 carry, u32 *after) { \
  __asm__ volatile("test %[c], %[c]\n\tjz 1f\n\tstc\n\tjmp 2f\n1:\tclc\n2:\t" insn " %%" reg "\n\tpushf\n\tpopl %[f]" \
                   : "+" cons(value), [f] "=m"(*after) : [c] "r"(carry) : "cc"); return value; }
#define REGS(op) STEP(op##_eax, #op "l", "eax", "a") STEP(op##_ecx, #op "l", "ecx", "c") STEP(op##_edx, #op "l", "edx", "d") \
  STEP(op##_ebx, #op "l", "ebx", "b") STEP(op##_esi, #op "l", "esi", "S") STEP(op##_edi, #op "l", "edi", "D") \
  STEP(op##_ax, #op "w", "ax", "a") STEP(op##_cx, #op "w", "cx", "c") STEP(op##_dx, #op "w", "dx", "d") \
  STEP(op##_bx, #op "w", "bx", "b") STEP(op##_si, #op "w", "si", "S") STEP(op##_di, #op "w", "di", "D")
REGS(inc) REGS(dec)

typedef u32 (*step)(u32, u32, u32 *);
static const step steps[24] = {inc_eax, inc_ecx, inc_edx, inc_ebx, inc_esi, inc_edi, inc_ax, inc_cx, inc_dx, inc_bx, inc_si, inc_di,
                               dec_eax, dec_ecx, dec_edx, dec_ebx, dec_esi, dec_edi, dec_ax, dec_cx, dec_dx, dec_bx, dec_si, dec_di};
static const char names[24][4] = {"eax", "ecx", "edx", "ebx", "esi", "edi", "ax", "cx", "dx", "bx", "si", "di",
                                  "eax", "ecx", "edx", "ebx", "esi", "edi", "ax", "cx", "dx", "bx", "si", "di"};

__attribute__((force_align_arg_pointer)) void entry(void) {
  static const u32 values[] = {0, 1, 0xf, 0x10, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x1234ffff, 0x7fffffff, 0x80000000, 0xffffffff, 0xabcd0000};
  for (int s = 0; s < 24; s++)
    for (unsigned v = 0; v < sizeof values / sizeof values[0]; v++)
      for (u32 carry = 0; carry < 2; carry++) {
        u32 after, r = steps[s](values[v], carry, &after);
        text(s < 12 ? "inc " : "dec "); text(names[s]); text(" "); hex(values[v], 8); text(carry ? " cf1 -> " : " cf0 -> ");
        hex(r, 8); text(" "); hex(after & 0x8d5, 3); text("\n");
      }
  flush();
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
