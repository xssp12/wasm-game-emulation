// Message flags and sizes of AF_UNIX sockets: MSG_TRUNC / MSG_PEEK / MSG_WAITALL / MSG_DONTWAIT, sendmmsg and recvmmsg, a stream send larger than
// 256 KiB (a reader process drains it), a datagram larger than the socket allows, and read(2) with SO_RCVTIMEO. Expected output: native Linux.
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <stdlib.h>

static const char *tname(int t) { return t == SOCK_STREAM ? "stream" : t == SOCK_DGRAM ? "dgram" : "seqpacket"; }
static void pair(int t, int sv[2]) { if (socketpair(AF_UNIX, t, 0, sv)) { printf("socketpair failed %d\n", errno); exit(1); } }
static void show(const char *what, ssize_t n) { if (n < 0) printf("%s: -1 errno=%d\n", what, errno); else printf("%s: %zd\n", what, n); }

static void flags(int t) {
  int sv[2]; char buf[600], out[600]; memset(buf, 'x', sizeof buf);
  printf("== %s flags\n", tname(t));
  pair(t, sv); send(sv[0], buf, 512, 0);
  show("recv half with MSG_TRUNC", recv(sv[1], out, 256, MSG_TRUNC | MSG_DONTWAIT));
  show("recv rest", recv(sv[1], out, 600, MSG_DONTWAIT)); close(sv[0]); close(sv[1]);
  pair(t, sv); send(sv[0], buf, 512, 0);
  show("recv MSG_TRUNC|MSG_PEEK half", recv(sv[1], out, 256, MSG_TRUNC | MSG_PEEK | MSG_DONTWAIT));
  show("recv MSG_PEEK full", recv(sv[1], out, 600, MSG_PEEK | MSG_DONTWAIT));
  show("recv MSG_TRUNC zero length", recv(sv[1], out, 0, MSG_TRUNC | MSG_DONTWAIT));
  show("recv again", recv(sv[1], out, 600, MSG_DONTWAIT)); close(sv[0]); close(sv[1]);
  pair(t, sv); send(sv[0], buf, 512, 0);
  { struct iovec iov = {out, 100}; struct msghdr m = {0}; m.msg_iov = &iov; m.msg_iovlen = 1; ssize_t n = recvmsg(sv[1], &m, MSG_TRUNC | MSG_DONTWAIT); printf("recvmsg MSG_TRUNC 100 of 512: %zd flags=%#x\n", n, m.msg_flags); }
  { struct iovec iov = {out, 100}; struct msghdr m = {0}; m.msg_iov = &iov; m.msg_iovlen = 1; send(sv[0], buf, 512, 0); ssize_t n = recvmsg(sv[1], &m, MSG_DONTWAIT); printf("recvmsg 100 of 512: %zd flags=%#x\n", n, m.msg_flags); }
  close(sv[0]); close(sv[1]);
  pair(t, sv); show("recv empty DONTWAIT", recv(sv[1], out, 10, MSG_DONTWAIT)); show("send zero length", send(sv[0], buf, 0, 0));
  show("recv after zero-length send", recv(sv[1], out, 10, MSG_DONTWAIT)); close(sv[0]); close(sv[1]);
  // sendmmsg
  pair(t, sv);
  { struct mmsghdr mm[3]; struct iovec iov[3]; memset(mm, 0, sizeof mm); for (int i = 0; i < 3; i++) { iov[i].iov_base = buf; iov[i].iov_len = 10 * (i + 1); mm[i].msg_hdr.msg_iov = &iov[i]; mm[i].msg_hdr.msg_iovlen = 1; }
    int n = sendmmsg(sv[0], mm, 3, 0); printf("sendmmsg: %d lens %u %u %u\n", n, mm[0].msg_len, mm[1].msg_len, mm[2].msg_len);
    memset(mm, 0, sizeof mm); for (int i = 0; i < 3; i++) { iov[i].iov_base = out; iov[i].iov_len = 100; mm[i].msg_hdr.msg_iov = &iov[i]; mm[i].msg_hdr.msg_iovlen = 1; }
    n = recvmmsg(sv[1], mm, 3, MSG_DONTWAIT, NULL); printf("recvmmsg: %d lens %u %u %u\n", n, mm[0].msg_len, mm[1].msg_len, mm[2].msg_len);
    struct timespec ts = {0, 1}; send(sv[0], buf, 5, 0); send(sv[0], buf, 6, 0); memset(mm, 0, sizeof mm); for (int i = 0; i < 3; i++) { iov[i].iov_base = out; iov[i].iov_len = 100; mm[i].msg_hdr.msg_iov = &iov[i]; mm[i].msg_hdr.msg_iovlen = 1; }
    n = recvmmsg(sv[1], mm, 3, 0, &ts); printf("recvmmsg with timeout: %d len %u ts=%ld.%09ld\n", n, mm[0].msg_len, (long)ts.tv_sec, ts.tv_nsec);
    n = recvmmsg(sv[1], mm, 3, MSG_DONTWAIT, NULL); printf("recvmmsg rest: %d\n", n);
    n = recvmmsg(sv[1], mm, 3, MSG_DONTWAIT, NULL); show("recvmmsg empty", n); }
  { struct mmsghdr mm[2]; struct iovec iov[2]; memset(mm, 0, sizeof mm); for (int i = 0; i < 2; i++) { iov[i].iov_base = buf; iov[i].iov_len = 3; mm[i].msg_hdr.msg_iov = &iov[i]; mm[i].msg_hdr.msg_iovlen = 1; }
    shutdown(sv[0], SHUT_WR); show("sendmmsg after shutdown", sendmmsg(sv[0], mm, 2, MSG_NOSIGNAL)); show("sendmmsg count 0", sendmmsg(sv[1], mm, 0, 0)); show("sendmmsg bad fd", sendmmsg(-1, mm, 1, 0)); }
  close(sv[0]); close(sv[1]);
  // read with a receive timeout
  pair(t, sv);
  { struct timeval tv = {0, 10}; setsockopt(sv[0], SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv); show("read with timeout, empty", read(sv[0], out, 10));
    tv.tv_sec = -1; tv.tv_usec = 0; setsockopt(sv[0], SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv); show("read with negative timeout, empty", read(sv[0], out, 10));
    send(sv[1], buf, 4, 0); show("read with negative timeout, data", read(sv[0], out, 10)); }
  close(sv[0]); close(sv[1]);
}

static void big(int t) {
  int sv[2]; printf("== %s big\n", tname(t)); pair(t, sv);
  size_t size = 786432; char *buf = malloc(size * 2), *in = malloc(size * 2); memset(buf, 'y', size * 2);
  if (t == SOCK_STREAM) {
    pid_t ch = fork();
    if (ch == 0) { alarm(10); close(sv[0]); size_t total = 0; while (total < size) { ssize_t n = read(sv[1], in, size); if (n <= 0) break; total += n; } _exit(total == size ? 0 : 3); }
    struct iovec iov = {buf, size}; struct msghdr m = {0}; m.msg_iov = &iov; m.msg_iovlen = 1; ssize_t n = sendmsg(sv[0], &m, 0); show("sendmsg 786432 blocking", n);
    int st; waitpid(ch, &st, 0); printf("reader exit %d\n", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
    // two megabytes in several vectors
    ch = fork();
    if (ch == 0) { close(sv[0]); size_t total = 0; size_t want = 2 * 1048576 + 100; while (total < want) { ssize_t n2 = read(sv[1], in, size); if (n2 <= 0) break; total += n2; } _exit(total == want ? 0 : 3); }
    struct iovec v[3] = {{buf, size}, {buf, size}, {buf, 2 * 1048576 + 100 - 2 * size}}; m.msg_iov = v; m.msg_iovlen = 3; n = sendmsg(sv[0], &m, 0); show("sendmsg 2 MiB in 3 vectors", n);
    waitpid(ch, &st, 0); printf("reader exit %d\n", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
    // a blocking sendmmsg of three 200000-byte entries into a stream that is read by another process: the entries arrive once each, in order
    ch = fork();
    if (ch == 0) { alarm(10); close(sv[0]); size_t total = 0, bad = 0; while (total < 600000) { ssize_t n2 = read(sv[1], in, 600000 - total); if (n2 <= 0) break; for (ssize_t q = 0; q < n2; q++) if (in[q] != 'a' + (char)((total + q) / 200000)) bad++; total += n2; if (total < 600000) usleep(20000); } _exit(total == 600000 && !bad ? 0 : 3); }
    { struct mmsghdr mm[3]; struct iovec jv[3]; memset(mm, 0, sizeof mm); for (int i = 0; i < 3; i++) { memset(buf + i * 200000, 'a' + i, 200000); jv[i].iov_base = buf + i * 200000; jv[i].iov_len = 200000; mm[i].msg_hdr.msg_iov = &jv[i]; mm[i].msg_hdr.msg_iovlen = 1; }
      int r = sendmmsg(sv[0], mm, 3, 0); printf("sendmmsg of 3 x 200000 blocking: %d lens %u %u %u\n", r, mm[0].msg_len, mm[1].msg_len, mm[2].msg_len); }
    waitpid(ch, &st, 0); printf("reader of the batch exit %d\n", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
    memset(buf, 'y', size * 2);
    int fl = fcntl(sv[0], F_GETFL); fcntl(sv[0], F_SETFL, fl | O_NONBLOCK); m.msg_iov = &iov; m.msg_iovlen = 1; iov.iov_len = size; n = sendmsg(sv[0], &m, 0);
    printf("nonblocking sendmsg into an empty stream: %s\n", n > 0 && (size_t)n < size ? "partial" : n == (ssize_t)size ? "all" : "error");
    n = sendmsg(sv[0], &m, 0); show("nonblocking sendmsg into a full stream", n);
    // receive more than the staging area
    close(sv[0]); close(sv[1]); pair(t, sv); fl = fcntl(sv[0], F_GETFL); fcntl(sv[0], F_SETFL, fl | O_NONBLOCK); iov.iov_len = 100000; send(sv[0], buf, 100000, 0);
    struct iovec rv[2] = {{in, 4000000}, {in, 4000000}}; m.msg_iov = rv; m.msg_iovlen = 2; n = recvmsg(sv[1], &m, 0); show("recvmsg with an 8 MB vector, 100000 queued", n);
    send(sv[0], buf, 10, 0); in[0] = in[1] = 'Z'; n = recvmsg(sv[1], &m, MSG_TRUNC); show("recvmsg MSG_TRUNC on a stream", n); printf("buffer after it starts with %c%c\n", in[0], in[1]); show("recv after the truncating read", recv(sv[1], in, 10, MSG_DONTWAIT));
    send(sv[0], "abcdef", 6, 0); show("stream MSG_TRUNC 4 of 6", recv(sv[1], in, 4, MSG_TRUNC)); show("stream rest", recv(sv[1], in, 10, MSG_DONTWAIT)); printf("rest=%.2s\n", in);
    send(sv[0], "abcdef", 6, 0); show("stream MSG_WAITALL when 6 queued, 4 wanted", recv(sv[1], in, 4, MSG_WAITALL));
    recv(sv[1], in, 10, MSG_DONTWAIT);
    { pid_t w = fork(); if (w == 0) { usleep(200000); send(sv[0], "67890", 5, 0); _exit(0); } send(sv[0], "12345", 5, 0);
      show("stream MSG_WAITALL waits for the rest", recv(sv[1], in, 10, MSG_WAITALL)); printf("got=%.10s\n", in); waitpid(w, NULL, 0); }
    /* recv(MSG_WAITALL) at end of file */
  } else {
    struct iovec iov = {buf, size}; struct msghdr m = {0}; m.msg_iov = &iov; m.msg_iovlen = 1; show("sendmsg 786432", sendmsg(sv[0], &m, MSG_DONTWAIT));
    iov.iov_len = size * 2; show("sendmsg 1572864", sendmsg(sv[0], &m, MSG_DONTWAIT));
    iov.iov_len = 200000; show("sendmsg 200000", sendmsg(sv[0], &m, MSG_DONTWAIT));
    struct iovec rv = {in, size}; m.msg_iov = &rv; show("recvmsg with a 786432 buffer", recvmsg(sv[1], &m, MSG_DONTWAIT));
    // a datagram larger than the 1 MiB staging buffer, once the send buffer is raised (the Fragmented tests of gVisor use 4 MiB)
    { int big = 2099200; setsockopt(sv[0], SOL_SOCKET, SO_SNDBUF, &big, sizeof big); size_t len = 3 * 1048576 + 17; char *src = malloc(len), *dst = malloc(len + 100);
      for (size_t q = 0; q < len; q++) src[q] = (char)(q * 7 + (q >> 12));
      struct iovec sv2[2] = {{src, len / 2}, {src + len / 2, len - len / 2}}; struct msghdr bm = {0}; bm.msg_iov = sv2; bm.msg_iovlen = 2;
      show("sendmsg of 3 MiB + 17 in two vectors", sendmsg(sv[0], &bm, MSG_DONTWAIT));
      struct iovec rv2 = {dst, len + 100}; struct msghdr rm = {0}; rm.msg_iov = &rv2; rm.msg_iovlen = 1; ssize_t got = recvmsg(sv[1], &rm, MSG_DONTWAIT);
      show("recvmsg of it", got); printf("content equal: %d flags=%#x\n", got == (ssize_t)len && memcmp(src, dst, len) == 0, rm.msg_flags);
      memset(dst, 0, len + 100); sendmsg(sv[0], &bm, MSG_DONTWAIT); rv2.iov_len = 1000; got = recvmsg(sv[1], &rm, MSG_DONTWAIT); show("recvmsg of it into 1000 bytes", got); printf("prefix equal: %d flags=%#x\n", memcmp(src, dst, 1000) == 0, rm.msg_flags);
      free(src); free(dst); }
  }
  close(sv[0]); close(sv[1]); free(buf); free(in);
}
int main(void) { setvbuf(stdout, NULL, _IOLBF, 0); int ts[] = {SOCK_STREAM, SOCK_DGRAM, SOCK_SEQPACKET}; for (int i = 0; i < 3; i++) flags(ts[i]); for (int i = 0; i < 3; i++) big(ts[i]); return 0; }
