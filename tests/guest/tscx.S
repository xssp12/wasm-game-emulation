// RDTSC and RDTSCP. Each counter read must be above the one
// before, in 64-bit code (RDTSC, RDTSCP) and in 32-bit code (RDTSC after a far return to 0x23). RDTSCP's ECX (the CPU number) varies
// natively and is not printed. In 64-bit code both also clear the upper halves of RAX and RDX (and RDTSCP of RCX): the registers start at
// all ones. Prints "tsc64 ok", "rdtscp ok", "tschi ok", "tsc32 ok" (or "... bad") and exits 0.
//   gcc -nostdlib -static -no-pie -Wa,-mx86-used-note=no -Wl,--build-id=none -o tscx tscx.S
	.text
	.globl _start
	.code64
_start:
	lea stack_top(%rip), %rsp
	mov $0x2b, %eax
	mov %eax, %ds
	mov %eax, %es
	rdtsc
	shl $32, %rdx
	or %rax, %rdx
	mov %rdx, %r12                          // first
	rdtsc
	shl $32, %rdx
	or %rax, %rdx
	cmp %r12, %rdx
	lea ok64(%rip), %rsi
	ja 1f
	lea bad64(%rip), %rsi
1:	call print
	mov %rdx, %r12
	rdtscp
	shl $32, %rdx
	or %rax, %rdx
	cmp %r12, %rdx
	lea okp(%rip), %rsi
	ja 2f
	lea badp(%rip), %rsi
2:	call print
	mov $-1, %rax
	mov $-1, %rdx
	mov $-1, %rcx
	rdtscp
	shr $32, %rax
	shr $32, %rdx
	shr $32, %rcx
	or %rdx, %rax
	or %rcx, %rax
	lea okh(%rip), %rsi
	jz 6f
	lea badh(%rip), %rsi
6:	call print
	pushq $0x23
	pushq $in32
	lretq
	.code32
in32:
	rdtsc
	mov %eax, low1
	mov %edx, high1
	rdtsc
	cmp high1, %edx                         // above: the high word above, or equal with the low word above
	ja 3f
	jb 4f
	cmp low1, %eax
	ja 3f
4:	movl $0, verdict32
	ljmp $0x33, $back64
3:	movl $1, verdict32
	ljmp $0x33, $back64
	.code64
back64:
	lea ok32(%rip), %rsi
	cmpl $1, verdict32(%rip)
	je 5f
	lea bad32(%rip), %rsi
5:	call print
	mov $60, %eax
	xor %edi, %edi
	syscall
// print: the 10-byte line at RSI (RDX kept)
print:	push %rdx
	mov $1, %edi
	mov $10, %edx
	mov $1, %eax
	syscall
	pop %rdx
	ret
	.data
ok64:	.ascii "tsc64 ok \n"
bad64:	.ascii "tsc64 bad\n"
okp:	.ascii "rdtscp ok\n"
badp:	.ascii "rdtscp ba\n"
okh:	.ascii "tschi ok \n"
badh:	.ascii "tschi bad\n"
ok32:	.ascii "tsc32 ok \n"
bad32:	.ascii "tsc32 bad\n"
	.bss
	.align 16
low1:	.long 0
high1:	.long 0
verdict32: .long 0
	.space 4096
stack_top:
