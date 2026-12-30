/* Linux x86-64 SIGILL oracle fixture. Build:
 * gcc -O1 -static -no-pie -o illfault illfault.c
 * No arguments lists cases. Each invocation runs exactly one case.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/ucontext.h>
#include <sys/wait.h>
#include <unistd.h>

#if !defined(__x86_64__)
#error illfault requires x86-64 Linux
#endif
#define REG_MAGIC 0x13579bdf2468ace0
#define STR1(x) #x
#define STR(x) STR1(x)
#define HIGH_CODE 0x7e0000000000UL
#define SEGV_PAGE 0x23456000UL

/* The C ABI's callee-saved r12 is restored after each resumed instruction.
 * r12 holds the same sentinel immediately before every intentional fault. */
#define ILL_FN(name,bytes) \
    extern void name(void); \
    extern const unsigned char name##_pc[]; \
    __asm__(".text\n.balign 16\n.globl " #name "\n.type " #name ",@function\n" \
        #name ":\npush %r12\nmovabs $" STR(REG_MAGIC) ",%r12\n" \
        ".globl " #name "_pc\n" #name "_pc:\n.byte " bytes "\n" \
        "pop %r12\nret\n.size " #name ",.-" #name "\n");
ILL_FN(il_ud2,"0x0f,0x0b")
ILL_FN(il_66_ud2,"0x66,0x0f,0x0b")
ILL_FN(il_rex_ud2,"0x48,0x0f,0x0b")
ILL_FN(il_ud1,"0x0f,0xb9,0xc0")
ILL_FN(il_ud0,"0x0f,0xff,0xc0")
ILL_FN(il_op06,"0x06")
ILL_FN(il_opd6,"0xd6")
ILL_FN(il_op60,"0x60")
extern void il_segv(void);
extern const unsigned char il_segv_pc[];
__asm__(".text\n.balign 16\n.globl il_segv\n.type il_segv,@function\n"
        "il_segv:\npush %r12\nmovabs $" STR(REG_MAGIC) ",%r12\n"
        "mov $" STR(SEGV_PAGE) ",%eax\n"
        ".globl il_segv_pc\nil_segv_pc:\n.byte 0x8b,0x00\n"
        "pop %r12\nret\n.size il_segv,.-il_segv\n");

struct test {const char *name;void (*fn)(void);const unsigned char *pc;unsigned len;};
static const struct test forms[]={
    {"ud2",il_ud2,il_ud2_pc,2},
    {"ud2-66",il_66_ud2,il_66_ud2_pc,3},
    {"ud2-rex",il_rex_ud2,il_rex_ud2_pc,3},
    {"ud1",il_ud1,il_ud1_pc,3},
    {"ud0",il_ud0,il_ud0_pc,3},
    {"op06",il_op06,il_op06_pc,1},
    {"opd6",il_opd6,il_opd6_pc,1},
    {"op60",il_op60,il_op60_pc,1}
};
static const char *active_name;
static uintptr_t active_pc;
static unsigned active_len;
static volatile sig_atomic_t ill_count,segv_count,kill_count;
static volatile sig_atomic_t sender_mode;
static pid_t self_pid;
static uid_t self_uid;

/* Handler output uses only stack storage, scalar arithmetic and write(2). */
struct line {char text[640];size_t n;};
static void add(struct line *l,const char *s) {
    while(*s && l->n<sizeof(l->text)) l->text[l->n++]=*s++;
}
static void number(struct line *l,unsigned long x,int base) {
    char digits[32];size_t n=0;
    do {digits[n++]="0123456789abcdef"[x%(unsigned)base];x/=(unsigned)base;}while(x);
    while(n && l->n<sizeof(l->text))l->text[l->n++]=digits[--n];
}
static void signed_number(struct line *l,long x) {
    if(x<0){add(l,"-");number(l,0-(unsigned long)x,10);}
    else {add(l,"+");number(l,(unsigned long)x,10);}
}
static void decimal(struct line *l,const char *key,unsigned long x) {add(l,key);number(l,x,10);}
static void hex(struct line *l,const char *key,unsigned long x) {add(l,key);number(l,x,16);}
static void emit(struct line *l) {
    add(l,"\n");size_t off=0;
    while(off<l->n){ssize_t n=write(STDOUT_FILENO,l->text+off,l->n-off);if(n<0&&errno==EINTR)continue;if(n<=0)_exit(2);off+=(size_t)n;}
}
static void handler(int signo,siginfo_t *si,void *context) {
    int saved_errno=errno;
    ucontext_t *uc=context;greg_t *g=uc->uc_mcontext.gregs;
    struct line l={{0},0};
    if(signo==SIGILL && sender_mode) {
        add(&l,"kill");decimal(&l," sig ",signo);decimal(&l," code ",(unsigned long)si->si_code);
        decimal(&l," pid_self ",si->si_pid==self_pid);decimal(&l," uid_self ",si->si_uid==self_uid);
        emit(&l);kill_count++;errno=saved_errno;return;
    }
    if(signo==SIGSEGV) {
        add(&l,"segv");decimal(&l," sig ",signo);decimal(&l," code ",(unsigned long)si->si_code);
        hex(&l," addr 0x",(uintptr_t)si->si_addr);add(&l," rip ");
        signed_number(&l,(long)((uintptr_t)g[REG_RIP]-(uintptr_t)il_segv_pc));
    } else {
        add(&l,active_name);decimal(&l," sig ",signo);decimal(&l," code ",(unsigned long)si->si_code);
        add(&l," addr ");signed_number(&l,(long)((uintptr_t)si->si_addr-active_pc));
        add(&l," rip ");signed_number(&l,(long)((uintptr_t)g[REG_RIP]-active_pc));
    }
    decimal(&l," trap ",(unsigned long)g[REG_TRAPNO]);decimal(&l," err ",(unsigned long)g[REG_ERR]);
    decimal(&l," rf ",((unsigned long)g[REG_EFL]>>16)&1);
    hex(&l," seg 0x",(unsigned long)g[REG_CSGSFS]);hex(&l," cr2 0x",(unsigned long)g[REG_CR2]);
    hex(&l," r12 0x",(unsigned long)g[REG_R12]);emit(&l);
    if(signo==SIGSEGV) {
        if((uintptr_t)g[REG_RIP]!=(uintptr_t)il_segv_pc || (uintptr_t)si->si_addr!=SEGV_PAGE)_exit(3);
        g[REG_RIP]=(greg_t)((uintptr_t)il_segv_pc+2);segv_count++;
    } else {
        /* Report the actual frame above, then resume at the known instruction
         * end so a wrong si_addr/trap/err remains a visible regression. */
        g[REG_RIP]=(greg_t)(active_pc+active_len);ill_count++;
    }
    errno=saved_errno;
}
static void die(const char *what) {fprintf(stderr,"illfault setup: %s errno %d\n",what,errno);exit(2);}
static void install_handler(int sig,int flags) {
    struct sigaction a;memset(&a,0,sizeof(a));a.sa_sigaction=handler;a.sa_flags=SA_SIGINFO|flags;
    sigemptyset(&a.sa_mask);if(sigaction(sig,&a,NULL))die("sigaction");
}
static void disposition(int sig,void (*fn)(int)) {
    struct sigaction a;memset(&a,0,sizeof(a));a.sa_handler=fn;sigemptyset(&a.sa_mask);
    if(sigaction(sig,&a,NULL))die("signal disposition");
}
static void unmask_ill(void) {
    sigset_t mask;sigemptyset(&mask);sigaddset(&mask,SIGILL);
    if(sigprocmask(SIG_UNBLOCK,&mask,NULL))die("unblock SIGILL");
}
static void select_form(const struct test *t,const char *label) {
    active_name=label?label:t->name;active_pc=(uintptr_t)t->pc;active_len=t->len;
}
static void invoke(const struct test *t,const char *label) {
    select_form(t,label);sig_atomic_t before=ill_count;t->fn();
    printf("%s resumed %d\n",active_name,ill_count-before==1);
}
static void high_case(void) {
    const unsigned char bytes[]={
        0x41,0x54,                            /* push r12 */
        0x49,0xbc,0xe0,0xac,0x68,0x24,0xdf,0x9b,0x57,0x13, /* movabs magic,r12 */
        0x0f,0x0b,                            /* UD2 at +12 */
        0x41,0x5c,0xc3                        /* pop r12; ret */
    };
    void *p=mmap((void*)HIGH_CODE,4096,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS|MAP_FIXED_NOREPLACE,-1,0);
    if(p==MAP_FAILED || p!=(void*)HIGH_CODE)die("high code mapping");
    memcpy(p,bytes,sizeof(bytes));if(mprotect(p,4096,PROT_READ|PROT_EXEC))die("high code protection");
    struct test t={"high",(void(*)(void))p,(const unsigned char*)p+12,2};invoke(&t,NULL);
    if(munmap(p,4096))die("high code unmap");
}
static void after_segv(void) {
    void *p=mmap((void*)SEGV_PAGE,4096,PROT_NONE,MAP_PRIVATE|MAP_ANONYMOUS|MAP_FIXED_NOREPLACE,-1,0);
    if(p==MAP_FAILED || p!=(void*)SEGV_PAGE)die("segv page");
    sigset_t m;sigemptyset(&m);sigaddset(&m,SIGSEGV);if(sigprocmask(SIG_UNBLOCK,&m,NULL))die("unblock SIGSEGV");
    install_handler(SIGSEGV,0);il_segv();printf("segv resumed %d\n",segv_count==1);
    invoke(&forms[0],"after-segv");if(munmap(p,4096))die("segv unmap");
}
static void cleanup_core_dir(const char *path) {
    DIR *d=opendir(path);if(!d)die("core directory cleanup");struct dirent *e;
    while((e=readdir(d))) {
        if(!strcmp(e->d_name,".")||!strcmp(e->d_name,".."))continue;
        if(unlinkat(dirfd(d),e->d_name,0))die("remove owned core file");
    }
    if(closedir(d)||rmdir(path))die("remove core directory");
}
static void fatal_case(const char *name) {
    /* Keep relative core_pattern files in a private owned directory. Do not
     * change RLIMIT_CORE, dumpability, core_pattern or the core status bit. */
    char temp[]="/tmp/illfault-XXXXXX";if(!mkdtemp(temp))die("core directory");
    pid_t pid=fork();if(pid<0){rmdir(temp);die("fork");}
    if(!pid) {
        if(chdir(temp))_exit(2);
        unmask_ill();disposition(SIGILL,SIG_DFL);select_form(&forms[0],name);
        if(!strcmp(name,"blocked")) {
            sigset_t m;sigemptyset(&m);sigaddset(&m,SIGILL);if(sigprocmask(SIG_BLOCK,&m,NULL))_exit(2);
        } else if(!strcmp(name,"ignored"))disposition(SIGILL,SIG_IGN);
        else if(!strcmp(name,"reset")) {
            install_handler(SIGILL,SA_RESETHAND);invoke(&forms[0],"reset-first");select_form(&forms[0],"reset-second");
        }
        il_ud2();_exit(100); /* A valid return is a visible failing status. */
    }
    int status;pid_t w;do{w=waitpid(pid,&status,0);}while(w<0&&errno==EINTR);
    if(w<0){cleanup_core_dir(temp);die("waitpid");}
    printf("%s signaled %d termsig %d core %d\n",name,!!WIFSIGNALED(status),WIFSIGNALED(status)?WTERMSIG(status):0,!!WCOREDUMP(status));
    if(WIFEXITED(status))printf("%s unexpected-exit %d\n",name,WEXITSTATUS(status));
    cleanup_core_dir(temp);
}
int main(int argc,char **argv) {
    static const char *extra[]={"high","after-segv","default","blocked","ignored","reset","kill"};
    if(argc==1){for(size_t i=0;i<sizeof(forms)/sizeof(forms[0]);i++)puts(forms[i].name);for(size_t i=0;i<sizeof(extra)/sizeof(extra[0]);i++)puts(extra[i]);return 0;}
    if(argc!=2){fprintf(stderr,"usage: illfault CASE\n");return 2;}
    setvbuf(stdout,NULL,_IONBF,0);self_pid=getpid();self_uid=getuid();unmask_ill();
    for(size_t i=0;i<sizeof(forms)/sizeof(forms[0]);i++)if(!strcmp(argv[1],forms[i].name)){install_handler(SIGILL,0);invoke(&forms[i],NULL);return 0;}
    if(!strcmp(argv[1],"default")||!strcmp(argv[1],"blocked")||!strcmp(argv[1],"ignored")||!strcmp(argv[1],"reset")){fatal_case(argv[1]);return 0;}
    install_handler(SIGILL,0);
    if(!strcmp(argv[1],"high"))high_case();
    else if(!strcmp(argv[1],"after-segv"))after_segv();
    else if(!strcmp(argv[1],"kill")) {
        sender_mode=1;if(kill(self_pid,SIGILL))die("kill self");printf("kill returned %d\n",kill_count==1);
    }else{fprintf(stderr,"usage: illfault CASE (no arguments lists cases)\n");return 2;}
    return 0;
}
