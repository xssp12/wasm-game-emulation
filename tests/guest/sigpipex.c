// SIGPIPE: a write to a pipe / stream socket with no reader raises SIGPIPE on
// the writing thread (si_code SI_USER, si_pid the writer) and fails with EPIPE; ignored SIGPIPE and MSG_NOSIGNAL give EPIPE alone; a
// writer blocked on a full pipe gets SIGPIPE + EPIPE when the last reader closes. Deterministic output.
//   gcc -O1 -static -no-pie -pthread -o sigpipex sigpipex.c
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <fcntl.h>
#include <unistd.h>
static volatile int caught, code, frompid;
static void on(int s, siginfo_t *i, void *u) { (void)s; (void)u; caught++; code = i->si_code; frompid = i->si_pid == getpid(); }
static void report(const char *name, long r) { printf("%s r %ld errno %d caught %d code %d self %d\n", name, r, r < 0 ? errno : 0, caught, code, frompid); caught = 0; code = -99; frompid = 0; }
static int closer;
static void *close_later(void *u) { (void)u; usleep(200000); close(closer); return 0; }
int main(void) {
  struct sigaction a; memset(&a, 0, sizeof a); a.sa_sigaction = on; a.sa_flags = SA_SIGINFO; sigaction(SIGPIPE, &a, 0);
  int p[2]; char b[64] = {0};
  pipe(p); close(p[0]); report("pipe-write", write(p[1], b, 8));
  struct iovec v = {b, 8}; report("pipe-writev", writev(p[1], &v, 1)); close(p[1]);
  int s[2]; socketpair(AF_UNIX, SOCK_STREAM, 0, s); close(s[1]);
  report("sock-send", send(s[0], b, 8, 0));
  report("sock-nosignal", send(s[0], b, 8, MSG_NOSIGNAL));
  report("sock-write", write(s[0], b, 8)); close(s[0]);
  signal(SIGPIPE, SIG_IGN); pipe(p); close(p[0]); report("pipe-ignored", write(p[1], b, 8)); close(p[1]);
  sigaction(SIGPIPE, &a, 0);
  pipe(p); static char big[4096];
  fcntl(p[1], F_SETFL, O_NONBLOCK); while (write(p[1], big, sizeof big) > 0) {}
  fcntl(p[1], F_SETFL, 0); closer = p[0];
  pthread_t t; pthread_create(&t, 0, close_later, 0);
  report("pipe-blocked", write(p[1], big, sizeof big));
  pthread_join(t, 0); close(p[1]);
  return 0;
}
