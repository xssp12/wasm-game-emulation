// AF_UNIX naming, binding, listening, connecting and accepting. Deterministic output; the expected output is what Linux prints
// natively in the gVisor oracle's sandbox (unixconn.native.txt).   gcc -O1 -static -no-pie -o unixconn unixconn.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-34s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static const int TYPES[3] = {SOCK_STREAM, SOCK_SEQPACKET, SOCK_DGRAM};
static const char *TN[3] = {"stream", "seqpacket", "dgram"};
static struct sockaddr_un abstract_addr(const char *name) { struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX; memcpy(a.sun_path + 1, name, strlen(name)); return a; }
static struct sockaddr_un path_addr(const char *p) { struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX; strcpy(a.sun_path, p); return a; }
#define SA(a) ((struct sockaddr *)&(a))
static int nm(int fd, struct sockaddr_un *a, int peer) { memset(a, 0x55, sizeof *a); socklen_t l = sizeof *a; int r = peer ? getpeername(fd, SA(*a), &l) : getsockname(fd, SA(*a), &l); return r < 0 ? -errno : (int)l; }
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  char buf[64];
  for (int t = 0; t < 3; t++) {
    int ty = TYPES[t]; int stream = ty != SOCK_DGRAM;
    printf("== %s\n", TN[t]);
    struct sockaddr_un ab = abstract_addr("w1s-ab-1"), ab2 = abstract_addr("w1s-ab-2"), fs = path_addr("/tmp/w1s-fs-1"), fs2 = path_addr("/tmp/w1s-fs-2"), un;
    unlink(fs.sun_path); unlink(fs2.sun_path);
    int a = socket(AF_UNIX, ty, 0), b = socket(AF_UNIX, ty, 0), c = socket(AF_UNIX, ty, 0);
    R("unbound getsockname len", nm(a, &un, 0)); printf("  family %d\n", un.sun_family);
    R("unbound getpeername", nm(a, &un, 1));
    R("listen unbound", listen(a, 1));
    R("accept unbound", accept(a, 0, 0)); R("recv on unconnected", recv(a, buf, 4, MSG_DONTWAIT)); R("send on unconnected", send(a, "x", 1, MSG_NOSIGNAL)); R("getpeername unconnected", nm(a, &un, 1));
    R("shutdown unbound", shutdown(a, SHUT_RDWR));
    R("bind short len 1", bind(a, SA(ab), 1));
    R("bind len 2 (autobind)", bind(a, SA(ab), 2));
    R("autobind name len", nm(a, &un, 0)); printf("  first byte %d hexdigits %d\n", un.sun_path[0], (int)strspn(un.sun_path + 1, "0123456789abcdef"));
    R("rebind after autobind", bind(a, SA(ab), sizeof ab));
    R("autobind again", bind(a, SA(ab), 2));
    R("bind abstract full len", bind(b, SA(ab), sizeof ab));
    R("abstract getsockname len", nm(b, &un, 0)); printf("  matches %d\n", memcmp(&un, &ab, sizeof ab) == 0);
    R("bind abstract in use", bind(c, SA(ab), sizeof ab));
    R("bind abstract partial len", bind(c, SA(ab2), offsetof(struct sockaddr_un, sun_path) + 9));
    R("partial getsockname len", nm(c, &un, 0));
    int d = socket(AF_UNIX, ty, 0);
    R("bind abstract partial len again", bind(d, SA(ab2), offsetof(struct sockaddr_un, sun_path) + 9));
    close(d);
    d = socket(AF_UNIX, ty, 0);
    struct sockaddr_un bad = ab; bad.sun_family = AF_INET;
    R("bind bad family", bind(d, SA(bad), sizeof bad));
    bad.sun_family = AF_UNSPEC; R("bind AF_UNSPEC", bind(d, SA(bad), sizeof bad));
    R("bind too long", bind(d, SA(ab), sizeof ab + 1));
    R("bind empty path name", ({ int z = socket(AF_UNIX, ty, 0); int r = bind(z, SA(ab), offsetof(struct sockaddr_un, sun_path)); close(z); r; }));
    struct sockaddr_un nope = path_addr("/nonexistent-dir/sock"); R("bind missing dir", bind(d, SA(nope), sizeof nope));
    struct sockaddr_un tmpdir = path_addr("/tmp"); R("bind onto a directory", bind(d, SA(tmpdir), sizeof tmpdir));
    R("bind filesystem", bind(d, SA(fs), sizeof fs));
    R("fs getsockname len", nm(d, &un, 0)); printf("  path ok %d\n", strcmp(un.sun_path, fs.sun_path) == 0);
    struct stat st; R("node exists", stat(fs.sun_path, &st)); printf("  is socket %d perm %o\n", S_ISSOCK(st.st_mode), st.st_mode & 0777);
    R("fs rebind", bind(d, SA(fs2), sizeof fs2));
    int e = socket(AF_UNIX, ty, 0); R("bind existing path", bind(e, SA(fs), sizeof fs));
    R("existing path not created", stat(fs2.sun_path, &st));
    // path length without a terminating NUL in the buffer
    struct sockaddr_un full; memset(&full, 'x', sizeof full); full.sun_family = AF_UNIX; full.sun_path[0] = '/'; full.sun_path[1] = 't'; full.sun_path[2] = 'm'; full.sun_path[3] = 'p'; full.sun_path[4] = '/'; full.sun_path[5] = 'w';
    char name[109] = {0}; memcpy(name, full.sun_path, 108); unlink(name);   // left there by a run before
    int f2 = socket(AF_UNIX, ty, 0); R("bind unterminated 108", bind(f2, SA(full), sizeof full)); close(f2); unlink(name);
    if (stream) {
      fcntl(d, F_SETFL, O_NONBLOCK); R("listen", listen(d, 5)); R("listen again", listen(d, 1)); R("bind after listen", bind(d, SA(fs2), sizeof fs2));
      R("acceptconn", ({ int v = -1; socklen_t l = sizeof v; getsockopt(d, SOL_SOCKET, SO_ACCEPTCONN, &v, &l); v; }));
      R("connect to listener", connect(e, SA(fs), sizeof fs));
      R("poll listener with a pending connection", ({ struct pollfd p = {d, POLLIN | POLLOUT, 0}; poll(&p, 1, 0) * 100 + p.revents; }));
      R("connect again", connect(e, SA(fs), sizeof fs));
      R("connect other path", connect(e, SA(ab), sizeof ab));
      R("peername of connector", nm(e, &un, 1)); printf("  path ok %d\n", strcmp(un.sun_path, fs.sun_path) == 0);
      R("sockname of connector", nm(e, &un, 0));
      int acc = accept(d, 0, 0); R("accept", acc >= 0);
      R("accepted sockname len", nm(acc, &un, 0)); printf("  path ok %d\n", strcmp(un.sun_path, fs.sun_path) == 0);
      R("accepted peername len", nm(acc, &un, 1));
      R("listen on connected", listen(e, 1));
      R("accept on connected", ({ fcntl(e, F_SETFL, O_NONBLOCK); accept(e, 0, 0); }));
      R("bind a connected socket", bind(e, SA(ab2), sizeof ab2));
      R("connect listener to itself", connect(d, SA(fs), sizeof fs));
      int g = socket(AF_UNIX, ty, 0), h = socket(AF_UNIX, ty, 0);
      R("connect on bound-not-listening", (bind(g, SA(ab2), sizeof ab2), connect(h, SA(ab2), sizeof ab2)));
      R("connect to socket-less file", ({ int fd = open("/tmp/w1s-reg", O_CREAT | O_WRONLY, 0600); close(fd); struct sockaddr_un r = path_addr("/tmp/w1s-reg"); connect(h, SA(r), sizeof r); }));
      R("connect to directory", connect(h, SA(tmpdir), sizeof tmpdir));
      R("connect to missing path", connect(h, SA(nope), sizeof nope));
      struct sockaddr_un none = abstract_addr("w1s-none"); R("connect to missing abstract", connect(h, SA(none), sizeof none));
      R("connect bad family", connect(h, SA(bad), sizeof bad));
      R("connect len 2", connect(h, SA(ab), 2)); R("connect len 1", connect(h, SA(ab), 1)); R("connect len 0", connect(h, SA(ab), 0));
      R("accept negative addrlen", ({ int cl = socket(AF_UNIX, ty, 0); connect(cl, SA(fs), sizeof fs); struct sockaddr_un x; socklen_t l = -1; int r = accept(d, SA(x), &l); r < 0 ? -errno : 0; }));
      R("fionread on a listener", ({ int n = 0; ioctl(d, FIONREAD, &n); })); R("outq on a listener", ({ int n = 0; ioctl(d, TIOCOUTQ, &n); }));
      R("accept4 bad flags", accept4(d, 0, 0, 0x10000));
      R("accept4 nonblock", ({ int r = accept4(d, 0, 0, SOCK_NONBLOCK); int fl = r >= 0 ? fcntl(r, F_GETFL) : 0; r >= 0 ? (fl & O_NONBLOCK) != 0 : -errno; }));
      R("accept4 cloexec", ({ int cl = socket(AF_UNIX, ty, 0); connect(cl, SA(fs), sizeof fs); int r = accept4(d, 0, 0, SOCK_CLOEXEC); r >= 0 ? (fcntl(r, F_GETFD) & FD_CLOEXEC) != 0 : -errno; }));
      R("accept empty nonblocking", accept(d, 0, 0));
      R("poll listener empty", ({ struct pollfd p = {d, POLLIN | POLLOUT, 0}; poll(&p, 1, 0) * 100 + p.revents; }));
      // backlog
      int l2 = socket(AF_UNIX, ty, 0); struct sockaddr_un lz = abstract_addr("w1s-backlog0"); bind(l2, SA(lz), sizeof lz); listen(l2, 0);
      int c1 = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0), c2 = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0), c3 = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0);
      R("backlog 0: first connect", connect(c1, SA(lz), sizeof lz)); R("backlog 0: second connect", connect(c2, SA(lz), sizeof lz));
      R("backlog 0: accept one", ({ int r = accept(l2, 0, 0); r >= 0; })); R("backlog 0: connect after accept", connect(c3, SA(lz), sizeof lz));
      int l3 = socket(AF_UNIX, ty, 0); struct sockaddr_un l3a = abstract_addr("w1s-backlog2"); bind(l3, SA(l3a), sizeof l3a); listen(l3, 2);
      int ok = 0, firstfail = 0; for (int i = 0; i < 6; i++) { int cl = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0); if (connect(cl, SA(l3a), sizeof l3a) == 0) ok++; else if (!firstfail) firstfail = errno; }
      R("backlog 2: connects accepted", ok); R("backlog 2: first failure errno", firstfail);
      R("backlog -1 then listen ok", listen(l3, -1));
      { int l5 = socket(AF_UNIX, ty, 0); struct sockaddr_un l5a = abstract_addr("w1s-backlog-neg"); bind(l5, SA(l5a), sizeof l5a); listen(l5, -1); int many = 0;
        for (int i = 0; i < 40; i++) { int cl = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0); if (connect(cl, SA(l5a), sizeof l5a) == 0) many++; }
        R("backlog -1: connects accepted (no accept)", many); }
      { chdir("/tmp"); unlink("w1s-rel-sock"); struct sockaddr_un ra = path_addr("w1s-rel-sock"); int rl = socket(AF_UNIX, ty, 0);
        R("bind a relative name", bind(rl, SA(ra), sizeof ra)); listen(rl, 1); R("sockname of a relative name", nm(rl, &un, 0)); printf("  name kept as given %d\n", strcmp(un.sun_path, "w1s-rel-sock") == 0);
        int rc = socket(AF_UNIX, ty, 0); R("connect by the relative name", connect(rc, SA(ra), sizeof ra)); struct sockaddr_un aa = path_addr("/tmp/w1s-rel-sock"); R("connect by the absolute name", connect(socket(AF_UNIX, ty, 0), SA(aa), sizeof aa));
        unlink("w1s-rel-sock"); chdir("/"); }
      { int pa = socket(AF_UNIX, ty, 0); int one = 1; setsockopt(pa, SOL_SOCKET, SO_PASSCRED, &one, sizeof one); struct sockaddr_un pl = abstract_addr("w1s-pc-listener"); int pl_fd = socket(AF_UNIX, ty, 0); bind(pl_fd, SA(pl), sizeof pl); listen(pl_fd, 1);
        R("passcred socket before connect: name length", nm(pa, &un, 0)); R("connect with SO_PASSCRED set", connect(pa, SA(pl), sizeof pl)); R("autobound by the connect: name length", nm(pa, &un, 0)); printf("  abstract %d\n", un.sun_path[0] == 0); }
      // closing the listener
      int l4 = socket(AF_UNIX, ty, 0); struct sockaddr_un l4a = abstract_addr("w1s-closelisten"); bind(l4, SA(l4a), sizeof l4a); listen(l4, 3);
      int p1 = socket(AF_UNIX, ty | SOCK_NONBLOCK, 0); connect(p1, SA(l4a), sizeof l4a); close(l4);
      R("pending client read after listener close", read(p1, buf, 4)); R("pending client write after listener close", send(p1, "x", 1, MSG_NOSIGNAL));
      R("connect after listener closed", connect(socket(AF_UNIX, ty, 0), SA(l4a), sizeof l4a));
      R("rebind closed abstract name", bind(socket(AF_UNIX, ty, 0), SA(l4a), sizeof l4a));
      unlink("/tmp/w1s-reg");
    } else {
      R("listen dgram", listen(d, 1)); R("accept dgram", accept(d, 0, 0));
      R("connect dgram to unbound-name", connect(e, SA(ab2), sizeof ab2));
      R("dgram connect bound fs", connect(e, SA(fs), sizeof fs)); R("dgram connect again", connect(e, SA(fs), sizeof fs));
      R("dgram peername len", nm(e, &un, 1)); printf("  path ok %d\n", strcmp(un.sun_path, fs.sun_path) == 0);
      R("dgram send to peer", send(e, "ab", 2, 0)); R("recv at peer", recv(d, buf, 64, MSG_DONTWAIT));
      R("dgram disconnect AF_UNSPEC", ({ struct sockaddr sa; memset(&sa, 0, sizeof sa); connect(e, &sa, sizeof sa); }));
      R("peername after disconnect", nm(e, &un, 1));
      R("send after disconnect", send(e, "ab", 2, MSG_NOSIGNAL));
      R("sendto fs name", sendto(e, "ab", 2, 0, SA(fs), sizeof fs));
      R("sendto unbound abstract", sendto(e, "ab", 2, 0, SA(ab2), sizeof ab2));
      { int pd = socket(AF_UNIX, SOCK_DGRAM, 0); int one = 1; setsockopt(pd, SOL_SOCKET, SO_PASSCRED, &one, sizeof one); R("dgram passcred sendto: autobinds", sendto(pd, "z", 1, 0, SA(fs), sizeof fs)); R("  name length", nm(pd, &un, 0)); recv(d, buf, 64, MSG_DONTWAIT); }
      struct sockaddr_un gone = path_addr("/tmp/w1s-gone"); R("sendto missing path", sendto(e, "ab", 2, 0, SA(gone), sizeof gone));
      R("sendto bad family", sendto(e, "ab", 2, 0, SA(bad), sizeof bad));
      R("connect missing path", connect(e, SA(gone), sizeof gone));
      R("connect stream-bound name", ({ int s = socket(AF_UNIX, SOCK_STREAM, 0); struct sockaddr_un q = abstract_addr("w1s-dg-st"); bind(s, SA(q), sizeof q); listen(s, 1); connect(e, SA(q), sizeof q); }));
      R("dgram bound sockname after sendto", nm(e, &un, 0));
      R("sendto autobinds? (passcred off)", nm(e, &un, 0));
      R("recvfrom sender name len", ({ int s = socket(AF_UNIX, SOCK_DGRAM, 0); struct sockaddr_un q = abstract_addr("w1s-dg-snd"); bind(s, SA(q), sizeof q); sendto(s, "z", 1, 0, SA(fs), sizeof fs); struct sockaddr_un from; socklen_t l = sizeof from; recvfrom(d, buf, 64, 0, SA(from), &l); l; }));
      R("recvfrom unbound sender len", ({ int s = socket(AF_UNIX, SOCK_DGRAM, 0); sendto(s, "z", 1, 0, SA(fs), sizeof fs); struct sockaddr_un from; socklen_t l = sizeof from; recvfrom(d, buf, 64, 0, SA(from), &l); l; }));
      R("close receiver then send", ({ close(d); send(e, "ab", 2, MSG_NOSIGNAL); }));
      R("sendto closed receiver's path", sendto(e, "ab", 2, 0, SA(fs), sizeof fs));
      R("node survives close", stat(fs.sun_path, &st));
      R("connect to node of closed", connect(c, SA(fs), sizeof fs));
      R("bind over node of closed", bind(socket(AF_UNIX, ty, 0), SA(fs), sizeof fs));
    }
    unlink(fs.sun_path); unlink(fs2.sun_path);
    R("rebind after unlink", bind(socket(AF_UNIX, ty, 0), SA(fs), sizeof fs));
    unlink(fs.sun_path);
    // unlink while bound: the name is gone, a new socket may take it
    int u1 = socket(AF_UNIX, ty, 0), u2 = socket(AF_UNIX, ty, 0), u3 = socket(AF_UNIX, ty, 0);
    bind(u1, SA(fs), sizeof fs); if (stream) listen(u1, 1); unlink(fs.sun_path);
    R("connect after unlink", connect(u2, SA(fs), sizeof fs)); R("bind same name after unlink", bind(u3, SA(fs), sizeof fs));
    R("sockname of unlinked", nm(u1, &un, 0));
    unlink(fs.sun_path);
    // rename keeps the socket reachable
    if (stream) {
      int r1 = socket(AF_UNIX, ty, 0); struct sockaddr_un o = path_addr("/tmp/w1s-old"), n = path_addr("/tmp/w1s-new"); unlink(o.sun_path); unlink(n.sun_path);
      bind(r1, SA(o), sizeof o); listen(r1, 1); rename(o.sun_path, n.sun_path);
      R("connect via renamed path", connect(socket(AF_UNIX, ty, 0), SA(n), sizeof n)); R("connect via old path", connect(socket(AF_UNIX, ty, 0), SA(o), sizeof o));
      R("sockname after rename", nm(r1, &un, 0)); printf("  old name kept %d\n", strcmp(un.sun_path, o.sun_path) == 0);
      unlink(n.sun_path);
    }
  }
  printf("== socket(2) arguments\n");
  R("type 3 (raw) is dgram", ({ int s = socket(AF_UNIX, 3, 0); int v = -1; socklen_t l = sizeof v; if (s >= 0) getsockopt(s, SOL_SOCKET, SO_TYPE, &v, &l); s >= 0 ? v : -errno; }));
  R("type 4 (rdm)", socket(AF_UNIX, 4, 0)); R("type 6", socket(AF_UNIX, 6, 0)); R("type 0", socket(AF_UNIX, 0, 0)); R("protocol 1", socket(AF_UNIX, SOCK_STREAM, 1));
  R("bad flag", socket(AF_UNIX, SOCK_STREAM | 0x10000, 0)); R("family 0", socket(0, SOCK_STREAM, 0)); R("family 255", socket(255, SOCK_STREAM, 0));
  R("socketpair dgram", ({ int sv[2]; int r = socketpair(AF_UNIX, SOCK_DGRAM, 0, sv); r; })); R("socketpair raw", ({ int sv[2]; socketpair(AF_UNIX, 3, 0, sv); }));
  R("socketpair type 4", ({ int sv[2]; socketpair(AF_UNIX, 4, 0, sv); })); R("socketpair protocol 1", ({ int sv[2]; socketpair(AF_UNIX, SOCK_STREAM, 1, sv); }));
  R("socketpair names len", ({ int sv[2]; socketpair(AF_UNIX, SOCK_STREAM, 0, sv); struct sockaddr_un x; nm(sv[0], &x, 0) * 100 + nm(sv[0], &x, 1); }));
  return 0;
}
