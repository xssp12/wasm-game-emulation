/* threads that call into the kernel without pause while the main thread ends the process with exit_group.
 * A thread the kernel stops between leaving its unit for a SYSCALL and submitting the call must end as a killed thread.
 * Build: gcc -O1 -static -pthread -o runend runend.c      runend [THREADS]   deterministic stdout */
#define _GNU_SOURCE
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static volatile int started;
static void *caller(void *arg) {
  (void)arg; __atomic_add_fetch(&started, 1, __ATOMIC_SEQ_CST);
  for (;;) syscall(SYS_getppid);
  return 0;
}
int main(int argc, char **argv) {
  int n = argc > 1 ? atoi(argv[1]) : 6;
  pthread_t t;
  for (int i = 0; i < n; i++) pthread_create(&t, 0, caller, 0);
  while (__atomic_load_n(&started, __ATOMIC_SEQ_CST) < n) sched_yield();
  struct timespec d = {0, 20 * 1000000L}; nanosleep(&d, 0);
  printf("runend %d ok\n", n); fflush(stdout);
  syscall(SYS_exit_group, 0);
  return 1;
}
