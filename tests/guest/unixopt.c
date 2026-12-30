// AF_UNIX socket options (SOL_SOCKET and other levels) and the send-buffer accounting of the three socket types.
// Deterministic output; the expected output is what Linux prints natively in the gVisor oracle's sandbox (unixopt.native.txt).   gcc -O1 -static -no-pie -o unixopt unixopt.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-34s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static int geti(int fd, int lvl, int opt) { int v = -99; socklen_t l = sizeof v; int r = getsockopt(fd, lvl, opt, &v, &l); if (r < 0) return -1000 - errno; return v; }
static int seti(int fd, int lvl, int opt, int v) { return setsockopt(fd, lvl, opt, &v, sizeof v) < 0 ? -1000 - errno : 0; }
static const int TYPES[3] = {SOCK_STREAM, SOCK_DGRAM, SOCK_SEQPACKET};
static const char *TN[3] = {"stream", "dgram", "seqpacket"};
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  for (int t = 0; t < 3; t++) {
    int ty = TYPES[t], sv[2]; socketpair(AF_UNIX, ty, 0, sv);
    int s = sv[0];
    printf("== %s\n", TN[t]);
    R("so_type", geti(s, SOL_SOCKET, SO_TYPE)); R("so_domain", geti(s, SOL_SOCKET, SO_DOMAIN)); R("so_protocol", geti(s, SOL_SOCKET, SO_PROTOCOL));
    R("so_acceptconn", geti(s, SOL_SOCKET, SO_ACCEPTCONN)); R("so_error", geti(s, SOL_SOCKET, SO_ERROR));
    R("sndbuf default", geti(s, SOL_SOCKET, SO_SNDBUF)); R("rcvbuf default", geti(s, SOL_SOCKET, SO_RCVBUF));
    R("lowat default", geti(s, SOL_SOCKET, SO_RCVLOWAT)); R("keepalive", geti(s, SOL_SOCKET, SO_KEEPALIVE)); R("oobinline", geti(s, SOL_SOCKET, SO_OOBINLINE));
    R("reuseaddr", geti(s, SOL_SOCKET, SO_REUSEADDR)); R("reuseport", geti(s, SOL_SOCKET, SO_REUSEPORT)); R("broadcast", geti(s, SOL_SOCKET, SO_BROADCAST)); R("no_check", geti(s, SOL_SOCKET, SO_NO_CHECK));
    R("passcred", geti(s, SOL_SOCKET, SO_PASSCRED)); R("priority", geti(s, SOL_SOCKET, SO_PRIORITY)); R("mark", geti(s, SOL_SOCKET, SO_MARK)); R("peek_off", geti(s, SOL_SOCKET, SO_PEEK_OFF));
    R("dontroute", geti(s, SOL_SOCKET, SO_DONTROUTE)); R("timestamp", geti(s, SOL_SOCKET, SO_TIMESTAMP)); R("rcvtimeo_default", ({ struct timeval tv = {5, 5}; socklen_t l = sizeof tv; getsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, &l); tv.tv_sec * 10 + tv.tv_usec + l; }));
    R("sndbuf INT_MAX", seti(s, SOL_SOCKET, SO_SNDBUF, INT_MAX) + geti(s, SOL_SOCKET, SO_SNDBUF)); R("rcvbuf INT_MAX", seti(s, SOL_SOCKET, SO_RCVBUF, INT_MAX) + geti(s, SOL_SOCKET, SO_RCVBUF));
    R("sndbuf 0", seti(s, SOL_SOCKET, SO_SNDBUF, 0) + geti(s, SOL_SOCKET, SO_SNDBUF)); R("rcvbuf 0", seti(s, SOL_SOCKET, SO_RCVBUF, 0) + geti(s, SOL_SOCKET, SO_RCVBUF));
    R("sndbuf 100000", seti(s, SOL_SOCKET, SO_SNDBUF, 100000) + geti(s, SOL_SOCKET, SO_SNDBUF)); R("rcvbuf 100000", seti(s, SOL_SOCKET, SO_RCVBUF, 100000) + geti(s, SOL_SOCKET, SO_RCVBUF));
    R("sndbuf -1", seti(s, SOL_SOCKET, SO_SNDBUF, -1) + geti(s, SOL_SOCKET, SO_SNDBUF));
    R("sndbufforce", seti(s, SOL_SOCKET, SO_SNDBUFFORCE, 4096)); R("rcvbufforce", seti(s, SOL_SOCKET, SO_RCVBUFFORCE, 1 << 30));
    R("lowat 100", seti(s, SOL_SOCKET, SO_RCVLOWAT, 100) + geti(s, SOL_SOCKET, SO_RCVLOWAT)); R("lowat 0", seti(s, SOL_SOCKET, SO_RCVLOWAT, 0) + geti(s, SOL_SOCKET, SO_RCVLOWAT)); R("lowat -5", seti(s, SOL_SOCKET, SO_RCVLOWAT, -5));
    int bools[] = {SO_BROADCAST, SO_PASSCRED, SO_NO_CHECK, SO_REUSEADDR, SO_KEEPALIVE, SO_REUSEPORT, SO_OOBINLINE, SO_DONTROUTE};
    for (unsigned i = 0; i < sizeof bools / sizeof *bools; i++) { char name[40]; snprintf(name, sizeof name, "bool %d on/read", bools[i]); R(name, seti(s, SOL_SOCKET, bools[i], 7) + geti(s, SOL_SOCKET, bools[i])); snprintf(name, sizeof name, "bool %d off/read", bools[i]); R(name, seti(s, SOL_SOCKET, bools[i], 0) + geti(s, SOL_SOCKET, bools[i])); }
    R("passcred on again", seti(s, SOL_SOCKET, SO_PASSCRED, 1) + geti(s, SOL_SOCKET, SO_PASSCRED)); R("passcred of the peer", geti(sv[1], SOL_SOCKET, SO_PASSCRED));
    R("priority 3", seti(s, SOL_SOCKET, SO_PRIORITY, 3) + geti(s, SOL_SOCKET, SO_PRIORITY)); R("priority 7", seti(s, SOL_SOCKET, SO_PRIORITY, 7) + geti(s, SOL_SOCKET, SO_PRIORITY)); R("priority 7 get", geti(s, SOL_SOCKET, SO_PRIORITY));
    R("mark", seti(s, SOL_SOCKET, SO_MARK, 5)); R("busy_poll", seti(s, SOL_SOCKET, SO_BUSY_POLL, 5));
    struct linger lg; socklen_t l = sizeof lg; memset(&lg, 0x7f, sizeof lg); R("linger get", getsockopt(s, SOL_SOCKET, SO_LINGER, &lg, &l) + l * 1000); printf("  linger %d %d\n", lg.l_onoff, lg.l_linger);
    struct linger on = {1, 5}; R("linger set", setsockopt(s, SOL_SOCKET, SO_LINGER, &on, sizeof on)); memset(&lg, 0, sizeof lg); l = sizeof lg; getsockopt(s, SOL_SOCKET, SO_LINGER, &lg, &l); printf("  linger %d %d len %d\n", lg.l_onoff, lg.l_linger, l);
    R("linger short set", setsockopt(s, SOL_SOCKET, SO_LINGER, &on, 4)); struct linger neg = {1, -5}; R("linger negative", setsockopt(s, SOL_SOCKET, SO_LINGER, &neg, sizeof neg));
    struct timeval tv = {1, 500}; R("rcvtimeo set", setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv)); memset(&tv, 0, sizeof tv); l = sizeof tv; getsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, &l); printf("  rcvtimeo %ld %ld len %d\n", (long)tv.tv_sec, (long)tv.tv_usec, l);
    tv.tv_usec = 1000000; R("rcvtimeo usec too big", setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv)); R("rcvtimeo short", setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, 8));
    struct ucred uc; l = sizeof uc; R("peercred", getsockopt(s, SOL_SOCKET, SO_PEERCRED, &uc, &l) + l * 1000); printf("  uid %d gid %d pid>0 %d\n", uc.uid, uc.gid, uc.pid > 0);
    R("bad name -1", geti(s, SOL_SOCKET, -1)); R("bad name 9999 set", seti(s, SOL_SOCKET, 9999, 1)); R("level 263 get", geti(s, 263, SO_TYPE)); R("level 263 set", seti(s, 263, SO_PASSCRED, 1));
    R("level 0 get", geti(s, 0, 3)); R("level 0 set", seti(s, 0, 1, 1)); R("level 6 get", geti(s, 6, 1)); R("level 6 set", seti(s, 6, 1, 1)); R("level 41 get", geti(s, 41, 26)); R("level 17 set", seti(s, 17, 1, 1));
    R("set so_type", seti(s, SOL_SOCKET, SO_TYPE, 1)); R("set so_error", seti(s, SOL_SOCKET, SO_ERROR, 0)); R("set so_domain", seti(s, SOL_SOCKET, SO_DOMAIN, 1)); R("set acceptconn", seti(s, SOL_SOCKET, SO_ACCEPTCONN, 1));
    R("set so_protocol", seti(s, SOL_SOCKET, SO_PROTOCOL, 0)); R("set peercred", seti(s, SOL_SOCKET, SO_PEERCRED, 1));
    char c[8]; l = 1; R("get short optlen 1", getsockopt(s, SOL_SOCKET, SO_TYPE, c, &l) + l * 100); l = 0; R("get optlen 0", getsockopt(s, SOL_SOCKET, SO_TYPE, c, &l) + l * 100); l = 8; R("get optlen 8", getsockopt(s, SOL_SOCKET, SO_TYPE, c, &l) + l * 100);
    R("set optlen 2", setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, c, 2)); R("set optlen 0", setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, c, 0)); R("set optlen 8", setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, c, 8));
    R("getsockopt null optlen", getsockopt(s, SOL_SOCKET, SO_TYPE, c, NULL)); R("setsockopt null val", setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, NULL, 4)); R("setsockopt neg optlen", setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, c, -1));
    R("getsockopt on closed fd", getsockopt(999, SOL_SOCKET, SO_TYPE, c, &l)); R("getsockopt on a pipe fd", ({ int p[2]; pipe(p); getsockopt(p[0], SOL_SOCKET, SO_TYPE, c, &l); }));
    R("getsockopt on regular file", ({ int fd = open("/dev/null", O_RDONLY); getsockopt(fd, SOL_SOCKET, SO_TYPE, c, &l); }));
    // option state belongs to the socket, not the pair
    R("peer unaffected: keepalive", geti(sv[1], SOL_SOCKET, SO_KEEPALIVE)); R("peer unaffected: sndbuf", geti(sv[1], SOL_SOCKET, SO_SNDBUF));
    close(sv[0]); close(sv[1]);
    // bound / listening sockets
    if (ty != SOCK_DGRAM) {
      int l1 = socket(AF_UNIX, ty, 0); struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX; memcpy(a.sun_path + 1, "w1s-opt-listener", 16);
      seti(l1, SOL_SOCKET, SO_PASSCRED, 1); bind(l1, (struct sockaddr *)&a, sizeof a); listen(l1, 1);
      R("acceptconn listener", geti(l1, SOL_SOCKET, SO_ACCEPTCONN));
      l = sizeof uc; R("peercred of a listener", getsockopt(l1, SOL_SOCKET, SO_PEERCRED, &uc, &l)); printf("  pid>0 %d uid %u gid %u\n", uc.pid > 0, uc.uid, uc.gid);
      int c1 = socket(AF_UNIX, ty, 0); connect(c1, (struct sockaddr *)&a, sizeof a); int acc = accept(l1, 0, 0);
      R("passcred inherited by accepted", geti(acc, SOL_SOCKET, SO_PASSCRED)); R("passcred of connector", geti(c1, SOL_SOCKET, SO_PASSCRED));
      R("accepted: sndbuf", geti(acc, SOL_SOCKET, SO_SNDBUF)); R("accepted: type", geti(acc, SOL_SOCKET, SO_TYPE));
      l = sizeof uc; R("peercred of connector", getsockopt(c1, SOL_SOCKET, SO_PEERCRED, &uc, &l)); printf("  uid %d\n", uc.uid);
      l = sizeof uc; R("peercred of accepted", getsockopt(acc, SOL_SOCKET, SO_PEERCRED, &uc, &l)); printf("  uid %d\n", uc.uid);
      int fresh = socket(AF_UNIX, ty, 0); l = sizeof uc; memset(&uc, 0x7f, sizeof uc); R("peercred unconnected", getsockopt(fresh, SOL_SOCKET, SO_PEERCRED, &uc, &l) + l * 1000); printf("  pid %d uid %u gid %u\n", uc.pid, uc.uid, uc.gid);
    }
    // send buffer accounting: how much a sender may have in flight before EAGAIN
    {
      int sizes[] = {1, 100, 4096, 53248};
      for (unsigned i = 0; i < 4; i++) {
        int pr[2]; socketpair(AF_UNIX, ty, 0, pr); fcntl(pr[0], F_SETFL, O_NONBLOCK); static char big[65536]; memset(big, 'x', sizeof big);
        long total = 0; int n = 0; int err = 0; for (;;) { int r = send(pr[0], big, sizes[i], 0); if (r < 0) { err = errno; break; } total += r; n++; if (n > 20000) break; }
        struct pollfd p = {pr[0], POLLOUT, 0}; int pol = poll(&p, 1, 0); int q = -1; ioctl(pr[1], FIONREAD, &q);
        printf("fill chunk %5d: sends %d bytes %ld errno %d pollout %d fionread %d\n", sizes[i], n, total, err, pol, q);
        // drain a little: when does it become writable again
        long drained = 0; int polls = 0; while (!pol && drained < total) { int r = recv(pr[1], big, sizes[i], MSG_DONTWAIT); if (r <= 0) break; drained += r; struct pollfd p2 = {pr[0], POLLOUT, 0}; if (poll(&p2, 1, 0)) { polls = 1; break; } }
        printf("  writable again after draining %ld bytes (%d)\n", drained, polls);
        // an enlarged send buffer lets a blocked sender go on
        pr[0] = pr[0]; close(pr[0]); close(pr[1]);
      }
      int pr[2]; socketpair(AF_UNIX, ty, 0, pr); fcntl(pr[0], F_SETFL, O_NONBLOCK); static char b2[65536]; int n = 0; while (send(pr[0], b2, 4096, 0) > 0) n++;
      int cur = geti(pr[0], SOL_SOCKET, SO_SNDBUF); seti(pr[0], SOL_SOCKET, SO_SNDBUF, cur); R("raise sndbuf unblocks", send(pr[0], b2, 4096, 0)); int again = 0; while (send(pr[0], b2, 4096, 0) > 0) again++; printf("  more sends after raise: %d (before %d)\n", again, n);
      seti(pr[0], SOL_SOCKET, SO_SNDBUF, 4096); R("send with small sndbuf and queue", send(pr[0], b2, 4096, 0));
      close(pr[0]); close(pr[1]);
      { int q[2]; socketpair(AF_UNIX, ty, 0, q); fcntl(q[0], F_SETFL, O_NONBLOCK); static char huge[1 << 20]; R("send of 300000 bytes on a fresh pair", send(q[0], huge, 300000, 0)); R("then 100000 more", send(q[0], huge, 100000, 0)); close(q[0]); close(q[1]); }
      pr[0] = 0; socketpair(AF_UNIX, ty, 0, pr); R("max message size", ({ int cur2 = geti(pr[0], SOL_SOCKET, SO_SNDBUF); fcntl(pr[0], F_SETFL, O_NONBLOCK); static char hug[1 << 20]; send(pr[0], hug, cur2 - 31, 0) ; }));
      R("message of sndbuf-32", ({ int cur2 = geti(pr[0], SOL_SOCKET, SO_SNDBUF); static char hug[1 << 20]; send(pr[0], hug, cur2 - 32, 0); }));
    }
  }
  return 0;
}
