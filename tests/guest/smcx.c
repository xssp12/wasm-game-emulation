/* Cross-thread code-rewrite fixture; Linux x86-64.
 * Build: gcc -O1 -static -no-pie -pthread -o smcx smcx.c
 * No arguments lists cases. One named case per invocation.
 * Only this fixture's anonymous/memfd code page is rewritten.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>

#if !defined(__x86_64__)
#error smcx requires x86-64 Linux
#endif
_Static_assert(ATOMIC_INT_LOCK_FREE==2,"lock-free word atomics required");

enum kind { REWRITE, MPROTECT, ALIAS, CACHE_FLUSH, BRANCH_TARGET };
enum failure { OK, STALE, UNEXPECTED, PROTECTION };
#define MIN_CALLS 1000U
/* Waiting has no time/call-count cutoff: scheduling must not change the
 * verdict. The runner should enforce its usual deadline for a broken runtime
 * that never observes the next value. */
#define ENTRY 3U
#define PATCH 4U
#define TARGET1 32U
#define TARGET2 64U
struct shared {
    atomic_uint go,stop,settled,pause_request,paused,reader_done,writer_done,error;
    enum kind kind;
    unsigned max_value;
    size_t page_size;
    unsigned char *rx,*rw;
    int (*fn)(void);
    unsigned sequence[10],length,stale;
};
static struct shared state;
static void die(const char *s) {
    fprintf(stderr,"smcx setup: %s errno %d\n",s,errno);exit(2);
}
static void spin(void) { __asm__ volatile("pause" ::: "memory"); }
static void serialize_code(void) {
    /* Cross-modifying instruction streams need an executing-CPU serializing
     * instruction. CPUID has no Linux syscall and does not flush a guest page.
     * Do this before EVERY call, including calls between writer publications. */
    unsigned a=0,b,c=0,d;
    __asm__ volatile("cpuid" : "+a"(a),"=b"(b),"+c"(c),"=d"(d) :: "memory");
}
static int stopping(void) { return atomic_load_explicit(&state.stop,memory_order_acquire)!=0; }
static void fail(enum failure e) {
    unsigned expected=OK;
    atomic_compare_exchange_strong_explicit(&state.error,&expected,e,memory_order_acq_rel,memory_order_acquire);
    atomic_store_explicit(&state.stop,1,memory_order_release);
}
static int wait_go(void) {
    while(!atomic_load_explicit(&state.go,memory_order_acquire))spin();
    return !stopping();
}
static int wait_value(atomic_uint *p,unsigned wanted) {
    while(atomic_load_explicit(p,memory_order_acquire)!=wanted) {
        if(stopping())return 0;
        spin();
    }
    return !stopping();
}
static void *reader(void *unused) {
    (void)unused;unsigned largest=0,streak=0;
    if(!wait_go())goto done;
    while(!stopping()) {
        if(atomic_load_explicit(&state.pause_request,memory_order_acquire)) {
            /* This acknowledgement is after the previous generated call has
             * returned. The writer may now safely remove executable access. */
            atomic_store_explicit(&state.paused,1,memory_order_release);
            while(atomic_load_explicit(&state.pause_request,memory_order_acquire) && !stopping())spin();
            atomic_store_explicit(&state.paused,0,memory_order_release);
            if(stopping())break;
        }
        serialize_code();
        unsigned value=(unsigned)state.fn();
        if(value<1 || value>state.max_value) {fail(UNEXPECTED);break;}
        if(value<largest) {state.stale=1;fail(STALE);break;}
        if(value>largest) {
            /* Writer waits for each acknowledgement, so skipping a generation
             * is a failure too; never manufacture an expected sequence. */
            if(value!=largest+1) {fail(UNEXPECTED);break;}
            state.sequence[state.length++]=value;largest=value;streak=0;
        }
        if(streak<MIN_CALLS) {
            streak++;
            if(streak==MIN_CALLS)atomic_store_explicit(&state.settled,largest,memory_order_release);
        }
    }
done:
    atomic_store_explicit(&state.reader_done,1,memory_order_release);return NULL;
}
static uint32_t patch_for(unsigned value) {
    /* jmp starts at +3; its next RIP is +8. Both rel32 targets are in-page. */
    return state.kind==BRANCH_TARGET?(uint32_t)(TARGET2-(ENTRY+5)):value;
}
static void *writer(void *unused) {
    (void)unused;
    if(!wait_go() || !wait_value(&state.settled,1))goto done;
    for(unsigned value=2;value<=state.max_value;value++) {
        if(state.kind==MPROTECT) {
            atomic_store_explicit(&state.pause_request,1,memory_order_release);
            if(!wait_value(&state.paused,1))goto done;
            if(mprotect(state.rw,state.page_size,PROT_READ|PROT_WRITE)) {fail(PROTECTION);goto done;}
        }
        /* The four-byte immediate/displacement is naturally aligned and lies
         * within one cache line. Only that field changes, in one atomic store;
         * the opcode and RET (and branch destination bodies) never change. */
        __atomic_store_n((uint32_t*)(state.rw+PATCH),patch_for(value),__ATOMIC_RELEASE);
        if(state.kind==CACHE_FLUSH)
            __builtin___clear_cache((char*)state.rx+ENTRY,(char*)state.rx+ENTRY+6);
        if(state.kind==MPROTECT) {
            if(mprotect(state.rw,state.page_size,PROT_READ|PROT_EXEC)) {fail(PROTECTION);goto done;}
            atomic_store_explicit(&state.pause_request,0,memory_order_release);
        }
        /* Includes 1,000 actual calls returning the new value. The reader
         * keeps checking for regressions while each generation is current. */
        if(!wait_value(&state.settled,value))goto done;
    }
    atomic_store_explicit(&state.stop,1,memory_order_release);
done:
    atomic_store_explicit(&state.writer_done,1,memory_order_release);return NULL;
}
static void make_code(unsigned char *p,size_t n,enum kind k) {
    memset(p,0xcc,n);
    if(k==BRANCH_TARGET) {
        uint32_t rel=TARGET1-(ENTRY+5);p[ENTRY]=0xe9;memcpy(p+PATCH,&rel,4);
        const unsigned char one[]={0xb8,1,0,0,0,0xc3},two[]={0xb8,2,0,0,0,0xc3};
        memcpy(p+TARGET1,one,sizeof(one));memcpy(p+TARGET2,two,sizeof(two));
    }else {
        const unsigned char one[]={0xb8,1,0,0,0,0xc3};memcpy(p+ENTRY,one,sizeof(one));
    }
}
static void setup(enum kind k) {
    state.kind=k;state.max_value=k==BRANCH_TARGET?2:10;
    long size=sysconf(_SC_PAGESIZE);if(size<128)die("page size");state.page_size=(size_t)size;
    if(k==ALIAS) {
        /* Seed before creating either view, so the test concerns subsequent
         * cross-thread alias stores rather than initial file population. */
        int fd=(int)syscall(SYS_memfd_create,"smcx",MFD_CLOEXEC);if(fd<0)die("memfd_create");
        if(ftruncate(fd,size)){close(fd);die("memfd size");}
        unsigned char *initial=malloc(state.page_size);if(!initial){close(fd);die("code seed");}
        make_code(initial,state.page_size,k);
        ssize_t written=pwrite(fd,initial,state.page_size,0);free(initial);
        if(written!=size){close(fd);die("memfd seed");}
        state.rx=mmap(NULL,state.page_size,PROT_READ|PROT_EXEC,MAP_SHARED,fd,0);
        if(state.rx==MAP_FAILED){close(fd);die("RX alias");}
        state.rw=mmap(NULL,state.page_size,PROT_READ|PROT_WRITE,MAP_SHARED,fd,0);
        if(state.rw==MAP_FAILED){munmap(state.rx,state.page_size);close(fd);die("RW alias");}
        if(close(fd))die("close memfd");
    }else {
        int prot=PROT_READ|PROT_WRITE;if(k!=MPROTECT)prot|=PROT_EXEC;
        state.rx=state.rw=mmap(NULL,state.page_size,prot,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
        if(state.rw==MAP_FAILED)die("code mapping");
        make_code(state.rw,state.page_size,k);
        if(k==MPROTECT && mprotect(state.rw,state.page_size,PROT_READ|PROT_EXEC))die("initial RX");
    }
    if(((uintptr_t)(state.rw+PATCH)&3)!=0)die("patch alignment");
    state.fn=(int(*)(void))(state.rx+ENTRY);
}
static void cleanup(void) {
    if(state.rw!=state.rx && munmap(state.rw,state.page_size))die("RW unmap");
    if(munmap(state.rx,state.page_size))die("RX unmap");
}
int main(int argc,char **argv) {
    static const char *const names[]={"rewrite","rewrite-mprotect","alias","cache-flush","branch-target"};
    if(argc==1){for(unsigned i=0;i<sizeof(names)/sizeof(names[0]);i++)puts(names[i]);return 0;}
    unsigned k;for(k=0;k<sizeof(names)/sizeof(names[0]);k++)if(!strcmp(argv[1],names[k]))break;
    if(argc!=2 || k==sizeof(names)/sizeof(names[0])) {fprintf(stderr,"usage: smcx CASE (no arguments lists cases)\n");return 2;}
    setup((enum kind)k);
    pthread_t a,b;int err=pthread_create(&a,NULL,reader,NULL);
    if(err){cleanup();errno=err;die("reader create");}
    err=pthread_create(&b,NULL,writer,NULL);
    if(err){atomic_store_explicit(&state.stop,1,memory_order_release);atomic_store_explicit(&state.go,1,memory_order_release);pthread_join(a,NULL);cleanup();errno=err;die("writer create");}
    /* Both workers exist before go. The main thread also spins until they are
     * done: pthread_join/futex, clock queries, sleeps and yields must not help
     * an alias become coherent between a patch and its observation. */
    atomic_store_explicit(&state.go,1,memory_order_release);
    while(!atomic_load_explicit(&state.writer_done,memory_order_acquire))spin();
    while(!atomic_load_explicit(&state.reader_done,memory_order_acquire))spin();
    err=pthread_join(b,NULL);if(err){errno=err;die("writer join");}
    err=pthread_join(a,NULL);if(err){errno=err;die("reader join");}
    printf("seen");for(unsigned i=0;i<state.length;i++)printf(" %u",state.sequence[i]);putchar('\n');
    printf("stale %u\n",state.stale);
    unsigned failure=atomic_load_explicit(&state.error,memory_order_acquire);
    if(failure==UNEXPECTED)puts("unexpected 1");
    else if(failure==PROTECTION)puts("mprotect DIFF");
    cleanup();return 0; /* Comparison failures are output, as specified. */
}
