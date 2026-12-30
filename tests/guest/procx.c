// /proc for a process: /proc/self and /proc/PID cmdline, comm (and PR_SET_NAME),
// status (Name, State, Tgid, Pid, PPid, TracerPid, Uid, Threads), stat (pid, comm, state, ppid), maps (the code, [stack]), the stat of
// /proc/self/status, a write open refused, readlink /proc/self/exe, execve("/proc/self/exe"). Every line is a yes / no against
// values the program computes itself, so the output is the same natively and on the emulator. Deterministic output.
//   gcc -O1 -static -no-pie -pthread -o procx procx.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
static char buf[65536];
static long slurp(const char *path) { int fd = open(path, O_RDONLY); if (fd < 0) return -errno; long n = 0, r; while ((r = read(fd, buf + n, sizeof buf - 1 - n)) > 0) n += r; close(fd); buf[n] = 0; return n; }
static long field(const char *name) { char *at = strstr(buf, name); return at ? strtol(at + strlen(name), 0, 10) : -1; }
static volatile int stop;
static void *spin(void *u) { (void)u; while (!stop) usleep(1000); return 0; }
int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "child")) { printf("exec child ok %d\n", argc == 2); return 0; }
  long n = slurp("/proc/self/cmdline");
  long expect = 0; for (int k = 0; k < argc; k++) expect += strlen(argv[k]) + 1;
  printf("cmdline %d\n", n == expect && !memcmp(buf, argv[0], strlen(argv[0]) + 1));
  const char *base = strrchr(argv[0], '/') ? strrchr(argv[0], '/') + 1 : argv[0]; char want[32]; snprintf(want, sizeof want, "%.15s\n", base);
  slurp("/proc/self/comm"); printf("comm %d\n", !strcmp(buf, want));
  prctl(PR_SET_NAME, "renamed"); slurp("/proc/self/comm"); printf("comm renamed %d\n", !strcmp(buf, "renamed\n"));
  slurp("/proc/self/status");
  printf("status name %d state %d\n", !strncmp(buf, "Name:\trenamed\n", 14), strstr(buf, "\nState:\tR") != 0 || strstr(buf, "\nState:\tS") != 0);
  printf("status tgid %d pid %d ppid %d tracer %d\n", field("\nTgid:\t") == getpid(), field("\nPid:\t") == getpid(), field("\nPPid:\t") == getppid(), field("\nTracerPid:\t") == 0);
  char uid[64]; snprintf(uid, sizeof uid, "\nUid:\t%d\t%d\t%d\t%d\n", getuid(), geteuid(), getuid(), getuid()); printf("status uid %d threads1 %d\n", strstr(buf, uid) != 0, field("\nThreads:\t") == 1);
  pthread_t t; pthread_create(&t, 0, spin, 0); usleep(20000); slurp("/proc/self/status"); printf("status threads2 %d\n", field("\nThreads:\t") == 2); stop = 1; pthread_join(t, 0);
  slurp("/proc/self/stat"); int pid = -1, ppid = -1; char state = 0, comm[64] = {0};
  sscanf(buf, "%d (%63[^)]) %c %d", &pid, comm, &state, &ppid); printf("stat pid %d comm %d state %d ppid %d\n", pid == getpid(), !strcmp(comm, "renamed"), state == 'R' || state == 'S', ppid == getppid());
  slurp("/proc/self/maps"); char line[512]; int code = 0, stack = 0; unsigned long self = (unsigned long)(void *)main, local = (unsigned long)&n;
  for (char *at = buf; *at; ) { char *end = strchr(at, '\n'); size_t len = end ? (size_t)(end - at) : strlen(at); if (len >= sizeof line) len = sizeof line - 1; memcpy(line, at, len); line[len] = 0;
    unsigned long lo, hi; char perms[8]; if (sscanf(line, "%lx-%lx %7s", &lo, &hi, perms) == 3) {
      if (self >= lo && self < hi && perms[2] == 'x' && strstr(line, base)) code = 1;
      if (local >= lo && local < hi && strstr(line, "[stack]")) stack = 1; }
    if (!end) break; at = end + 1; }
  printf("maps code %d stack %d\n", code, stack);
  struct stat st; int r = stat("/proc/self/status", &st); printf("stat-file %d reg %d mode %o\n", r == 0, S_ISREG(st.st_mode), st.st_mode & 0777);
  int w = open("/proc/self/status", O_WRONLY); printf("write-open %d errno %d\n", w, w < 0 ? errno : 0);
  char link[PATH_MAX] = {0}, real[PATH_MAX] = {0}; readlink("/proc/self/exe", link, sizeof link - 1); realpath(argv[0], real); printf("exe link %d\n", !strcmp(link, real));
  char path[64]; snprintf(path, sizeof path, "/proc/%d/status", getppid()); slurp(path); printf("parent status %d\n", field("\nPid:\t") == getppid());
  fflush(stdout); pid_t c = fork(); if (c == 0) { execl("/proc/self/exe", "procx", "child", (char *)0); printf("exec failed errno %d\n", errno); _exit(1); }
  int status = 0; waitpid(c, &status, 0); printf("exec status %d\n", status);
  return 0;
}
