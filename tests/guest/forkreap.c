// Fork / exit / reap guest. ROUNDS rounds of CHILDREN children: each child exits at once,
// the parent reaps every child with waitpid, then sleeps PAUSE_MS so a host-side census can run between rounds. Prints one line per round and
// a final line. Exited and reaped processes must become collectable on the host (tests/v2/units/unit-runner-release.mjs).
// gcc -O1 -static -o forkreap forkreap.c
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <sys/wait.h>

int main(int argc, char **argv) {
  int rounds = argc > 1 ? atoi(argv[1]) : 4, children = argc > 2 ? atoi(argv[2]) : 32, pause_ms = argc > 3 ? atoi(argv[3]) : 300;
  pid_t pids[256];
  if (children < 1 || children > 256 || rounds < 1) return 2;
  for (int round = 0; round < rounds; round++) {
    for (int i = 0; i < children; i++) {
      pid_t child = fork();
      if (child == 0) _exit(0);
      if (child < 0) { printf("round %d fork failed\n", round); return 1; }
      pids[i] = child;
    }
    int reaped = 0;
    for (int i = 0; i < children; i++) {
      int status = -1;
      if (waitpid(pids[i], &status, 0) == pids[i] && WIFEXITED(status) && WEXITSTATUS(status) == 0) reaped++;
    }
    printf("round %d reaped %d\n", round, reaped);
    fflush(stdout);
    struct timespec pause = {pause_ms / 1000, (long)(pause_ms % 1000) * 1000000L};
    nanosleep(&pause, NULL);
  }
  printf("forkreap %d x %d ok\n", rounds, children);
  return 0;
}
