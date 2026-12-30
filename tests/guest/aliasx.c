// Two views of one shared object: a store through one view is visible through
// the other at once, with no system call in between. `aliasx threads`: one memfd mapped twice in one process; a writer thread stores
// 1..1000 through view A, each time waiting until the reader thread has seen it through view B. `aliasx fork`: a MAP_SHARED anonymous
// page; the child stores 1..1000, the parent acknowledges each through the same page. `aliasx late`: as fork, but a memfd that each
// process maps only AFTER the fork (the second mapping is made while the other process runs). Deterministic output.
//   gcc -O1 -static -no-pie -pthread -o aliasx aliasx.c
#define _GNU_SOURCE
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

#define ROUNDS 1000U
struct cell { atomic_uint value, seen; };
static struct cell *viewA, *viewB;

static void spin(void) { __asm__ volatile("pause" ::: "memory"); }

static void *reader(void *unused) {
  (void)unused;
  unsigned last = 0, order = 1;
  while (last < ROUNDS) {
    unsigned now = atomic_load_explicit(&viewB->value, memory_order_acquire);
    if (now == last) { spin(); continue; }
    if (now != last + 1) order = 0;
    last = now;
    atomic_store_explicit(&viewB->seen, now, memory_order_release);
  }
  return order ? (void *)1 : 0;
}

static int threads(void) {
  int fd = (int)syscall(SYS_memfd_create, "aliasx", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, 4096)) return 2;
  viewA = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  viewB = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (viewA == MAP_FAILED || viewB == MAP_FAILED || viewA == viewB) return 2;
  pthread_t thread;
  pthread_create(&thread, 0, reader, 0);
  for (unsigned n = 1; n <= ROUNDS; n++) {
    atomic_store_explicit(&viewA->value, n, memory_order_release);
    while (atomic_load_explicit(&viewA->seen, memory_order_acquire) != n) spin();
  }
  void *order = 0;
  pthread_join(thread, &order);
  printf("threads rounds %u in-order %d\n", ROUNDS, order != 0);
  return 0;
}

static int forked(void) {
  struct cell *cell = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (cell == MAP_FAILED) return 2;
  memset(cell, 0, sizeof *cell);
  pid_t child = fork();
  if (child == 0) {
    for (unsigned n = 1; n <= ROUNDS; n++) {
      atomic_store_explicit(&cell->value, n, memory_order_release);
      while (atomic_load_explicit(&cell->seen, memory_order_acquire) != n) spin();
    }
    _exit(0);
  }
  unsigned last = 0, order = 1;
  while (last < ROUNDS) {
    unsigned now = atomic_load_explicit(&cell->value, memory_order_acquire);
    if (now == last) { spin(); continue; }
    if (now != last + 1) order = 0;
    last = now;
    atomic_store_explicit(&cell->seen, now, memory_order_release);
  }
  int status = 0;
  waitpid(child, &status, 0);
  printf("fork rounds %u in-order %d child %d\n", ROUNDS, order, status);
  return 0;
}

static int late(void) {
  int fd = (int)syscall(SYS_memfd_create, "aliasx-late", 0);
  if (fd < 0 || ftruncate(fd, 4096)) return 2;
  pid_t child = fork();
  struct cell *cell = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (cell == MAP_FAILED) return 2;
  if (child == 0) {
    for (unsigned n = 1; n <= ROUNDS; n++) {
      atomic_store_explicit(&cell->value, n, memory_order_release);
      while (atomic_load_explicit(&cell->seen, memory_order_acquire) != n) spin();
    }
    _exit(0);
  }
  unsigned last = 0, order = 1;
  while (last < ROUNDS) {
    unsigned now = atomic_load_explicit(&cell->value, memory_order_acquire);
    if (now == last) { spin(); continue; }
    if (now != last + 1) order = 0;
    last = now;
    atomic_store_explicit(&cell->seen, now, memory_order_release);
  }
  int status = 0;
  waitpid(child, &status, 0);
  printf("late rounds %u in-order %d child %d\n", ROUNDS, order, status);
  return 0;
}

int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "threads")) return threads();
  if (argc == 2 && !strcmp(argv[1], "fork")) return forked();
  if (argc == 2 && !strcmp(argv[1], "late")) return late();
  fprintf(stderr, "usage: aliasx threads|fork|late\n");
  return 2;
}
