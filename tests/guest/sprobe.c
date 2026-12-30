// sampler probe: an instruction in a SYSCALL boundary unit, then getpid.   sprobe N  (0 vmovdqu ymm, 1 ldmxcsr, 2 vmovdqu xmm, 3 none;
// with a kill of itself and a handler that returns: 4 ldmxcsr 0x3f80, 5 vmovdqu xmm, 6 vmovdqu ymm, 7 nothing;
// 8 ldmxcsr 0x3f80 then getpid, no signal)
typedef unsigned long u64;
static long sc(long n){long r;__asm__ volatile("syscall":"=a"(r):"0"(n):"rcx","r11","memory");return r;}
typedef u64 y256[4] __attribute__((aligned(32)));
static y256 Y={1,2,3,4}; static unsigned M=0x1f80, R=0x3f80;
struct ksa { void (*h)(int); unsigned long f; void (*r)(void); unsigned long m; };
extern void rt(void); __asm__(".globl rt\nrt:\n\tmov $15, %eax\n\tsyscall\n");
static void handler(int s){(void)s;}
__attribute__((force_align_arg_pointer)) void entry(long argc,char**argv){
  int n=argc>1?argv[1][0]-'0':3;
  long pid=sc(39);
  if(n>=4){struct ksa a={handler,0x04000000ul,rt,0};long r;register long r10 __asm__("r10")=8;__asm__ volatile("syscall":"=a"(r):"0"(13L),"D"(10L),"S"(&a),"d"(0L),"r"(r10):"rcx","r11","memory");}
  for(int i=0;i<200;i++){
    if(n==4)__asm__ volatile("ldmxcsr %0\n\tmov $62,%%eax\n\tmov %1,%%rdi\n\tmov $10,%%esi\n\tsyscall\n\tldmxcsr %2"::"m"(R),"r"(pid),"m"(M):"rax","rdi","rsi","rcx","r11","memory");
    else if(n==5)__asm__ volatile("vmovdqu %0,%%xmm0\n\tmov $62,%%eax\n\tmov %1,%%rdi\n\tmov $10,%%esi\n\tsyscall"::"m"(Y),"r"(pid):"rax","rdi","rsi","rcx","r11","xmm0","memory");
    else if(n==6)__asm__ volatile("vmovdqu %0,%%ymm0\n\tmov $62,%%eax\n\tmov %1,%%rdi\n\tmov $10,%%esi\n\tsyscall"::"m"(Y),"r"(pid):"rax","rdi","rsi","rcx","r11","xmm0","memory");
    else if(n==8)__asm__ volatile("ldmxcsr %0\n\tmov $39,%%eax\n\tsyscall\n\tldmxcsr %1"::"m"(R),"m"(M):"rax","rcx","r11","memory");
    else if(n==7)__asm__ volatile("mov $62,%%eax\n\tmov %0,%%rdi\n\tmov $10,%%esi\n\tsyscall"::"r"(pid):"rax","rdi","rsi","rcx","r11","memory");
    else
    if(n==0)__asm__ volatile("vmovdqu %0,%%ymm0\n\tmov $39,%%eax\n\tsyscall"::"m"(Y):"rax","rcx","r11","xmm0","memory");
    else if(n==1)__asm__ volatile("ldmxcsr %0\n\tmov $39,%%eax\n\tsyscall"::"m"(M):"rax","rcx","r11","memory");
    else if(n==2)__asm__ volatile("vmovdqu %0,%%xmm0\n\tmov $39,%%eax\n\tsyscall"::"m"(Y):"rax","rcx","r11","xmm0","memory");
    else sc(39);
  }
  static const char ok[]="ok\n"; long r;__asm__ volatile("syscall":"=a"(r):"0"(1L),"D"(1L),"S"(ok),"d"(3L):"rcx","r11","memory");
  sc(60); __builtin_unreachable();
}
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
