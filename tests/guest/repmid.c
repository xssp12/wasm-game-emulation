// A REP in the middle of a unit: the capture starts a new unit only before REP STOSQ, REP STOSB/STOSD and REP MOVSB; the other forms
// can follow other instructions in the same unit. Each case sets R8, R9 and the flags, then runs a REP of 200 elements (more than one 64-element
// chunk, so the unit leaves and is re-entered at the REP) or of 40 (finished inside the unit that set RCX), then reads back R8, R9, RCX, RSI and RDI (as offsets), CF and ZF, and a checksum of
// the destination. A translator that loses a value committed before the REP prints a different line. Freestanding; build as the other guests.
typedef unsigned long u64;

static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}

static u64 source[256], destination[256];
static char line[256];
static int at;
static void text(const char *s) { while (*s) line[at++] = *s++; }
static void hex(u64 v) { for (int n = 60; n >= 0; n -= 4) line[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void field(const char *name, u64 v) { text(" "); text(name); text("="); hex(v); }

#define CASE(name, count, body)                                                                                                   \
  static void name(void) {                                                                                                 \
    u64 r8, r9, rcx, rsi, rdi; unsigned char cf, zf;                                                                                     \
    for (int n = 0; n < 256; n++) destination[n] = 0;                                                                      \
    __asm__ volatile("lea %[src], %%rsi\n\tlea %[dst], %%rdi\n\tmov $" #count ", %%ecx\n\tmov $0x1234, %%r8\n\tmov $0x5678, %%r9\n" \
                     "\tadd $0x1111, %%r8\n\tcmp %%r9, %%r8\n\t" body "\n\tsetc %[cf]\n\tsete %[zf]\n" \
                     "\tmov %%r8, %[r8]\n\tmov %%r9, %[r9]\n\tmov %%rcx, %[rcx]\n\tmov %%rsi, %[rsi]\n\tmov %%rdi, %[rdi]"              \
                     : [r8] "=m"(r8), [r9] "=m"(r9), [rcx] "=m"(rcx), [rsi] "=m"(rsi), [rdi] "=m"(rdi), [cf] "=m"(cf), [zf] "=m"(zf) \
                     : [src] "m"(source), [dst] "m"(destination) : "rax", "rcx", "rsi", "rdi", "r8", "r9", "memory", "cc");    \
    u64 sum = 0; for (int n = 0; n < 256; n++) sum = sum * 31 + destination[n];                                            \
    at = 0; text(#name); field("r8", r8); field("r9", r9); field("rcx", rcx);                                              \
    field("rsi", rsi - (u64)source); field("rdi", rdi - (u64)destination); field("cf", cf); field("zf", zf); field("sum", sum); \
    line[at++] = '\n'; system_call(1, 1, (long)line, at);                                                                  \
  }
CASE(movsq, 200, "rep movsq")
CASE(movsd, 200, "rep movsl")
CASE(movsw, 200, "rep movsw")
CASE(stosw, 200, "mov $0x4142, %%eax\n\trep stosw")
CASE(movsq40, 40, "rep movsq")
CASE(stosw40, 40, "mov $0x4142, %%eax\n\trep stosw")

__attribute__((force_align_arg_pointer)) void entry(void) {
  for (int n = 0; n < 256; n++) source[n] = 0x0101010101010101ul * (u64)(n + 1) ^ (u64)n << 40;
  movsq(); movsd(); movsw(); stosw(); movsq40(); stosw40();
  system_call(60, 0, 0, 0);
  __builtin_unreachable();
}

__asm__(".globl _start\n_start:\n\tcall entry\n");
