/* 32-bit Linux #UD classification control. Build:
 * gcc -m32 -O1 -static -no-pie -Wall -Wextra -Werror -o ill32 ill32.c
 * With no argument, list cases. Select op06, op07, op60, op61, or all.
 * The tested instructions are valid in compatibility/32-bit mode. A SIGILL
 * or a refusal by the emulator is a failure, not an expected result.
 */
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#if !defined(__i386__)
#error "ill32 requires an i386 build (-m32)"
#endif

struct captured {
    uint32_t sp_before, sp_after, sp_during;
    uint32_t es_before, es_after, es_stack;
    uint32_t sentinel;
    uint32_t regs[7]; /* eax, ecx, edx, ebx, ebp, esi, edi */
    uint32_t frame[8]; /* pusha: edi, esi, ebp, original esp, ebx, edx, ecx, eax */
};
_Static_assert(offsetof(struct captured, regs) == 28, "assembly GPR layout");
_Static_assert(offsetof(struct captured, frame) == 56, "assembly frame layout");
_Static_assert(sizeof(struct captured) == 88, "assembly capture layout");
/* Assembly owns this state while a case runs; no guest addresses are printed. */
struct captured ill32_capture;
extern void ill32_op06(void);
extern void ill32_op07(void);
extern void ill32_op60(void);
extern void ill32_op61(void);

/* Absolute symbols are intentional: this is a static, non-PIE guest. */
__asm__(
".text\n"
".macro START name\n"
".globl \\name\n"
".type \\name,@function\n"
"\\name:\n"
" pushl %ebp\n pushl %ebx\n pushl %esi\n pushl %edi\n"
" pushl $0x5a17c0de\n"
" movl %esp,ill32_capture\n"
" xorl %eax,%eax\n movw %es,%ax\n"
" movl %eax,ill32_capture+12\n"
".endm\n"
".macro SEED\n"
" movl $0x11223344,%eax\n movl $0x22334455,%ecx\n"
" movl $0x33445566,%edx\n movl $0x44556677,%ebx\n"
" movl $0x55667788,%ebp\n movl $0x66778899,%esi\n"
" movl $0x778899aa,%edi\n"
".endm\n"
".macro SNAP\n"
" movl %eax,ill32_capture+28\n movl %ecx,ill32_capture+32\n"
" movl %edx,ill32_capture+36\n movl %ebx,ill32_capture+40\n"
" movl %ebp,ill32_capture+44\n movl %esi,ill32_capture+48\n"
" movl %edi,ill32_capture+52\n movl %esp,ill32_capture+8\n"
".endm\n"
".macro FINISH name\n"
" movl %esp,ill32_capture+4\n"
" xorl %eax,%eax\n movw %es,%ax\n movl %eax,ill32_capture+16\n"
/* Recover by recorded ESP even if an instruction had an incorrect stack effect. */
" movl ill32_capture,%esp\n"
" movl (%esp),%eax\n movl %eax,ill32_capture+24\n"
" addl $4,%esp\n popl %edi\n popl %esi\n popl %ebx\n popl %ebp\n ret\n"
".size \\name,.-\\name\n"
".endm\n"

"START ill32_op06\n SEED\n"
".globl ill32_instruction_op06\nill32_instruction_op06:\n"
" .byte 0x06\n" /* push es: 4-byte decrement; only low 16 bits are defined */
" SNAP\n movzwl (%esp),%eax\n movl %eax,ill32_capture+20\n"
" addl $4,%esp\n FINISH ill32_op06\n"

"START ill32_op07\n"
" pushl %eax\n" /* ES selector captured by START, zero extended. */
" SEED\n"
".globl ill32_instruction_op07\nill32_instruction_op07:\n"
" .byte 0x07\n" /* pop es: selector unchanged, 4-byte increment */
" SNAP\n FINISH ill32_op07\n"

"START ill32_op60\n SEED\n"
".globl ill32_instruction_op60\nill32_instruction_op60:\n"
" .byte 0x60\n" /* pusha, including original ESP in the middle */
" SNAP\n"
" movl 0(%esp),%eax\n movl %eax,ill32_capture+56\n"
" movl 4(%esp),%eax\n movl %eax,ill32_capture+60\n"
" movl 8(%esp),%eax\n movl %eax,ill32_capture+64\n"
" movl 12(%esp),%eax\n movl %eax,ill32_capture+68\n"
" movl 16(%esp),%eax\n movl %eax,ill32_capture+72\n"
" movl 20(%esp),%eax\n movl %eax,ill32_capture+76\n"
" movl 24(%esp),%eax\n movl %eax,ill32_capture+80\n"
" movl 28(%esp),%eax\n movl %eax,ill32_capture+84\n"
" .byte 0x61\n FINISH ill32_op60\n"

"START ill32_op61\n SEED\n"
" .byte 0x60\n" /* prepare precisely the frame popa must restore */
" movl $0x13579bdf,12(%esp)\n" /* popa must skip the saved ESP slot. */
" movl $0xa1a1a1a1,%eax\n movl $0xb2b2b2b2,%ecx\n"
" movl $0xc3c3c3c3,%edx\n movl $0xd4d4d4d4,%ebx\n"
" movl $0xe5e5e5e5,%ebp\n movl $0xf6f6f6f6,%esi\n"
" movl $0x87878787,%edi\n"
".globl ill32_instruction_op61\nill32_instruction_op61:\n"
" .byte 0x61\n SNAP\n FINISH ill32_op61\n"
);

static int run_case(const char *name)
{
    static const uint32_t regs[7] = {
        0x11223344, 0x22334455, 0x33445566, 0x44556677,
        0x55667788, 0x66778899, 0x778899aa
    };
    uint32_t frame[8] = {
        regs[6], regs[5], regs[4], 0, regs[3], regs[2], regs[1], regs[0]
    };
    int stack_ok, es_ok, regs_ok, value_ok = 1, frame_ok = 1;
    memset(&ill32_capture, 0, sizeof(ill32_capture));
    if (!strcmp(name, "op06")) ill32_op06();
    else if (!strcmp(name, "op07")) ill32_op07();
    else if (!strcmp(name, "op60")) ill32_op60();
    else if (!strcmp(name, "op61")) ill32_op61();
    else return -1;

    stack_ok = ill32_capture.sp_after == ill32_capture.sp_before &&
               ill32_capture.sentinel == 0x5a17c0de;
    es_ok = ill32_capture.es_before == ill32_capture.es_after;
    regs_ok = !memcmp(ill32_capture.regs, regs, sizeof(regs));
    if (!strcmp(name, "op06")) {
        stack_ok &= ill32_capture.sp_during == ill32_capture.sp_before - 4;
        value_ok = ill32_capture.es_stack == ill32_capture.es_before;
    } else if (!strcmp(name, "op60")) {
        stack_ok &= ill32_capture.sp_during == ill32_capture.sp_before - 32;
        frame[3] = ill32_capture.sp_before;
        frame_ok = !memcmp(ill32_capture.frame, frame, sizeof(frame));
    } else {
        stack_ok &= ill32_capture.sp_during == ill32_capture.sp_before;
    }
    if (stack_ok && es_ok && regs_ok && value_ok && frame_ok) {
        printf("%s resumed same\n", name);
        return 0;
    }
    printf("%s resumed DIFF stack=%d es=%d regs=%d value=%d frame=%d\n",
           name, stack_ok, es_ok, regs_ok, value_ok, frame_ok);
    return 1;
}

int main(int argc, char **argv)
{
    static const char *const names[] = {"op06", "op07", "op60", "op61"};
    unsigned i;
    int failed = 0, result;
    setvbuf(stdout, NULL, _IONBF, 0);
    if (argc == 1 || (argc == 2 && !strcmp(argv[1], "list"))) {
        for (i = 0; i < sizeof(names) / sizeof(names[0]); ++i) puts(names[i]);
        return 0;
    }
    if (argc == 2 && !strcmp(argv[1], "all")) {
        for (i = 0; i < sizeof(names) / sizeof(names[0]); ++i)
            failed |= run_case(names[i]);
        return failed;
    }
    if (argc != 2 || (result = run_case(argv[1])) < 0) {
        fputs("usage: ill32 [list|all|op06|op07|op60|op61]\n", stderr);
        return 2;
    }
    return result;
}
