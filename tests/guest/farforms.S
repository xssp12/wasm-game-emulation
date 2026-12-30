// Far transfers between the 64-bit (0x33) and 32-bit (0x23) user code segments of one process, one form per
// step: far RET (lretq; the 4-byte frame in both modes; with an immediate in both modes), far JMP (direct in 32-bit code; indirect m16:32
// in both modes; m16:64 with REX.W; through the RPL-0 selector 0x20), far CALL (direct and indirect m16:32 from 32-bit code, indirect
// m16:32 and m16:64 from 64-bit code) and IRET (iretq; iretd in both modes) with arithmetic flags in the frame. After each step a probe
// records which mode runs (b8 01 00 00 00 48 83 c0 01 leaves 2 in EAX in 64-bit mode, 1 in 32-bit mode), the CS register, the stack
// depth below the stack top (a pop of the wrong width shows) and the arithmetic flags. Static, non-PIE, the stack in .bss (32-bit code
// needs addresses below 4 GiB). A 64-bit Linux process starts with DS = ES = 0, and 32-bit code faults on any data access through a null
// DS, so the program first loads 0x2b into DS and ES (as WoW64 does), by MOV in 64-bit code; 32-bit code reloads DS by POP and ES by MOV.
// Prints one line per step: <step> mode=<1|2> cs=<hex> depth=<hex> flags=<hex>, then the selectors ds es ss, and exits 0.
//   gcc -nostdlib -static -no-pie -Wa,-mx86-used-note=no -Wl,--build-id=none -o farforms farforms.S
#define STEPS 22
	// the flags first (the probe's own arithmetic changes them), then the mode, CS and the depth
	.macro PROBE n, bits
	pushf
	.if \bits == 64
	pop %rax
	.else
	pop %eax
	.endif
	and $0x8d5, %eax
	mov %eax, results + 16 * \n + 12
	mov $1, %eax
	.byte 0x48, 0x83, 0xc0, 0x01
	mov %eax, results + 16 * \n
	mov %cs, %eax
	mov %eax, results + 16 * \n + 4
	mov $stack_top, %eax
	sub %esp, %eax
	mov %eax, results + 16 * \n + 8
	.endm

	.text
	.globl _start
	.code64
_start:
	mov %rsp, saved_rsp(%rip)
	lea stack_top(%rip), %rsp
	mov $0x2b, %eax
	mov %eax, %ds
	mov %eax, %es
	mov $1, %eax
	add $0, %eax                            // the arithmetic flags clear (1 + 0: no carry, odd parity, nonzero; POPF would end the
	                                        // block where the emulator's capture has no rule for it)
	PROBE 0, 64
	// 1: lretq (8-byte RIP and CS) to 32-bit code
	pushq $0x23
	pushq $s1
	lretq
	.code32
s1:	pushl $0x2b
	pop %ds                                 // 1f: POP DS (32-bit mode only)
	mov $0x2b, %eax
	mov %eax, %es
	PROBE 1, 32
	// 2: lret (4-byte EIP and CS) to 64-bit code
	pushl $0x33
	pushl $s2
	lret
	.code64
s2:	PROBE 2, 64
	// 3: far RET without REX.W in 64-bit mode (cb: a 4-byte EIP and CS)
	sub $8, %rsp
	movl $s3, (%rsp)
	movl $0x23, 4(%rsp)
	.byte 0xcb
	.code32
s3:	PROBE 3, 32
	// 4: ljmp ptr16:32 (ea, 32-bit mode only)
	ljmp $0x33, $s4
	.code64
s4:	PROBE 4, 64
	// 5: ljmp m16:32 (ff /5) in 64-bit mode
	ljmpl *ptr5(%rip)
	.code32
s5:	PROBE 5, 32
	// 6: ljmp m16:32 (ff /5) in 32-bit mode
	ljmpl *ptr6
	.code64
s6:	PROBE 6, 64
	// 7: ljmp m16:64 (REX.W ff /5) in 64-bit mode
	rex.w ljmp *ptr7(%rip)
	.code32
s7:	PROBE 7, 32
	// 8, 9: lcall ptr16:32 (9a) to 64-bit code, which returns with a 4-byte far RET (cb)
	lcall $0x33, $f8
	PROBE 9, 32
	// 10, 11: lcall m16:32 (ff /3) in 32-bit mode, returned by cb
	lcalll *ptr10
	PROBE 11, 32
	// 12: iret in 32-bit mode (iretd: EIP, CS, EFLAGS) to 64-bit code, with CF, PF and SF set in the frame
	pushl $0x85
	pushl $0x33
	pushl $s12
	iret
	.code64
s12:	PROBE 12, 64
	// 13, 14: lcall m16:32 (ff /3) in 64-bit mode (a 4-byte CS and EIP pushed), returned by a 32-bit lret
	lcalll *ptr13(%rip)
	PROBE 14, 64
	// 15, 16: lcall m16:64 (REX.W ff /3) in 64-bit mode (an 8-byte CS and RIP pushed); 32-bit code has no 8-byte far RET, so the
	// target drops the frame itself and comes back by a far JMP
	rex.w lcall *ptr15(%rip)
s16:	PROBE 16, 64
	// 17: iretq to 32-bit code (RIP, CS, RFLAGS, RSP, SS), with CF, ZF, SF and OF set in the frame
	mov %rsp, %rax
	pushq $0x2b
	push %rax
	pushq $0x8c1
	pushq $0x23
	pushq $s17
	iretq
	.code32
s17:	PROBE 17, 32
	// 18: lret $8 to 64-bit code (EIP, CS, then 8 more bytes released)
	pushl $0
	pushl $0
	pushl $0x33
	pushl $s18
	lret $8
	.code64
s18:	PROBE 18, 64
	// 19: iretd in 64-bit mode (cf: 4-byte EIP, CS, EFLAGS, ESP, SS), with ZF and PF set in the frame
	mov %esp, %ecx
	lea -20(%rsp), %rsp
	movl $s19, (%rsp)
	movl $0x23, 4(%rsp)
	movl $0x44, 8(%rsp)
	movl %ecx, 12(%rsp)
	movl $0x2b, 16(%rsp)
	.byte 0xcf
	.code32
s19:	PROBE 19, 32
	ljmp $0x33, $s20a
	.code64
	// 20: lretq $16 to 32-bit code (RIP, CS, then 16 more bytes released)
s20a:	pushq $0
	pushq $0
	pushq $0x23
	pushq $s20
	lretq $16
	.code32
s20:	PROBE 20, 32
	ljmp $0x33, $s21a
	.code64
	// 21: ljmp m16:32 through the RPL-0 selector 0x20 (a far JMP may name RPL 0; CS becomes 0x23)
s21a:	ljmpl *ptr21(%rip)
	.code32
s21:	PROBE 21, 32
	ljmp $0x33, $done
	.code64
done:	mov saved_rsp(%rip), %rsp
	call report
	lea line(%rip), %rdi
	lea name_ds(%rip), %rsi
	call text
	mov %ds, %eax
	call hex
	lea name_es(%rip), %rsi
	call text
	mov %es, %eax
	call hex
	lea name_ss(%rip), %rsi
	call text
	mov %ss, %eax
	call hex
	movb $10, (%rdi)
	inc %rdi
	lea line(%rip), %rsi
	mov %rdi, %rdx
	sub %rsi, %rdx
	mov $1, %edi
	mov $1, %eax
	syscall
	mov $60, %eax
	xor %edi, %edi
	syscall

	// far CALL targets
	.code64
f8:	PROBE 8, 64
	.byte 0xcb                              // 4-byte far RET: the EIP and CS the 32-bit lcall pushed
f10:	PROBE 10, 64
	.byte 0xcb
	.code32
f13:	PROBE 13, 32
	lret                                    // the 4-byte frame the 64-bit lcall m16:32 pushed
f15:	PROBE 15, 32
	add $16, %esp                           // the 8-byte RIP and CS the REX.W lcall pushed
	ljmp $0x33, $s16

	// report: one line per step from the results table (64-bit code)
	.code64
report:
	xor %r12d, %r12d
1:	lea line(%rip), %rdi
	mov %r12, %rax
	call decimal
	lea results(%rip), %rbx
	mov %r12, %rax
	shl $4, %rax
	add %rax, %rbx
	lea name_mode(%rip), %rsi
	call text
	mov (%rbx), %eax
	call decimal
	lea name_cs(%rip), %rsi
	call text
	mov 4(%rbx), %eax
	call hex
	lea name_depth(%rip), %rsi
	call text
	mov 8(%rbx), %eax
	call hex
	lea name_flags(%rip), %rsi
	call text
	mov 12(%rbx), %eax
	call hex
	movb $10, (%rdi)
	inc %rdi
	lea line(%rip), %rsi
	mov %rdi, %rdx
	sub %rsi, %rdx
	mov $1, %edi
	mov $1, %eax
	syscall
	inc %r12
	cmp $STEPS, %r12
	jne 1b
	ret
// text: the NUL-terminated string at RSI to RDI; RDI moves past it
text:	movb (%rsi), %al
	test %al, %al
	jz 2f
	mov %al, (%rdi)
	inc %rsi
	inc %rdi
	jmp text
2:	ret
// decimal: RAX (unsigned) to RDI; RDI moves past it
decimal:
	lea digits_end(%rip), %rsi
	mov $10, %rcx
3:	xor %edx, %edx
	div %rcx
	add $48, %dl
	dec %rsi
	mov %dl, (%rsi)
	test %rax, %rax
	jnz 3b
	jmp copy
// hex: EAX to RDI; RDI moves past it
hex:	lea digits_end(%rip), %rsi
	mov %eax, %eax
4:	mov %eax, %edx
	and $15, %edx
	lea hexdigits(%rip), %rcx
	movb (%rcx,%rdx), %dl
	dec %rsi
	mov %dl, (%rsi)
	shr $4, %eax
	jnz 4b
copy:	lea digits_end(%rip), %rcx
5:	cmp %rcx, %rsi
	je 6f
	movb (%rsi), %al
	mov %al, (%rdi)
	inc %rsi
	inc %rdi
	jmp 5b
6:	ret

	.data
	.align 8
ptr5:	.long s5
	.word 0x23
	.align 8
ptr6:	.long s6
	.word 0x33
	.align 8
ptr7:	.quad s7
	.word 0x23
	.align 8
ptr10:	.long f10
	.word 0x33
	.align 8
ptr13:	.long f13
	.word 0x23
	.align 8
ptr15:	.quad f15
	.word 0x23
	.align 8
ptr21:	.long s21
	.word 0x20
name_ds:	.asciz "ds="
name_es:	.asciz " es="
name_ss:	.asciz " ss="
name_mode:	.asciz " mode="
name_cs:	.asciz " cs="
name_depth:	.asciz " depth="
name_flags:	.asciz " flags="
hexdigits:	.ascii "0123456789abcdef"

	.bss
	.align 16
saved_rsp:	.quad 0
results:	.space 16 * STEPS
line:	.space 128
digits:	.space 32
digits_end:
	.align 16
	.space 16384
stack_top:
