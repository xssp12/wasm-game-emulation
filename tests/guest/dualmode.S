// The same bytes at the same address run as 64-bit and then as 32-bit code inside one process: `shared` is
// 48 83 c0 01 ff e3 (ADD RAX, 1; JMP RBX in 64-bit mode; DEC EAX; ADD EAX, 1; JMP EBX in 32-bit mode). 64-bit code jumps to it with
// EAX = 1 (result 2), then far-returns to it in 32-bit mode with EAX = 1 (result 1). Native prints "64:2 32:1". The emulator keeps one mode per
// address within a process: it ends this run typed (MODE_CONFLICT) at the far return, never running the
// 64-bit unit as 32-bit code. Static, non-PIE, the stack in .bss.
//   gcc -nostdlib -static -no-pie -Wa,-mx86-used-note=no -Wl,--build-id=none -o dualmode dualmode.S
	.text
	.globl _start
	.code64
_start:
	lea stack_top(%rip), %rsp
	mov $0x2b, %eax
	mov %eax, %ds
	mov %eax, %es
	mov $1, %eax
	lea back64(%rip), %rbx
	jmp shared
back64:
	add $48, %al
	mov %al, text + 3
	mov $1, %eax
	mov $back32, %ebx
	pushq $0x23
	pushq $shared
	lretq
shared:
	.byte 0x48, 0x83, 0xc0, 0x01, 0xff, 0xe3
	.code32
back32:
	add $48, %al
	mov %al, text + 8
	ljmp $0x33, $done
	.code64
done:
	mov $1, %edi
	lea text(%rip), %rsi
	mov $10, %edx
	mov $1, %eax
	syscall
	mov $60, %eax
	xor %edi, %edi
	syscall
	.data
text:	.ascii "64:? 32:?\n"
	.bss
	.align 16
	.space 4096
stack_top:
