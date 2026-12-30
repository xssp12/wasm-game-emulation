// AF_UNIX shutdown, close, readiness (poll masks), end of file and reset, sendto on connected sockets. Deterministic output;
// the expected output is what Linux prints natively in the gVisor oracle's sandbox (unixshut.native.txt).   gcc -O1 -static -no-pie -o unixshut unixshut.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-34s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static const int TYPES[3] = {SOCK_STREAM, SOCK_SEQPACKET, SOCK_DGRAM};
static const char *TN[3] = {"stream", "seqpacket", "dgram"};
#define EV (POLLIN | POLLOUT | POLLRDHUP | POLLPRI)
static void pl(const char *name, int fd) { struct pollfd p = {fd, EV, 0}; int r = poll(&p, 1, 0); printf("%-34s poll=%d rev=%s%s%s%s%s%s\n", name, r, p.revents & POLLIN ? "IN " : "", p.revents & POLLOUT ? "OUT " : "", p.revents & POLLRDHUP ? "RDHUP " : "", p.revents & POLLHUP ? "HUP " : "", p.revents & POLLERR ? "ERR " : "", p.revents & POLLPRI ? "PRI " : ""); }
static void pl0(const char *name, int fd) { struct pollfd p = {fd, 0, 0}; int r = poll(&p, 1, 0); printf("%-34s poll0=%d rev=%s%s\n", name, r, p.revents & POLLHUP ? "HUP " : "", p.revents & POLLERR ? "ERR " : ""); }
static int pair(int ty, int *sv) { int r = socketpair(AF_UNIX, ty, 0, sv); fcntl(sv[0], F_SETFL, O_NONBLOCK); fcntl(sv[1], F_SETFL, O_NONBLOCK); return r; }
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  char buf[64];
  for (int t = 0; t < 3; t++) {
    int ty = TYPES[t]; int sv[2];
    printf("== %s\n", TN[t]);
    pair(ty, sv); pl("fresh a", sv[0]); pl("fresh b", sv[1]);
    { int u = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0); pl("unconnected", u); pl0("unconnected events=0", u); }
    // shutdown(SHUT_WR) of a
    write(sv[0], "abc", 3);
    R("shutdown a WR", shutdown(sv[0], SHUT_WR)); pl("a after WR", sv[0]); pl("b after a WR", sv[1]);
    R("a write after WR", send(sv[0], "x", 1, MSG_NOSIGNAL)); R("b reads queued", recv(sv[1], buf, 64, 0)); R("b read after drain", recv(sv[1], buf, 64, 0));
    R("b writes", send(sv[1], "yz", 2, 0)); R("a reads", recv(sv[0], buf, 64, 0)); pl("a after read", sv[0]); pl("b after read", sv[1]);
    close(sv[0]); close(sv[1]);
    // shutdown(SHUT_RD) of a
    pair(ty, sv); write(sv[1], "abc", 3);
    R("shutdown a RD", shutdown(sv[0], SHUT_RD)); pl("a after RD", sv[0]); pl("b after a RD", sv[1]);
    R("a reads queued after RD", recv(sv[0], buf, 64, 0)); R("a read after drain RD", recv(sv[0], buf, 64, 0));
    R("b write after a RD", send(sv[1], "x", 1, MSG_NOSIGNAL)); R("a still writes", send(sv[0], "x", 1, 0)); R("b reads", recv(sv[1], buf, 64, 0));
    close(sv[0]); close(sv[1]);
    // both
    pair(ty, sv); write(sv[0], "abc", 3);
    R("shutdown a RDWR", shutdown(sv[0], SHUT_RDWR)); pl("a after RDWR", sv[0]); pl0("a events=0 after RDWR", sv[0]); pl("b after a RDWR", sv[1]); pl0("b events=0", sv[1]);
    R("b reads queued", recv(sv[1], buf, 64, 0)); R("b then", recv(sv[1], buf, 64, 0)); R("a shutdown twice", shutdown(sv[0], SHUT_RDWR)); R("shutdown bad how", shutdown(sv[0], 3));
    close(sv[0]); close(sv[1]);
    // close of the peer
    pair(ty, sv); R("close a", close(sv[0])); pl("b after peer close", sv[1]); pl0("b events=0", sv[1]); R("b read", recv(sv[1], buf, 64, 0)); R("b write", send(sv[1], "x", 1, MSG_NOSIGNAL));
    R("so_error b", ({ int v = -1; socklen_t l = sizeof v; getsockopt(sv[1], SOL_SOCKET, SO_ERROR, &v, &l); v; })); close(sv[1]);
    // close of the peer with data of ours unread
    pair(ty, sv); write(sv[1], "unread", 6); close(sv[0]); R("b read after peer closed unread", recv(sv[1], buf, 64, 0)); R("b read again", recv(sv[1], buf, 64, 0)); close(sv[1]);
    pair(ty, sv); write(sv[0], "unread", 6); close(sv[1]); R("a read (peer closed, data of ours queued at peer)", recv(sv[0], buf, 64, 0)); R("a read again", recv(sv[0], buf, 64, 0)); close(sv[0]);
    // close with data we sent that the peer has not read
    pair(ty, sv); write(sv[0], "queued", 6); close(sv[0]); R("b reads data of closed sender", recv(sv[1], buf, 64, 0)); R("b then", recv(sv[1], buf, 64, 0)); pl("b poll", sv[1]); close(sv[1]);
    // half-close then close
    pair(ty, sv); shutdown(sv[0], SHUT_RDWR); close(sv[0]); R("b write after peer RDWR+close", send(sv[1], "x", 1, MSG_NOSIGNAL)); R("b read", recv(sv[1], buf, 64, 0)); close(sv[1]);
    // unread data in a shut-down socket: read gives eof not reset
    pair(ty, sv); write(sv[1], "d", 1); shutdown(sv[0], SHUT_RDWR); R("a read (data queued, RDWR done)", recv(sv[0], buf, 64, 0)); R("a read again", recv(sv[0], buf, 64, 0)); close(sv[0]); R("b read after a closed (unread data of b sent)", recv(sv[1], buf, 64, 0)); close(sv[1]);
    // sendto with an address on a connected socket
    { pair(ty, sv); struct sockaddr_un x; memset(&x, 0, sizeof x); x.sun_family = AF_UNIX; memcpy(x.sun_path + 1, "w1s-none", 8);
      R("sendto addr on connected", sendto(sv[1], "abc", 3, MSG_NOSIGNAL, (struct sockaddr *)&x, sizeof x));
      R("read it", recv(sv[0], buf, 64, 0));
      int u = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0);
      R("sendto addr on unconnected", sendto(u, "abc", 3, MSG_NOSIGNAL, (struct sockaddr *)&x, sizeof x));
      R("sendto null addr len on connected", sendto(sv[1], "abc", 3, 0, NULL, 0)); recv(sv[0], buf, 64, 0);
      close(sv[0]); close(sv[1]); }
    // FIONREAD and SIOCOUTQ
    { pair(ty, sv); int n = -1; write(sv[0], "hello", 5); write(sv[0], "xy", 2); ioctl(sv[1], FIONREAD, &n); printf("fionread after 5+2: %d\n", n); R("zero length send", send(sv[0], "", 0, 0)); close(sv[0]); close(sv[1]); }
    // TIOCOUTQ: the bytes sent and not yet read (the value is the kernel's buffer accounting, so only its being zero or not is printed)
    { pair(ty, sv); int n = -1; R("TIOCOUTQ fresh", ioctl(sv[0], TIOCOUTQ, &n)); printf("  outq %d\n", n); send(sv[0], "hello", 5, 0); n = -1; ioctl(sv[0], TIOCOUTQ, &n); printf("outq after send >= 5: %d\n", n >= 5);
      recv(sv[1], buf, 64, 0); n = -1; ioctl(sv[0], TIOCOUTQ, &n); printf("outq after the read: %d\n", n); close(sv[0]); close(sv[1]); }
    // zero-length reads
    { pair(ty, sv); R("recv len 0 empty", recv(sv[1], buf, 0, 0)); write(sv[0], "abc", 3); R("recv len 0 with data", recv(sv[1], buf, 0, 0)); R("data still there", recv(sv[1], buf, 64, 0)); close(sv[0]); close(sv[1]); }
  }
  printf("== stream closed peer, hang-up and error\n");
  { int sv[2]; pair(SOCK_STREAM, sv); write(sv[0], "x", 1); close(sv[1]); pl("a (peer closed, data queued by a)", sv[0]); R("a read", recv(sv[0], buf, 8, 0)); pl("a after reset read", sv[0]); R("a read", recv(sv[0], buf, 8, 0)); close(sv[0]); }
  printf("== dgram specifics\n");
  { int sv[2]; pair(SOCK_DGRAM, sv); close(sv[0]); R("write to closed peer", send(sv[1], "x", 1, MSG_NOSIGNAL)); R("again", send(sv[1], "x", 1, MSG_NOSIGNAL)); close(sv[1]); }
  { int sv[2]; pair(SOCK_DGRAM, sv); pl("dgram pair a", sv[0]); shutdown(sv[0], SHUT_WR); R("a send after WR", send(sv[0], "x", 1, MSG_NOSIGNAL)); R("b send still ok", send(sv[1], "x", 1, 0)); R("a recv", recv(sv[0], buf, 8, 0)); pl("b after a WR", sv[1]); close(sv[0]); close(sv[1]); }
  { int sv[2]; pair(SOCK_DGRAM, sv); shutdown(sv[0], SHUT_RD); R("b send to a (a RD shut)", send(sv[1], "x", 1, MSG_NOSIGNAL)); close(sv[0]); close(sv[1]); }
  { int sv[2]; pair(SOCK_DGRAM, sv); send(sv[1], "ab", 2, 0); send(sv[1], "cdef", 4, 0); R("recv MSG_TRUNC small buf", recv(sv[0], buf, 1, MSG_TRUNC)); R("recv MSG_TRUNC big buf", recv(sv[0], buf, 64, MSG_TRUNC)); close(sv[0]); close(sv[1]); }
  { int sv[2]; socketpair(AF_UNIX, SOCK_SEQPACKET, 0, sv); send(sv[1], "ab", 2, 0); send(sv[1], "cdef", 4, 0); R("seqpacket recv MSG_TRUNC small buf", recv(sv[0], buf, 1, MSG_TRUNC | MSG_DONTWAIT)); R("seqpacket peek", recv(sv[0], buf, 64, MSG_PEEK | MSG_DONTWAIT)); R("seqpacket recv boundaries", recv(sv[0], buf, 64, MSG_DONTWAIT)); close(sv[0]); close(sv[1]); }
  { int sv[2]; socketpair(AF_UNIX, SOCK_STREAM, 0, sv); send(sv[1], "abcdef", 6, 0); memset(buf, 0, 8); R("stream MSG_TRUNC", recv(sv[0], buf, 2, MSG_TRUNC | MSG_DONTWAIT)); printf("  copied %d\n", memcmp(buf, "ab", 2) == 0); R("stream remaining", recv(sv[0], buf, 64, MSG_DONTWAIT)); close(sv[0]); close(sv[1]); }
  return 0;
}
