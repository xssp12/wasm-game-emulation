// AF_UNIX blocking calls: receive and send timeouts of read / write / recv / send / accept / connect, and the wake-ups of blocked calls by another process (accept by a connect, a
// full listener queue by an accept, read by shutdown, poll by shutdown, a large blocking write by a reader). Deterministic output (errno values and
// byte counts only); the expected output is what Linux prints natively in the gVisor oracle's sandbox (unixwait.native.txt).   gcc -O1 -static -no-pie -o unixwait unixwait.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-40s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static const int TYPES[3] = {SOCK_STREAM, SOCK_SEQPACKET, SOCK_DGRAM};
static const char *TN[3] = {"stream", "seqpacket", "dgram"};
static void nap(int ms) { struct timespec t = {ms / 1000, (ms % 1000) * 1000000L}; nanosleep(&t, 0); }
static void timeouts(int fd, int rcv, int snd) { struct timeval r = {0, rcv}, s = {0, snd}; if (rcv) setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &r, sizeof r); if (snd) setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &s, sizeof s); }
static struct sockaddr_un abs_addr(const char *n) { struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX; memcpy(a.sun_path + 1, n, strlen(n)); return a; }
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  char buf[65536]; memset(buf, 'x', sizeof buf);
  for (int t = 0; t < 3; t++) {
    int ty = TYPES[t], sv[2]; printf("== %s\n", TN[t]);
    socketpair(AF_UNIX, ty, 0, sv); timeouts(sv[0], 10000, 10000);
    R("read with SO_RCVTIMEO", read(sv[0], buf, 8)); R("recv with SO_RCVTIMEO", recv(sv[0], buf, 8, 0)); R("recvfrom with SO_RCVTIMEO", recvfrom(sv[0], buf, 8, 0, 0, 0));
    struct timeval neg = {-1, 0}; setsockopt(sv[0], SOL_SOCKET, SO_RCVTIMEO, &neg, sizeof neg); R("read with a negative timeout", read(sv[0], buf, 8));
    timeouts(sv[0], 10000, 10000);
    R("data before the timeout", (send(sv[1], "abc", 3, 0), read(sv[0], buf, 8)));
    long total = 0; int err = 0; for (int i = 0; i < 200; i++) { long r = write(sv[0], buf, 8192); if (r < 0) { err = errno; break; } total += r; }
    printf("fill with SO_SNDTIMEO: errno %d, %s\n", err, total > 0 && total < 200 * 8192 ? "stopped" : "no stop");
    R("send with SO_SNDTIMEO when full", send(sv[0], buf, 8192, 0));
    close(sv[0]); close(sv[1]);
    if (ty != SOCK_DGRAM) {
      int l = socket(AF_UNIX, ty, 0); struct sockaddr_un a = abs_addr(t ? "w1s-wait-seq" : "w1s-wait-str"); bind(l, (struct sockaddr *)&a, sizeof a); listen(l, 0);
      timeouts(l, 10000, 0); R("accept with SO_RCVTIMEO", accept(l, 0, 0));
      int c1 = socket(AF_UNIX, ty, 0); R("connect (queue has room)", connect(c1, (struct sockaddr *)&a, sizeof a));
      int c2 = socket(AF_UNIX, ty, 0); timeouts(c2, 0, 10000); R("connect to a full queue with SO_SNDTIMEO", connect(c2, (struct sockaddr *)&a, sizeof a));
      pid_t pid = fork();
      if (pid == 0) { nap(150); int s = accept(l, 0, 0); nap(1500); _exit(s >= 0 ? 0 : 1); }
      int c3 = socket(AF_UNIX, ty, 0); R("blocking connect woken by an accept", connect(c3, (struct sockaddr *)&a, sizeof a)); printf("  child still running (the wake was the accept, not its exit) %d\n", waitpid(pid, 0, WNOHANG) == 0); int st; waitpid(pid, &st, 0); printf("  child %d\n", WEXITSTATUS(st));
      close(l); close(c1); close(c2); close(c3);
      // blocking accept woken by a connect
      int l2 = socket(AF_UNIX, ty, 0); struct sockaddr_un b = abs_addr(t ? "w1s-wait-seq2" : "w1s-wait-str2"); bind(l2, (struct sockaddr *)&b, sizeof b); listen(l2, 1);
      pid = fork();
      if (pid == 0) { nap(150); int c = socket(AF_UNIX, ty, 0); int ok = connect(c, (struct sockaddr *)&b, sizeof b) == 0; nap(1500); _exit(ok ? 0 : 1); }
      R("blocking accept woken by a connect", accept(l2, 0, 0) >= 0); printf("  child still running %d\n", waitpid(pid, 0, WNOHANG) == 0); waitpid(pid, &st, 0); printf("  child %d\n", WEXITSTATUS(st));
      // accept4 on a closed-from-another-process listener is not tested (it is a race)
      close(l2);
    }
    // blocking read woken by the peer's shutdown / close
    pid_t pid;
    if (ty != SOCK_DGRAM) {   // a datagram socket has no end of file: its reader is not woken by the peer's shutdown
      socketpair(AF_UNIX, ty, 0, sv);
      pid = fork();
      if (pid == 0) { nap(150); shutdown(sv[1], SHUT_WR); nap(1500); _exit(0); }
      R("blocking read woken by shutdown(SHUT_WR)", read(sv[0], buf, 8)); printf("  child still running %d\n", waitpid(pid, 0, WNOHANG) == 0); { int st; waitpid(pid, &st, 0); }
      close(sv[0]); close(sv[1]);
    }
    socketpair(AF_UNIX, ty, 0, sv);
    pid = fork();
    if (pid == 0) { nap(150); shutdown(sv[0], SHUT_RDWR); nap(1500); _exit(0); }
    { struct pollfd p = {sv[0], 0, 0}; R("poll(events=0) woken by shutdown", poll(&p, 1, 5000) * 100 + (p.revents == POLLHUP)); }
    printf("  child still running %d\n", waitpid(pid, 0, WNOHANG) == 0); { int st; waitpid(pid, &st, 0); }
    close(sv[0]); close(sv[1]);
    socketpair(AF_UNIX, ty, 0, sv);
    pid = fork();
    if (pid == 0) { nap(150); shutdown(sv[1], SHUT_WR); nap(1500); _exit(0); }
    { struct pollfd p = {sv[0], POLLRDHUP, 0}; int r = poll(&p, 1, ty == SOCK_DGRAM ? 400 : 5000); R("poll(POLLRDHUP) woken by the peer's SHUT_WR", r * 100 + (p.revents == POLLRDHUP)); }
    printf("  child still running %d\n", waitpid(pid, 0, WNOHANG) == 0); { int st; waitpid(pid, &st, 0); }
    close(sv[0]); close(sv[1]);
    if (ty == SOCK_STREAM) {   // MSG_WAITALL: wait for the whole request; a timeout, an end of file or a non-blocking call reports what there is
      socketpair(AF_UNIX, ty, 0, sv);
      pid = fork();
      if (pid == 0) { send(sv[1], "01234", 5, 0); nap(150); send(sv[1], "56789", 5, 0); _exit(0); }
      R("recv MSG_WAITALL gathers two sends", recv(sv[0], buf, 10, MSG_WAITALL)); { int st; waitpid(pid, &st, 0); }
      send(sv[1], "abcde", 5, 0); timeouts(sv[0], 50000, 0);
      R("recv MSG_WAITALL with a timeout", recv(sv[0], buf, 10, MSG_WAITALL)); R("then nothing left, timeout", recv(sv[0], buf, 10, MSG_WAITALL));
      send(sv[1], "abcde", 5, 0); shutdown(sv[1], SHUT_WR);
      R("recv MSG_WAITALL then end of file", recv(sv[0], buf, 10, MSG_WAITALL));
      send(sv[0], "x", 1, 0); R("recv MSG_WAITALL | MSG_DONTWAIT, short", (send(sv[1], "", 0, 0), recv(sv[0], buf, 10, MSG_WAITALL | MSG_DONTWAIT)));
      close(sv[0]); close(sv[1]);
    }
    // a blocked reader is woken by data from another process
    socketpair(AF_UNIX, ty, 0, sv);
    pid = fork();
    if (pid == 0) { nap(150); send(sv[1], "wake", 4, 0); _exit(0); }
    R("blocking read woken by data", read(sv[0], buf, 8)); { int st; waitpid(pid, &st, 0); }
    close(sv[0]); close(sv[1]);
  }
  printf("== a blocking stream write larger than the buffer\n");
  { int sv[2]; socketpair(AF_UNIX, SOCK_STREAM, 0, sv); pid_t pid = fork();
    if (pid == 0) { long got = 0; for (;;) { long r = read(sv[1], buf, sizeof buf); if (r <= 0) break; got += r; if (got >= 3000000) break; } _exit(got == 3000000 ? 0 : 1); }
    static char big[3000000]; R("write 3000000 bytes", write(sv[0], big, sizeof big)); int st; waitpid(pid, &st, 0); printf("  reader %d\n", WEXITSTATUS(st)); close(sv[0]); close(sv[1]); }
  printf("== a sender blocked on a full buffer is woken when the buffer is a quarter full (unix_write_space), not by the first receive\n");
  { int sv[2]; socketpair(AF_UNIX, SOCK_SEQPACKET, 0, sv); fcntl(sv[0], F_SETFL, O_NONBLOCK); int n = 0; while (send(sv[0], buf, 20000, 0) > 0) n++; fcntl(sv[0], F_SETFL, 0);
    pid_t pid = fork(); if (pid == 0) { nap(150); for (int i = 0; i < 9; i++) recv(sv[1], buf, sizeof buf, 0); _exit(0); }
    R("blocked sender woken by receives", send(sv[0], buf, 20000, 0)); int st; waitpid(pid, &st, 0); }
  return 0;
}
