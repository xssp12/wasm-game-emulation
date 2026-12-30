// Address sizes through LEA: the 16-bit forms (67 prefix: BX+SI, BX+DI, BP+SI, BP+DI, SI, DI, BP,
// BX, with no, 8-bit and 16-bit displacements, and the disp16-only form) at 16- and 32-bit operand size, where the sum wraps at 2^16 and a
// 32-bit destination takes it zero-extended; and 32-bit sums that wrap at 2^32. LEA reads no memory, so the addresses need not be mapped.
// Each line: <form> <bx si di bp in> -> <result>. 32-bit only (-m32), freestanding; build as calls32.c.
typedef unsigned u32;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[1 << 15]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v, int digits) { for (int n = 4 * (digits - 1); n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void flush(void) { sys3(4, 1, (long)out, at); at = 0; }

u32 in_bp, out_bp;                                                     // EBP goes through these (named by the assembly)
// EAX starts at a sentinel, so a 16-bit destination shows the upper half it keeps.
#define FORM(name, operand) static u32 name(u32 bx, u32 si, u32 di, u32 bp) { u32 r = 0xa5a5a5a5; in_bp = bp; \
  __asm__ volatile("push %%ebp\n\tmov in_bp, %%ebp\n\t" operand "\n\tmov %%ebp, out_bp\n\tpop %%ebp" \
                   : "+a"(r) : "b"(bx), "S"(si), "D"(di) : "memory"); return r; }
FORM(w_bx_si, "addr16 lea (%%bx,%%si), %%ax") FORM(w_bx_di, "addr16 lea (%%bx,%%di), %%ax") FORM(w_bp_si, "addr16 lea (%%bp,%%si), %%ax")
FORM(w_bp_di, "addr16 lea (%%bp,%%di), %%ax") FORM(w_si, "addr16 lea (%%si), %%ax") FORM(w_di, "addr16 lea (%%di), %%ax")
FORM(w_bp8, "addr16 lea 0x7f(%%bp), %%ax") FORM(w_bx, "addr16 lea (%%bx), %%ax") FORM(w_abs, "addr16 lea 0xfedc, %%ax")
FORM(w_bx_si8, "addr16 lea -0x80(%%bx,%%si), %%ax") FORM(w_bp_di8, "addr16 lea 0x40(%%bp,%%di), %%ax")
FORM(w_bx_di16, "addr16 lea 0x8001(%%bx,%%di), %%ax") FORM(w_bp_si16, "addr16 lea -0x1234(%%bp,%%si), %%ax") FORM(w_di16, "addr16 lea 0xffff(%%di), %%ax")
FORM(l_bx_si, "addr16 lea (%%bx,%%si), %%eax") FORM(l_bp_di16, "addr16 lea 0x9abc(%%bp,%%di), %%eax") FORM(l_bx8, "addr16 lea -1(%%bx), %%eax")
FORM(l_abs, "addr16 lea 0x8000, %%eax")
FORM(d_sum, "lea (%%ebx,%%esi), %%eax") FORM(d_scaled, "lea 0x10(%%ebx,%%edi,8), %%eax") FORM(d_bp, "lea -0x20(%%ebp,%%esi,4), %%eax")
FORM(d_index, "lea 0x7fffffff(,%%edi,2), %%eax") FORM(d_word, "lea 0x1234(%%ebx,%%esi), %%ax")

typedef u32 (*form)(u32, u32, u32, u32);
static const form forms[] = {w_bx_si, w_bx_di, w_bp_si, w_bp_di, w_si, w_di, w_bp8, w_bx, w_abs, w_bx_si8, w_bp_di8, w_bx_di16, w_bp_si16, w_di16,
                             l_bx_si, l_bp_di16, l_bx8, l_abs, d_sum, d_scaled, d_bp, d_index, d_word};
static const char names[][12] = {"w.bx+si", "w.bx+di", "w.bp+si", "w.bp+di", "w.si", "w.di", "w.bp+d8", "w.bx", "w.d16", "w.bx+si-d8",
                                 "w.bp+di+d8", "w.bx+di+d16", "w.bp+si-d16", "w.di+d16", "l.bx+si", "l.bp+di+d16", "l.bx-d8", "l.d16",
                                 "d.sum", "d.scaled", "d.bp", "d.index", "d.word"};

__attribute__((force_align_arg_pointer)) void entry(void) {
  // BX SI DI BP: the upper halves set (a 16-bit address ignores them), sums that carry out of 16 and of 32 bits
  static const u32 sets[][4] = {{0x00001234, 0x00000010, 0x00000020, 0x00000100}, {0xabcd8000, 0x12348000, 0xffff7fff, 0x5555ffff},
                                {0xffffffff, 0x00000001, 0xfffffffe, 0x80000000}, {0x7fff0001, 0x0000ffff, 0x8000ffff, 0xffff0002},
                                {0x00000000, 0x00000000, 0x00000000, 0x00000000}};
  for (unsigned f = 0; f < sizeof forms / sizeof forms[0]; f++)
    for (unsigned s = 0; s < sizeof sets / sizeof sets[0]; s++) {
      u32 r = forms[f](sets[s][0], sets[s][1], sets[s][2], sets[s][3]);
      text(names[f]); for (int n = 0; n < 4; n++) { text(" "); hex(sets[s][n], 8); }
      text(" -> "); hex(r, 8); text(out_bp == sets[s][3] ? "\n" : " bp-changed\n");
    }
  flush();
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
