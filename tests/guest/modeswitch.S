// 32/64-bit switches inside one process: a static 64-bit program far-returns to the
// 32-bit user code segment (0x23), runs code there and far-returns to the 64-bit one (0x33), several times, from straight-line code and from a
// loop. The bytes 48 83 c0 01 run in both modes (ADD RAX, 1 in 64-bit mode; DEC EAX then ADD EAX, 1 in 32-bit mode), so the results show
// which mode ran each part. 32-bit code needs its stack below 4 GiB (ESP is RSP's low half): it uses one in .bss. Prints the accumulator
// and the round count in decimal and exits 0.
//   gcc -nostdlib -static -no-pie -Wa,-mx86-used-note=no -Wl,--build-id=none -o modeswitch modeswitch.S
	.text
	.globl _start
	.code64
_start:
	mov %rsp, saved_rsp(%rip)
	lea stack32_top(%rip), %rsp            // below 4 GiB (a non-PIE static image)
	xor %ebx, %ebx                          // the accumulator, kept in EBX across both modes
	xor %r12d, %r12d                        // round count (64-bit code only)
round:
	mov %rbx, %rax
	.byte 0x48, 0x83, 0xc0, 0x01            // 64-bit: ADD RAX, 1
	imul $3, %rax, %rbx                     // 64-bit: acc = (acc + 1) * 3
	// to 32-bit code: far return to 0x23:to32
	pushq $0x23
	lea to32(%rip), %rax
	push %rax
	lretq
	.code32
to32:
	mov %ebx, %eax
	.byte 0x48, 0x83, 0xc0, 0x01            // 32-bit: DEC EAX; ADD EAX, 1 (no change)
	add $7, %eax                            // 32-bit: acc = acc + 7, wrapping at 2^32
	mov %eax, %ebx
	mov $4, %ecx
inner:                                          // a loop in 32-bit mode
	add %ecx, %ebx
	dec %ecx                                // one-byte DEC (49)
	jnz inner
	// back to 64-bit code: far return to 0x33:back64 (a 32-bit far return pops a 4-byte EIP and CS)
	pushl $0x33
	pushl $back64
	lret
	.code64
back64:
	mov %ebx, %ebx                          // the 32-bit result, zero-extended
	inc %r12
	cmp $5, %r12
	jne round
	mov saved_rsp(%rip), %rsp
	// print "<acc> <rounds>\n"
	lea buffer_end(%rip), %rsi
	movb $10, -1(%rsi)
	dec %rsi
	mov %r12, %rax
	call decimal
	movb $32, -1(%rsi)
	dec %rsi
	mov %rbx, %rax
	call decimal
	lea buffer_end(%rip), %rdx
	sub %rsi, %rdx
	mov $1, %edi
	mov $1, %eax                            // write(1, rsi, rdx)
	syscall
	mov $60, %eax
	xor %edi, %edi
	syscall
// RAX -> decimal digits written backwards ending before RSI; RSI moves to the first digit
decimal:
	mov $10, %rcx
1:	xor %edx, %edx
	div %rcx
	add $48, %dl
	dec %rsi
	mov %dl, (%rsi)
	test %rax, %rax
	jnz 1b
	ret

	.bss
	.align 16
saved_rsp: .quad 0
buffer: .space 64
buffer_end:
	.align 16
	.space 8192
stack32_top:
