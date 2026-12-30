// Faults of far transfers and segment loads, and a fault in 32-bit code of a 64-bit process. Each case faults
// once; the SA_SIGINFO handler (on an alternate stack) copies the signal, si_code, si_addr and the context's RIP, CS, error code and trap
// number, records its own CS, and resumes at the case's recovery code. Cases: a far RET to the data selector 0x2b, to the null selector,
// to the RPL-0 selector 0x20 (RPL < CPL); a far RET whose stack is on an unmapped page; a far JMP to 0x2b; a MOV of the kernel data selector
// 0x18 to DS and of the null selector to SS; a load from page 0 in 32-bit code, whose handler sees CS 0x23 and returns into 32-bit code (the
// recovery there records the mode it runs in); a far RET to 0x2b from 32-bit code. Static, non-PIE (32-bit code needs addresses below 4 GiB).
// Prints one line per case: <case> signal code addr err trap rip-fault cs handler-cs [mode], and exits 0.
//   gcc -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static -no-pie -fno-pie -fno-asynchronous-unwind-tables
//       -Wa,-mx86-used-note=no -Wl,--build-id=none -o farfault farfault.c
typedef unsigned long u64;

static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static long system_call4(long number, long first, long second, long third, long fourth) {
  long result;
  register long r10 __asm__("r10") = fourth;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third), "r"(r10) : "rcx", "r11", "memory");
  return result;
}

struct kernel_sigaction { void (*handler)(int, void *, void *); u64 flags; void (*restorer)(void); u64 mask; };
extern void restore_rt(void);
__asm__(".text\n.globl restore_rt\nrestore_rt:\n\tmov $15, %eax\n\tsyscall\n");

// The cases (64-bit entry points called from C) and the labels the handler reads. `recover` restores the stack the case saved and returns
// to C; `recover32` runs in 32-bit mode after a sigreturn into 32-bit code, records the mode probe and far-jumps to `recover`.
extern void case_ret2b(void), case_retnull(void), case_ret20(void), case_retstack(void), case_jmp2b(void), case_movds(void),
  case_movss(void), case_load32(void), case_ret32(void);
extern char fault_ret2b[], fault_retnull[], fault_ret20[], fault_retstack[], fault_jmp2b[], fault_movds[], fault_movss[], fault_load32[],
  fault_ret32[], recover[], recover32[];
volatile u64 saved_rsp, resume_at, mode_after;
__asm__(
  ".text\n.code64\n"
  ".globl case_ret2b\ncase_ret2b:\n\tmov %rsp, saved_rsp\n\tpushq $0x2b\n\tpushq $recover\n.globl fault_ret2b\nfault_ret2b:\n\tlretq\n"
  ".globl case_retnull\ncase_retnull:\n\tmov %rsp, saved_rsp\n\tpushq $0\n\tpushq $recover\n.globl fault_retnull\nfault_retnull:\n\tlretq\n"
  ".globl case_ret20\ncase_ret20:\n\tmov %rsp, saved_rsp\n\tpushq $0x20\n\tpushq $recover\n.globl fault_ret20\nfault_ret20:\n\tlretq\n"
  ".globl case_retstack\ncase_retstack:\n\tmov %rsp, saved_rsp\n\tmov $0x10000, %esp\n.globl fault_retstack\nfault_retstack:\n\tlretq\n"
  ".globl case_jmp2b\ncase_jmp2b:\n\tmov %rsp, saved_rsp\n.globl fault_jmp2b\nfault_jmp2b:\n\tljmpl *jmp2b_ptr(%rip)\n"
  ".globl case_movds\ncase_movds:\n\tmov %rsp, saved_rsp\n\tmov $0x18, %eax\n.globl fault_movds\nfault_movds:\n\tmov %eax, %ds\n\tret\n"
  ".globl case_movss\ncase_movss:\n\tmov %rsp, saved_rsp\n\txor %eax, %eax\n.globl fault_movss\nfault_movss:\n\tmov %eax, %ss\n\tret\n"
  ".globl case_load32\ncase_load32:\n\tmov %rsp, saved_rsp\n\tlea stack32_top, %rsp\n\tpushq $0x23\n\tpushq $load32\n\tlretq\n"
  ".globl case_ret32\ncase_ret32:\n\tmov %rsp, saved_rsp\n\tlea stack32_top, %rsp\n\tpushq $0x23\n\tpushq $ret32\n\tlretq\n"
  ".globl recover\nrecover:\n\tmov saved_rsp, %rsp\n\tret\n"
  ".code32\n"
  "load32:\n\tmov $0x5a5a5a5a, %ecx\n.globl fault_load32\nfault_load32:\n\tmov 0, %eax\n\tljmp $0x33, $recover\n"   /* never reached (UD2 here would end the block where the emulator has no rule) */
  "ret32:\n\tpushl $0x2b\n\tpushl $recover32\n.globl fault_ret32\nfault_ret32:\n\tlret\n"
  ".globl recover32\nrecover32:\n\tmov $1, %eax\n\t.byte 0x48, 0x83, 0xc0, 0x01\n\tmov %eax, mode_after\n\tljmp $0x33, $recover\n"
  ".code64\n"
  ".data\n.align 8\njmp2b_ptr:\n\t.long recover\n\t.word 0x2b\n"
  ".bss\n.align 16\n\t.space 8192\nstack32_top:\n"
  ".text\n");

static volatile u64 got_signal, got_code, got_addr, got_rip, got_cs, got_err, got_trap, handler_cs;
static void handler(int signal, void *info, void *context) {
  u64 *gregs = (u64 *)((char *)context + 40);          // uc_flags, uc_link, uc_stack (24 bytes), then uc_mcontext.gregs
  got_signal = (u64)signal;
  got_code = *(int *)((char *)info + 8);               // si_code
  got_addr = *(u64 *)((char *)info + 16);              // si_addr
  got_rip = gregs[16]; got_cs = gregs[18] & 0xffff; got_err = gregs[19]; got_trap = gregs[20];
  unsigned short cs; __asm__ volatile("mov %%cs, %0" : "=r"(cs)); handler_cs = cs;
  gregs[16] = resume_at;
}

static char line[256];
static int at;
static void text(const char *s) { while (*s) line[at++] = *s++; }
static void hex(u64 v) { int n = 60; while (n > 0 && !((v >> n) & 15)) n -= 4; for (; n >= 0; n -= 4) line[at++] = "0123456789abcdef"[(v >> n) & 15]; }
static void field(const char *name, u64 v) { text(" "); text(name); text("="); hex(v); }

static void run(const char *name, void (*body)(void), const char *fault, char *resume) {
  got_signal = got_code = got_addr = got_rip = got_cs = got_err = got_trap = handler_cs = 0; mode_after = 0;
  resume_at = (u64)resume;
  body();
  at = 0;
  text(name);
  field("signal", got_signal); field("code", got_code); field("addr", got_addr); field("err", got_err); field("trap", got_trap);
  field("rip-fault", got_rip - (u64)fault); field("cs", got_cs); field("handler-cs", handler_cs);
  if (resume == recover32) field("mode", mode_after);
  line[at++] = '\n';
  system_call(1, 1, (long)line, at);
}

static char altstack[65536] __attribute__((aligned(16)));
__attribute__((force_align_arg_pointer)) void entry(void) {
  struct { void *sp; int flags; int pad; u64 size; } stack = {altstack, 0, 0, sizeof altstack};
  system_call(131, (long)&stack, 0, 0);                                                 // sigaltstack
  struct kernel_sigaction action = {handler, 4 | 0x04000000 | 0x08000000, restore_rt, 0};   // SA_SIGINFO | SA_RESTORER | SA_ONSTACK
  system_call4(13, 11, (long)&action, 0, 8);                                            // rt_sigaction(SIGSEGV)
  __asm__ volatile("mov $0x2b, %%eax\n\tmov %%eax, %%ds\n\tmov %%eax, %%es" ::: "rax");   // 32-bit code needs a data segment in DS and ES
  run("ret2b", case_ret2b, fault_ret2b, recover);
  run("retnull", case_retnull, fault_retnull, recover);
  run("ret20", case_ret20, fault_ret20, recover);
  run("retstack", case_retstack, fault_retstack, recover);
  run("jmp2b", case_jmp2b, fault_jmp2b, recover);
  run("movds", case_movds, fault_movds, recover);
  run("movss", case_movss, fault_movss, recover);
  run("load32", case_load32, fault_load32, recover32);
  run("ret32", case_ret32, fault_ret32, recover32);
  system_call(60, 0, 0, 0);
}
__asm__(".text\n.globl _start\n_start:\n\tcall entry\n");
