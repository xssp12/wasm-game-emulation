// AF_UNIX descriptor passing through the new queue: a descriptor sent over a connected stream, seqpacket and datagram socket arrives usable, the sender's
// charge is released when it is read, a listener's accepted socket carries descriptors, and descriptors still queued when
// a socket is closed are released (their pipe sees end of file). Deterministic output; expected output = native Linux in the oracle's sandbox (unixfd.native.txt).
//   gcc -O1 -static -no-pie -o unixfd unixfd.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-40s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static int send_fd(int s, int fd, const char *data, int n) {
  char cbuf[CMSG_SPACE(sizeof(int))]; memset(cbuf, 0, sizeof cbuf);
  struct iovec iov = {(void *)data, (size_t)n}; struct msghdr m; memset(&m, 0, sizeof m); m.msg_iov = &iov; m.msg_iovlen = 1; m.msg_control = cbuf; m.msg_controllen = sizeof cbuf;
  struct cmsghdr *c = CMSG_FIRSTHDR(&m); c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_RIGHTS; c->cmsg_len = CMSG_LEN(sizeof(int)); memcpy(CMSG_DATA(c), &fd, sizeof(int));
  return sendmsg(s, &m, MSG_NOSIGNAL);
}
static int recv_fd(int s, char *buf, int n, int *got) {
  char cbuf[CMSG_SPACE(sizeof(int))]; struct iovec iov = {buf, (size_t)n}; struct msghdr m; memset(&m, 0, sizeof m); m.msg_iov = &iov; m.msg_iovlen = 1; m.msg_control = cbuf; m.msg_controllen = sizeof cbuf;
  *got = -1; int r = recvmsg(s, &m, MSG_DONTWAIT);
  for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c; c = CMSG_NXTHDR(&m, c)) if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS) memcpy(got, CMSG_DATA(c), sizeof(int));
  return r;
}
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  const int types[3] = {SOCK_STREAM, SOCK_SEQPACKET, SOCK_DGRAM}; const char *names[3] = {"stream", "seqpacket", "dgram"};
  char buf[64];
  for (int t = 0; t < 3; t++) {
    printf("== %s\n", names[t]);
    int sv[2]; socketpair(AF_UNIX, types[t], 0, sv); int p[2]; pipe(p);
    R("send the pipe's read end", send_fd(sv[0], p[0], "x", 1));
    int fd; R("receive it", recv_fd(sv[1], buf, 8, &fd)); printf("  got a descriptor %d\n", fd >= 0);
    write(p[1], "hello", 5); R("read through the received descriptor", read(fd, buf, 8));
    close(p[0]); close(fd); R("write end after both read ends closed (EPIPE)", ({ signal(13, SIG_IGN); write(p[1], "z", 1); }));
    close(p[1]); close(sv[0]); close(sv[1]);
    // descriptors still queued at close are released
    socketpair(AF_UNIX, types[t], 0, sv); pipe(p);
    send_fd(sv[0], p[0], "y", 1); close(p[0]); R("write while the descriptor is in flight", write(p[1], "z", 1));
    close(sv[1]); R("write after the receiving socket closed (EPIPE)", write(p[1], "z", 1));
    close(p[1]); close(sv[0]);
    // many descriptors do not pin buffer space beyond the data
    socketpair(AF_UNIX, types[t], 0, sv); pipe(p); fcntl(sv[0], F_SETFL, O_NONBLOCK); int sent = 0; while (send_fd(sv[0], p[0], "q", 1) > 0 && sent < 100000) sent++;
    printf("descriptor messages queued before EAGAIN: %d\n", sent);
    close(sv[0]); close(sv[1]); close(p[0]); close(p[1]);
  }
  printf("== accepted socket\n");
  { int l = socket(AF_UNIX, SOCK_STREAM, 0); struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX; strcpy(a.sun_path, "/tmp/w1s-fd-sock"); unlink(a.sun_path); bind(l, (struct sockaddr *)&a, sizeof a); listen(l, 5);
    int c = socket(AF_UNIX, SOCK_STREAM, 0); connect(c, (struct sockaddr *)&a, sizeof a); int s = accept(l, 0, 0); int p[2]; pipe(p);
    R("send over the accepted socket", send_fd(s, p[1], "ab", 2)); write(c, "cd", 2); int fd; R("receive at the connector", recv_fd(c, buf, 8, &fd)); write(fd, "from-pipe", 9); R("read at the pipe", read(p[0], buf, 16));
    R("data sent the other way", read(s, buf, 8)); unlink(a.sun_path); }
  return 0;
}
