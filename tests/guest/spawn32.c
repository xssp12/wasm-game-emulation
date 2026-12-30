// vfork + exec from a process, then the parent goes on.
// Prints the child statuses and a value computed after each return.
//   gcc -m32 -O1 -static -o spawn32 spawn32.c      (and -m64 for spawn64)
#define _GNU_SOURCE
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
static int deep(int n) { volatile int a[64]; for (int i = 0; i < 64; i++) a[i] = n + i; return n ? deep(n - 1) + a[3] : a[5]; }
int main(void) {
  int total = 0;
  for (int round = 0; round < 3; round++) {
    pid_t pid = vfork();
    if (pid == 0) { execl("/bin/true", "true", (char *)0); _exit(127); }
    int status = 0; waitpid(pid, &status, 0);
    char *argv[] = {"true", 0}; pid_t q; int s2 = 0;
    if (posix_spawn(&q, "/bin/true", 0, 0, argv, environ) == 0) waitpid(q, &s2, 0);
    total += deep(20);
    printf("round %d vfork %d spawn %d deep %d\n", round, status, s2, total);
  }
  return 0;
}
