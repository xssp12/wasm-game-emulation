// PUSHA and POPA: opcodes 60 and 61, at 32 bits and (with 66) at 16 bits, which 64-bit mode does
// not have. PUSHA stores EAX ECX EDX EBX, the ESP from before it, EBP ESI EDI (the last at the lowest address); POPA loads them back in the
// reverse order and skips the stored ESP. Each case loads every register (ESP and EBP saved in statics first), runs the instruction, and
// prints the eight stored words or the eight registers after, and how far ESP moved. 32-bit only (-m32), freestanding; build as calls32.c.
typedef unsigned u32;
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
static char out[4096]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void hex(u32 v, int digits) { for (int n = 4 * (digits - 1); n >= 0; n -= 4) out[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void flush(void) { sys3(4, 1, (long)out, at); at = 0; }

u32 saved_esp, saved_ebp, esp_before, esp_after;   // named by the assembly: global symbols
u32 image[8];                             // PUSHA: the stored words, lowest address first; POPA: the words it loads, lowest address first
u32 regs[8];                              // the registers after: EAX ECX EDX EBX ESP-moved EBP ESI EDI

#define LOAD "mov %%esp, saved_esp\n\tmov %%ebp, saved_ebp\n\tmov $0x11111111, %%eax\n\tmov $0x22222222, %%ecx\n\tmov $0x33333333, %%edx\n\t" \
             "mov $0x44444444, %%ebx\n\tmov $0x66666666, %%ebp\n\tmov $0x77777777, %%esi\n\tmov $0x88888888, %%edi\n\t"
#define RESTORE "mov saved_ebp, %%ebp\n\tmov saved_esp, %%esp\n\t"
#define CLOBBERS "eax", "ecx", "edx", "ebx", "esi", "edi", "memory", "cc"

// PUSHAD: 32 bytes; copy them out with POPL into memory (EDI first, at the lowest address).
static void pushad(void) {
  __asm__ volatile(LOAD "mov %%esp, esp_before\n\tpushal\n\tmov %%esp, esp_after\n\t"
                   "popl image\n\tpopl image+4\n\tpopl image+8\n\tpopl image+12\n\tpopl image+16\n\tpopl image+20\n\tpopl image+24\n\tpopl image+28\n\t"
                   RESTORE : : : CLOBBERS);
}
// PUSHAW: 16 bytes of 16-bit words; read them as four doublewords.
static void pushaw(void) {
  __asm__ volatile(LOAD "mov %%esp, esp_before\n\tpushaw\n\tmov %%esp, esp_after\n\t"
                   "popl image\n\tpopl image+4\n\tpopl image+8\n\tpopl image+12\n\t" RESTORE : : : CLOBBERS);
}
// POPAD: push the words of image (highest address first, so image[0] ends lowest), then POPA, then store every register.
static void popad(void) {
  __asm__ volatile(LOAD "pushl image+28\n\tpushl image+24\n\tpushl image+20\n\tpushl image+16\n\tpushl image+12\n\tpushl image+8\n\tpushl image+4\n\tpushl image\n\t"
                   "mov %%esp, esp_before\n\tpopal\n\tmov %%esp, esp_after\n\t"
                   "mov %%eax, regs\n\tmov %%ecx, regs+4\n\tmov %%edx, regs+8\n\tmov %%ebx, regs+12\n\tmov %%ebp, regs+20\n\tmov %%esi, regs+24\n\tmov %%edi, regs+28\n\t"
                   RESTORE : : : CLOBBERS);
}
// POPAW: four doublewords (eight 16-bit words) pushed, POPAW loads the low halves of the registers; the upper halves keep LOAD's values.
static void popaw(void) {
  __asm__ volatile(LOAD "pushl image+12\n\tpushl image+8\n\tpushl image+4\n\tpushl image\n\t"
                   "mov %%esp, esp_before\n\tpopaw\n\tmov %%esp, esp_after\n\t"
                   "mov %%eax, regs\n\tmov %%ecx, regs+4\n\tmov %%edx, regs+8\n\tmov %%ebx, regs+12\n\tmov %%ebp, regs+20\n\tmov %%esi, regs+24\n\tmov %%edi, regs+28\n\t"
                   "add $16, %%esp\n\t" RESTORE : : : CLOBBERS);
}

static void words(const char *name, const u32 *w, int count, int esp_index) {
  text(name); text(" moved "); hex(esp_before - esp_after, 8);
  for (int n = 0; n < count; n++) { text(" "); hex(n == esp_index ? w[n] - esp_before : w[n], 8); }   // the stored ESP relative to ESP before
  text("\n");
}

__attribute__((force_align_arg_pointer)) void entry(void) {
  pushad(); words("pushad", image, 8, 3);
  pushaw(); text("pushaw moved "); hex(esp_before - esp_after, 8);
  for (int n = 0; n < 4; n++) { text(" "); hex(n == 1 ? (image[n] & 0xffff) | ((((image[n] >> 16) - esp_before) & 0xffff) << 16) : image[n], 8); }
  text("\n");                                                                // the stored SP (high half of word 1) relative to SP before
  static const u32 loads[8] = {0xa0a0a0a0, 0xa1a1a1a1, 0xa2a2a2a2, 0xdeadbeef, 0xa4a4a4a4, 0xa5a5a5a5, 0xa6a6a6a6, 0xa7a7a7a7};
  for (int n = 0; n < 8; n++) image[n] = loads[n];
  popad(); regs[4] = esp_after - esp_before; words("popad", regs, 8, -1);
  static const u32 loads16[4] = {0xb1b1b0b0, 0xdeadb2b2, 0xb5b5b4b4, 0xb7b7b6b6};
  for (int n = 0; n < 4; n++) image[n] = loads16[n];
  popaw(); regs[4] = esp_after - esp_before; words("popaw", regs, 8, -1);
  flush();
  sys3(1, 0, 0, 0);
  __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tcall entry\n");
