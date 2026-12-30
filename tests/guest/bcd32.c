// BCD adjustments: DAA, DAS, AAA, AAS, AAM and AAD, which exist only outside 64-bit mode.
// Every AL value with each incoming AF and CF (and, for AAA and AAS, two AH values; for AAD, three), AAM and AAD with several bases.
// Each line: <insn> <AX in> <flags in> -> <AX out> <flags out>, the flags under the instruction's defined mask (DAA/DAS: CF PF AF ZF SF;
// AAA/AAS: CF AF; AAM/AAD: PF ZF SF). 32-bit only (-m32), freestanding; build as calls32.c.
typedef unsigned u32;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[1 << 15]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v, int digits) { for (int n = 4 * (digits - 1); n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void flush(void) { sys3(4, 1, (long)out, at); at = 0; }

// AH <- the incoming flags (SAHF: CF 0, PF 2, AF 4, ZF 6, SF 7), then AX <- the input, the instruction, and EFLAGS read back.
#define ADJUST(insn) static u32 insn##_(u32 ax, u32 flags, u32 *after) { u32 result, f; \
  __asm__ volatile("movb %b[fin], %%ah\n\tsahf\n\tmovw %w[ain], %%ax\n\t" #insn "\n\tpushf\n\tpop %[fl]" \
                   : "=&a"(result), [fl] "=&r"(f) : [fin] "q"(flags), [ain] "r"(ax) : "cc"); *after = f; return result & 0xffff; }
ADJUST(daa) ADJUST(das) ADJUST(aaa) ADJUST(aas)
#define BASE(insn, base) static u32 insn##base(u32 ax, u32 flags, u32 *after) { u32 result, f; \
  __asm__ volatile("movb %b[fin], %%ah\n\tsahf\n\tmovw %w[ain], %%ax\n\t" #insn " $" #base "\n\tpushf\n\tpop %[fl]" \
                   : "=&a"(result), [fl] "=&r"(f) : [fin] "q"(flags), [ain] "r"(ax) : "cc"); *after = f; return result & 0xffff; }
BASE(aam, 10) BASE(aam, 16) BASE(aam, 1) BASE(aam, 255) BASE(aad, 10) BASE(aad, 16) BASE(aad, 0) BASE(aad, 255)

static void line(const char *name, u32 ax, u32 flags, u32 result, u32 after, u32 mask) {
  text(name); text(" "); hex(ax, 4); text(" "); hex(flags, 2); text(" -> "); hex(result, 4); text(" "); hex(after & mask, 2); text("\n");
  if (at > (int)sizeof out - 128) flush();
}
static void sweep(const char *name, u32 (*op)(u32, u32, u32 *), const u32 *highs, int count, u32 mask) {
  static const u32 incoming[4] = {0x00, 0x01, 0x10, 0x11};                   // AF and CF clear, CF, AF, both (other flags clear)
  for (int h = 0; h < count; h++)
    for (u32 low = 0; low < 256; low++)
      for (int f = 0; f < 4; f++) { u32 after, ax = highs[h] << 8 | low, r = op(ax, incoming[f], &after); line(name, ax, incoming[f], r, after, mask); }
}

__attribute__((force_align_arg_pointer)) void entry(void) {
  static const u32 zero[1] = {0x00}, two[2] = {0x00, 0xff}, three[3] = {0x00, 0x07, 0xff};
  sweep("daa", daa_, zero, 1, 0xd5); sweep("das", das_, zero, 1, 0xd5);
  sweep("aaa", aaa_, two, 2, 0x11); sweep("aas", aas_, two, 2, 0x11);
  sweep("aam10", aam10, zero, 1, 0xc4); sweep("aam16", aam16, zero, 1, 0xc4); sweep("aam1", aam1, zero, 1, 0xc4); sweep("aam255", aam255, zero, 1, 0xc4);
  sweep("aad10", aad10, three, 3, 0xc4); sweep("aad16", aad16, three, 3, 0xc4); sweep("aad0", aad0, three, 3, 0xc4); sweep("aad255", aad255, three, 3, 0xc4);
  flush();
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
