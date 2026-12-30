// Two processes, one shared object mapped after the fork, a handshake whose spin loops make a system call: `aliasy late` is aliasx late with sched_yield() in both spin loops, so the coherence work that happens at
// system calls (polling of holders that are not lowered yet) is what makes progress before the object becomes coherent.
//   gcc -O1 -static -no-pie -o aliasy aliasy.c
#define _GNU_SOURCE
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

#define ROUNDS 1000U
struct cell { atomic_uint value, seen; };

int main(int argc, char **argv) {
  if (argc != 2 || strcmp(argv[1], "late")) { fprintf(stderr, "usage: aliasy late\n"); return 2; }
  int fd = (int)syscall(SYS_memfd_create, "aliasy-late", 0);
  if (fd < 0 || ftruncate(fd, 4096)) return 2;
  pid_t child = fork();
  struct cell *cell = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (cell == MAP_FAILED) return 2;
  if (child == 0) {
    for (unsigned n = 1; n <= ROUNDS; n++) {
      atomic_store_explicit(&cell->value, n, memory_order_release);
      while (atomic_load_explicit(&cell->seen, memory_order_acquire) != n) sched_yield();
    }
    _exit(0);
  }
  unsigned last = 0, order = 1;
  while (last < ROUNDS) {
    unsigned now = atomic_load_explicit(&cell->value, memory_order_acquire);
    if (now == last) { sched_yield(); continue; }
    if (now != last + 1) order = 0;
    last = now;
    atomic_store_explicit(&cell->seen, now, memory_order_release);
  }
  int status = 0;
  waitpid(child, &status, 0);
  printf("late rounds %u in-order %d child %d\n", ROUNDS, order, status);
  return 0;
}
