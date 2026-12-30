// Threads: T worker threads (clone with CLONE_THREAD) each run a mixing loop over shared words that nobody writes
// during the run, and add 1 to a shared counter with a locked add after every round. Meanwhile the main thread maps, touches and
// unmaps memory M times: each unmap is a permission decrease, which the kernel may only apply with every running worker stopped, so the
// workers are stopped and resumed many times in the middle of their units. Joins wait on the child-TID futex (CLONE_CHILD_CLEARTID).
// Every round also runs each locked form: XCHG as a spinlock around a plain counter, LOCK XADD
// (old values summed), LOCK SUB, AND, OR, XOR, BTR, NEG, INC and DEC, and LOCK ADD at 8, 16 and 32 bits.
// Every printed value is independent of the interleaving, so the output is compared with the native run like the other guests.
//   threads [ROUNDS [T [M]]]   (default 2000 rounds, 4 threads, 200 unmaps; T at most 8)
typedef unsigned long u64;

static long system_call(long number, long first, long second, long third) {
  long result;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third) : "rcx", "r11", "memory");
  return result;
}
static long system_call6(long number, long first, long second, long third, long fourth, long fifth, long sixth) {
  long result;
  register long r10 __asm__("r10") = fourth, r8 __asm__("r8") = fifth, r9 __asm__("r9") = sixth;
  __asm__ volatile("syscall" : "=a"(result) : "0"(number), "D"(first), "S"(second), "d"(third), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
  return result;
}

#define MAX_THREADS 8
static u64 stacks[MAX_THREADS][8192] __attribute__((aligned(16)));
static volatile int child_tid[MAX_THREADS];
static u64 results[MAX_THREADS];
static u64 shared_words[4096];
static volatile u64 counter;
static volatile int go;
static u64 rounds = 2000;
static volatile int lock_word;
static u64 locked_count, tickets, ticket_sum[MAX_THREADS], down = 1000000000, and_word = ~0ul, or_word, xor_word, btr_word = ~0ul;
static u64 neg_word[MAX_THREADS], incdec, slot = 5, slot_sum[MAX_THREADS], slot_put[MAX_THREADS];
static unsigned char c8;
static unsigned short c16;
static unsigned int c32;

static void locked_forms(long index) {
  int one = 1;
  while (1) { int old; __asm__ volatile("xchgl %0, %1" : "=r"(old), "+m"(lock_word) : "0"(one) : "memory"); if (!old) break; }   // XCHG: implied lock
  locked_count++;
  __atomic_store_n(&lock_word, 0, __ATOMIC_RELEASE);
  u64 old = 1;
  __asm__ volatile("lock xaddq %0, %1" : "+r"(old), "+m"(tickets) :: "memory", "cc");
  ticket_sum[index] += old;
  __asm__ volatile("lock subq %1, %0" : "+m"(down) : "r"(3ul) : "memory", "cc");
  __asm__ volatile("lock orq %1, %0" : "+m"(or_word) : "r"(1ul << (index + 8)) : "memory", "cc");
  __asm__ volatile("lock xorq %1, %0" : "+m"(xor_word) : "r"(1ul << index) : "memory", "cc");
  __asm__ volatile("lock negq %0\n\tlock negq %0" : "+m"(neg_word[index]) :: "memory", "cc");
  __asm__ volatile("lock incq %0\n\tlock decq %0" : "+m"(incdec) :: "memory", "cc");
  u64 mine = (u64)index * 1000003 + slot_put[index] + 1;                       // XCHG conserves values: what comes back plus what is left = what went in
  slot_put[index] += mine;
  __asm__ volatile("xchgq %0, %1" : "+r"(mine), "+m"(slot) :: "memory");
  slot_sum[index] += mine;
  __asm__ volatile("lock addb $1, %0\n\tlock addw $1, %1\n\tlock addl $1, %2" : "+m"(c8), "+m"(c16), "+m"(c32) :: "memory", "cc");
}


static void worker(long index) {
  while (!__atomic_load_n(&go, __ATOMIC_ACQUIRE)) {}
  u64 h = 0x9e3779b97f4a7c15ul * (u64)(index + 1);
  for (u64 r = 0; r < rounds; r++) {
    for (unsigned n = 0; n < 1024; n++) {
      u64 x = shared_words[(n * 13 + (unsigned)index) & 4095] ^ (h >> 29);
      x *= 0xbf58476d1ce4e5b9ul;
      h = (h << 7 | h >> 57) + x;
    }
    __atomic_fetch_add(&counter, 1, __ATOMIC_SEQ_CST);
    locked_forms(index);
  }
  __asm__ volatile("lock negq %0" : "+m"(neg_word[index]) :: "memory", "cc");    // an odd number of NEGs in all: the word ends negated
  __asm__ volatile("lock andq %1, %0" : "+m"(and_word) : "r"(~(1ul << index)) : "memory", "cc");
  __asm__ volatile("lock btrq %1, %0" : "+m"(btr_word) : "r"((u64)index + 16) : "memory", "cc");
  results[index] = h;
}

// clone(flags, stack, parent_tid, child_tid, tls): the child calls fn(arg) on its own stack, then exits the thread.
static long spawn(void (*fn)(long), long arg, void *stack_top, volatile int *ctid) {
  const long flags = 0x100 | 0x200 | 0x400 | 0x800 | 0x10000 | 0x40000 | 0x200000;   // VM FS FILES SIGHAND THREAD SYSVSEM CHILD_CLEARTID
  long result;
  register long r10 __asm__("r10") = (long)ctid, r8 __asm__("r8") = 0, r12 __asm__("r12") = (long)fn, r13 __asm__("r13") = arg;
  __asm__ volatile("syscall\n\ttest %%rax, %%rax\n\tjnz 1f\n\tmov %%r13, %%rdi\n\tcall *%%r12\n\tmov $60, %%eax\n\txor %%edi, %%edi\n\tsyscall\n1:\n"
                   : "=a"(result) : "0"(56), "D"(flags), "S"(stack_top), "d"(0), "r"(r10), "r"(r8), "r"(r12), "r"(r13) : "rcx", "r11", "memory");
  return result;
}

static char line[64];
static void print(const char *label, u64 value) {
  int at = 0;
  while (*label) line[at++] = *label++;
  line[at++] = ' ';
  for (int n = 60; n >= 0; n -= 4) line[at++] = "0123456789abcdef"[(value >> n) & 15];
  line[at++] = '\n';
  system_call(1, 1, (long)line, at);
}
static u64 number(const char *c) { u64 v = 0; for (; *c; c++) v = v * 10 + (u64)(*c - '0'); return v; }

__attribute__((force_align_arg_pointer)) void entry(long argc, char **argv) {
  u64 threads = 4, unmaps = 200;
  if (argc > 1) rounds = number(argv[1]);
  if (argc > 2) threads = number(argv[2]);
  if (argc > 3) unmaps = number(argv[3]);
  if (threads > MAX_THREADS) threads = MAX_THREADS;
  for (u64 t = 0; t < MAX_THREADS; t++) neg_word[t] = 0x123456789ul * (t + 1);
  u64 h = 0x243f6a8885a308d3ul;
  for (unsigned n = 0; n < 4096; n++) shared_words[n] = h = h * 6364136223846793005ul + 1442695040888963407ul;
  u64 started = 0;
  for (u64 t = 0; t < threads; t++) {
    child_tid[t] = -1;
    if (spawn(worker, (long)t, &stacks[t][8192], &child_tid[t]) > 0) started++; else child_tid[t] = 0;
  }
  __atomic_store_n(&go, 1, __ATOMIC_RELEASE);
  u64 unmapped = 0;
  for (u64 n = 0; n < unmaps; n++) {
    long page = system_call6(9, 0, 4 * 4096, 3, 0x22, -1, 0);                  // mmap RW, private anonymous
    if (page < 0) continue;
    for (int k = 0; k < 4; k++) ((volatile u64 *)page)[512 * k] = n;
    if (system_call(11, page, 4 * 4096, 0) == 0) unmapped++;                    // munmap: a decrease
  }
  for (u64 t = 0; t < threads; t++) {
    int value;
    while ((value = child_tid[t]) != 0) system_call6(202, (long)&child_tid[t], 0, value, 0, 0, 0);   // FUTEX_WAIT until the exit clears it
  }
  print("started", started);
  for (u64 t = 0; t < threads; t++) print("thread", results[t]);
  print("counter", counter);
  u64 sum = 0; for (u64 t = 0; t < threads; t++) sum += ticket_sum[t];
  print("xchg-locked", locked_count); print("xadd-tickets", tickets); print("xadd-old-sum", sum); print("sub", down);
  print("and", and_word); print("or", or_word); print("xor", xor_word); print("btr", btr_word);
  u64 negs = 0; for (u64 t = 0; t < threads; t++) negs |= neg_word[t];
  print("neg", negs);
  u64 back = slot, put = 5; for (u64 t = 0; t < threads; t++) { back += slot_sum[t]; put += slot_put[t]; }
  print("xchg-conserved", back == put); print("xchg-put", put); print("incdec", incdec); print("add8", c8); print("add16", c16); print("add32", c32);
  print("unmapped", unmapped);
  system_call(231, 0, 0, 0);                                                   // exit_group
  __builtin_unreachable();
}

// The kernel enters _start with RSP pointing at argc, then argv.
__asm__(".globl _start\n_start:\n\tmov (%rsp), %rdi\n\tlea 8(%rsp), %rsi\n\tcall entry\n");
