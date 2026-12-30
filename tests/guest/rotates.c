// Rotates by a variable count: ROL and ROR of 8, 16, 32 and 64 bits by CL, counts 0 to 69 (the CPU masks
// them), several values, the incoming flags varied: OF from an 8-bit ADD that overflows or not, CF, PF, ZF and SF from SAHF ; the flags after are read with LAHF and SETO. Prints the result and the flags after: CF, PF,
// ZF and SF always (a zero masked count leaves all of them; a rotate never changes PF, ZF or SF), OF only when the masked count is 1 (x86
// leaves OF undefined for other counts; those lines print OF as '-'). Freestanding; build as the other guests (README.md).
typedef unsigned long u64;
typedef unsigned long greg;                       // a general register (32 bits in the 32-bit build)

static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}

static char out[1 << 16];
static int at;
static void flush(void) { system_call(1, 1, (long)out, at); at = 0; }
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u64 v, int digits) { for (int n = 4 * (digits - 1); n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }

// flags_in and flags_out use the RFLAGS bit positions (CF 0, PF 2, ZF 6, SF 7, OF 11).
#define ROTATE(name, insn, reg)                                                                                         \
  static u64 name(u64 value, u64 count, u64 flags_in, u64 *flags_out) {                                                 \
    unsigned char ah = (unsigned char)(flags_in & 0xc5), of = flags_in & 0x800 ? 0x7f : 0, ah_out, of_out;              \
    greg operand = (greg)value;                                                                                         \
    __asm__ volatile("movb %4, %%dl\n\taddb $1, %%dl\n\tmovb %5, %%ah\n\tsahf\n\t" insn " %%cl, %" reg "0\n\t"           \
                     "lahf\n\tseto %%dl\n\tmovb %%ah, %1\n\tmovb %%dl, %2"                                              \
                     : "+b"(operand), "=m"(ah_out), "=m"(of_out) : "c"((greg)count), "m"(of), "m"(ah) : "rax", "rdx", "cc"); \
    *flags_out = (u64)(ah_out & 0xc5) | (of_out ? 0x800ul : 0);                                                         \
    return operand;                                                                                                     \
  }
ROTATE(rol8, "rolb", "b") ROTATE(ror8, "rorb", "b") ROTATE(rol16, "rolw", "w") ROTATE(ror16, "rorw", "w")
ROTATE(rol32, "roll", "k") ROTATE(ror32, "rorl", "k")
#ifdef __x86_64__
ROTATE(rol64, "rolq", "q") ROTATE(ror64, "rorq", "q")
#define OPS 8
#else
#define OPS 6                                                     // the 32-bit build has no 64-bit rotates
#endif

__attribute__((force_align_arg_pointer)) void entry(void) {
  static const u64 values[] = {0, 1, 0x80, 0x81, 0x8000, 0x80000001, 0x8000000000000001ul, 0x123456789abcdef0ul, 0xfffffffffffffffful, 0x7f};
  u64 (*const ops[OPS])(u64, u64, u64, u64 *) = {rol8, ror8, rol16, ror16, rol32, ror32,
#ifdef __x86_64__
                                                    rol64, ror64
#endif
  };
  const int widths[OPS] = {8, 8, 16, 16, 32, 32,
#ifdef __x86_64__
                          64, 64
#endif
  };
  int n = 0;
  for (int op = 0; op < OPS; op++)
    for (unsigned v = 0; v < sizeof values / sizeof values[0]; v++)
      for (u64 count = 0; count < 70; count++, n++) {
        const u64 flags_in = 0x202 | (n & 1 ? 0x1 : 0) | (n % 4 == 0 ? 0x4 : 0) | (n % 3 == 0 ? 0x40 : 0) | (n % 5 == 0 ? 0x80 : 0) | (n % 7 == 0 ? 0x800 : 0);
        u64 flags;
        const u64 result = ops[op](values[v], count, flags_in, &flags);
        const u64 masked = count & (widths[op] == 64 ? 63 : 31);
        text(op & 1 ? "ror" : "rol"); hex((u64)widths[op], 2); text(" "); hex(values[v], 16); text(" "); hex(count, 2); text(" -> ");
        hex(result & (widths[op] == 64 ? ~(u64)0 : ((u64)1 << widths[op]) - 1), 16);
        text(" cf"); hex(flags & 1, 1); text(" pf"); hex(flags >> 2 & 1, 1); text(" zf"); hex(flags >> 6 & 1, 1); text(" sf"); hex(flags >> 7 & 1, 1);
        if (masked == 1) { text(" of"); hex(flags >> 11 & 1, 1); } else text(" of-");
        text("\n");
        if (at > (1 << 16) - 256) flush();
      }
  flush();
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}

__asm__(".globl _start\n_start:\n\tcall entry\n");
