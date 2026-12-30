// Loopback-only inet sockets, second guest: socket options and ioctls, control messages of a datagram (TOS, TTL, PKTINFO),
// sendmmsg / recvmmsg, MSG_PEEK / MSG_TRUNC / MSG_WAITALL, poll flags after a half-close, a port held by TIME_WAIT, the interface list.
// Deterministic output; expected output = what Linux prints natively with only lo (inetctl.native.txt).   gcc -O1 -static -no-pie -o inetctl inetctl.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <net/if.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>
#include <arpa/inet.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-30s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static int geti(int s, int level, int name) { int v = -12345; socklen_t l = sizeof v; if (getsockopt(s, level, name, &v, &l) < 0) return -1000 - errno; return v; }
static int seti(int s, int level, int name, int v) { return setsockopt(s, level, name, &v, sizeof v) < 0 ? -1000 - errno : 0; }
static struct sockaddr_in v4(const char *ip, int port) { struct sockaddr_in a; memset(&a, 0, sizeof a); a.sin_family = AF_INET; a.sin_port = htons(port); inet_pton(AF_INET, ip, &a.sin_addr); return a; }
static struct sockaddr_in6 v6(const char *ip, int port) { struct sockaddr_in6 a; memset(&a, 0, sizeof a); a.sin6_family = AF_INET6; a.sin6_port = htons(port); inet_pton(AF_INET6, ip, &a.sin6_addr); return a; }
int main(void) {
  int t = socket(AF_INET, SOCK_STREAM, 0), u = socket(AF_INET, SOCK_DGRAM, 0), t6 = socket(AF_INET6, SOCK_STREAM, 0);
  printf("-- options\n");
  R("so_type tcp/udp", geti(t, SOL_SOCKET, SO_TYPE) * 10 + geti(u, SOL_SOCKET, SO_TYPE));
  R("so_domain v4/v6", geti(t, SOL_SOCKET, SO_DOMAIN) * 100 + geti(t6, SOL_SOCKET, SO_DOMAIN));
  R("so_protocol tcp/udp", geti(t, SOL_SOCKET, SO_PROTOCOL) * 100 + geti(u, SOL_SOCKET, SO_PROTOCOL));
  R("keepidle default", geti(t, IPPROTO_TCP, TCP_KEEPIDLE)); R("keepidle 0", seti(t, IPPROTO_TCP, TCP_KEEPIDLE, 0)); R("keepidle 32767", seti(t, IPPROTO_TCP, TCP_KEEPIDLE, 32767)); R("keepidle read", geti(t, IPPROTO_TCP, TCP_KEEPIDLE));
  R("keepcnt 128", seti(t, IPPROTO_TCP, TCP_KEEPCNT, 128)); R("nodelay", seti(t, IPPROTO_TCP, TCP_NODELAY, 1) + geti(t, IPPROTO_TCP, TCP_NODELAY));
  R("quickack default", geti(t, IPPROTO_TCP, TCP_QUICKACK)); R("linger2 default", geti(t, IPPROTO_TCP, TCP_LINGER2)); R("linger2 -5", seti(t, IPPROTO_TCP, TCP_LINGER2, -5) + geti(t, IPPROTO_TCP, TCP_LINGER2));
  R("ttl default 64", geti(u, IPPROTO_IP, IP_TTL)); R("ttl 0", seti(u, IPPROTO_IP, IP_TTL, 0)); R("ttl 256", seti(u, IPPROTO_IP, IP_TTL, 256)); R("ttl 77", seti(u, IPPROTO_IP, IP_TTL, 77) + geti(u, IPPROTO_IP, IP_TTL));
  R("tos set/get", seti(u, IPPROTO_IP, IP_TOS, 0xC0) + geti(u, IPPROTO_IP, IP_TOS)); R("tclass 256 v6", seti(t6, IPPROTO_IPV6, IPV6_TCLASS, 256));
  R("hoplimit 0 v6", seti(t6, IPPROTO_IPV6, IPV6_UNICAST_HOPS, 0)); R("v6only on v4 socket", geti(t, IPPROTO_IPV6, IPV6_V6ONLY)); R("v6only default", geti(t6, IPPROTO_IPV6, IPV6_V6ONLY));
  R("tcp level on udp (get)", geti(u, IPPROTO_TCP, TCP_NODELAY)); R("tcp level on udp (set)", seti(u, IPPROTO_TCP, TCP_NODELAY, 1));
  R("rcvbuf 0 -> min", seti(u, SOL_SOCKET, SO_RCVBUF, 0) + geti(u, SOL_SOCKET, SO_RCVBUF)); R("rcvbufforce", seti(u, SOL_SOCKET, SO_RCVBUFFORCE, 1));
  R("lowat", seti(u, SOL_SOCKET, SO_RCVLOWAT, 100) + geti(u, SOL_SOCKET, SO_RCVLOWAT)); R("passcred", geti(u, SOL_SOCKET, SO_PASSCRED));
  R("get unknown name", geti(u, SOL_SOCKET, 9999)); R("get unknown level", geti(u, 12345, 1));
  struct linger lg = {1, 5}; setsockopt(t, SOL_SOCKET, SO_LINGER, &lg, sizeof lg); struct linger gl = {0, 0}; socklen_t gll = sizeof gl; getsockopt(t, SOL_SOCKET, SO_LINGER, &gl, &gll); R("linger roundtrip", gl.l_onoff * 100 + gl.l_linger + gll * 1000);
  { struct sockaddr_storage un; memset(&un, 0, sizeof un); int u6 = socket(AF_INET6, SOCK_DGRAM, 0); R("bind AF_UNSPEC on v6", bind(u6, (void *)&un, sizeof un));
    struct timeval neg = {-1, 0}; int ur = socket(AF_INET, SOCK_DGRAM, 0); char nb[4]; R("negative rcvtimeo set", setsockopt(ur, SOL_SOCKET, SO_RCVTIMEO, &neg, sizeof neg)); R("read after negative rcvtimeo", read(ur, nb, 4)); }
  printf("-- ioctl\n");
  struct ifconf ic; struct ifreq ir[4]; memset(&ic, 0, sizeof ic); R("ifconf length", ioctl(u, SIOCGIFCONF, &ic) + ic.ifc_len);
  ic.ifc_len = sizeof ir; ic.ifc_req = ir; R("ifconf", ioctl(u, SIOCGIFCONF, &ic)); printf("ifconf entries %zu name %s addr %s\n", ic.ifc_len / sizeof(struct ifreq), ir[0].ifr_name, inet_ntoa(((struct sockaddr_in *)&ir[0].ifr_addr)->sin_addr));
  struct ifreq r1; memset(&r1, 0, sizeof r1); strcpy(r1.ifr_name, "lo"); R("ifindex", ioctl(u, SIOCGIFINDEX, &r1)); printf("index %d\n", r1.ifr_ifindex);
  strcpy(r1.ifr_name, "nosuch0"); R("ifindex nosuch", ioctl(u, SIOCGIFINDEX, &r1));
  int on = 1; R("fioasync", ioctl(u, FIOASYNC, &on)); R("o_async flag", (fcntl(u, F_GETFL) & O_ASYNC) != 0); R("fioasync null", ioctl(u, FIOASYNC, NULL));
  printf("-- the same ioctls on AF_UNIX sockets\n");
  {
    int sv[2]; socketpair(AF_UNIX, SOCK_STREAM, 0, sv); int n = -1; write(sv[0], "hello", 5); R("unix fionread", ioctl(sv[1], FIONREAD, &n)); printf("unix bytes %d\n", n);
    struct ifconf uc; struct ifreq ur[2]; memset(&uc, 0, sizeof uc); uc.ifc_len = sizeof ur; uc.ifc_req = ur; R("unix ifconf", ioctl(sv[0], SIOCGIFCONF, &uc)); printf("unix ifconf %zu %s\n", uc.ifc_len / sizeof(struct ifreq), ur[0].ifr_name);
    int on2 = 1; R("unix fioasync", ioctl(sv[0], FIOASYNC, &on2)); R("unix fioasync null", ioctl(sv[0], FIOASYNC, NULL)); int own = 0; R("unix fiogetown", ioctl(sv[0], FIOGETOWN, &own)); printf("owner %d\n", own);
    int dg[2]; socketpair(AF_UNIX, SOCK_DGRAM, 0, dg); write(dg[0], "ab", 2); write(dg[0], "cdef", 4); R("unix dgram fionread", ioctl(dg[1], FIONREAD, &n)); printf("dgram bytes %d\n", n);
  }
  printf("-- datagram control messages\n");
  for (int fam = 0; fam < 2; fam++) {
    int r = socket(fam ? AF_INET6 : AF_INET, SOCK_DGRAM, 0), c = socket(fam ? AF_INET6 : AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in a4 = v4("127.0.0.1", 0); struct sockaddr_in6 a6 = v6("::1", 0); void *ad = fam ? (void *)&a6 : (void *)&a4; socklen_t al = fam ? sizeof a6 : sizeof a4;
    bind(r, ad, al); getsockname(r, ad, &al); connect(c, ad, al);
    if (fam) { seti(r, IPPROTO_IPV6, IPV6_RECVTCLASS, 1); seti(r, IPPROTO_IPV6, IPV6_RECVHOPLIMIT, 1); seti(r, IPPROTO_IPV6, IPV6_RECVPKTINFO, 1); seti(c, IPPROTO_IPV6, IPV6_TCLASS, 0x20); seti(c, IPPROTO_IPV6, IPV6_UNICAST_HOPS, 42); }
    else { seti(r, IPPROTO_IP, IP_RECVTOS, 1); seti(r, IPPROTO_IP, IP_RECVTTL, 1); seti(r, IPPROTO_IP, IP_PKTINFO, 1); seti(c, IPPROTO_IP, IP_TOS, 0x10); seti(c, IPPROTO_IP, IP_TTL, 21); }
    seti(r, SOL_SOCKET, SO_TIMESTAMP, 1);
    send(c, "cm", 2, 0);
    char data[8], ctl[256]; struct iovec iv = {data, sizeof data}; struct msghdr m; memset(&m, 0, sizeof m); m.msg_iov = &iv; m.msg_iovlen = 1; m.msg_control = ctl; m.msg_controllen = sizeof ctl;
    R(fam ? "v6 recvmsg" : "v4 recvmsg", recvmsg(r, &m, 0));
    for (struct cmsghdr *h = CMSG_FIRSTHDR(&m); h; h = CMSG_NXTHDR(&m, h)) {
      int val = -1; if (h->cmsg_len >= CMSG_LEN(1)) val = h->cmsg_len == CMSG_LEN(1) ? *(unsigned char *)CMSG_DATA(h) : *(int *)CMSG_DATA(h);
      printf("  cmsg level %d type %d len %zu%s\n", h->cmsg_level, h->cmsg_type, (size_t)h->cmsg_len, (h->cmsg_level == SOL_SOCKET) ? "" : ""); if (h->cmsg_level != SOL_SOCKET && !(h->cmsg_type == 8 || h->cmsg_type == 50)) printf("    value %d\n", val);
    }
    printf("  controllen %zu\n", (size_t)m.msg_controllen);
    struct iovec iv2 = {data, sizeof data}; struct msghdr m2; memset(&m2, 0, sizeof m2); m2.msg_iov = &iv2; m2.msg_iovlen = 1;
    char over[24] = {0}; struct cmsghdr *oc = (struct cmsghdr *)over; oc->cmsg_len = CMSG_LEN(1); oc->cmsg_level = fam ? IPPROTO_IPV6 : IPPROTO_IP; oc->cmsg_type = fam ? IPV6_TCLASS : IP_TOS;
    int tcl = 0x44; if (fam) { oc->cmsg_len = CMSG_LEN(4); memcpy(CMSG_DATA(oc), &tcl, 4); } else *(unsigned char *)CMSG_DATA(oc) = 0x44;
    m2.msg_control = over; m2.msg_controllen = fam ? CMSG_SPACE(4) : CMSG_SPACE(1);
    R("sendmsg with tos cmsg", sendmsg(c, &m2, 0)); m.msg_controllen = sizeof ctl; recvmsg(r, &m, 0);
    for (struct cmsghdr *h = CMSG_FIRSTHDR(&m); h; h = CMSG_NXTHDR(&m, h)) if ((fam && h->cmsg_type == IPV6_TCLASS) || (!fam && h->cmsg_type == IP_TOS && h->cmsg_level == IPPROTO_IP)) printf("  overridden tos/tclass %d\n", fam ? *(int *)CMSG_DATA(h) : *(unsigned char *)CMSG_DATA(h));
    close(r); close(c);
  }
  printf("-- batches and flags\n");
  {
    int a = socket(AF_INET, SOCK_DGRAM, 0), b = socket(AF_INET, SOCK_DGRAM, 0); struct sockaddr_in ad = v4("127.0.0.1", 0); socklen_t al = sizeof ad; bind(a, (void *)&ad, sizeof ad); getsockname(a, (void *)&ad, &al); connect(b, (void *)&ad, sizeof ad);
    struct mmsghdr mm[3]; struct iovec iv[3]; char buf[3][8] = {"one", "two", "three"}; memset(mm, 0, sizeof mm);
    for (int i = 0; i < 3; i++) { iv[i].iov_base = buf[i]; iv[i].iov_len = strlen(buf[i]); mm[i].msg_hdr.msg_iov = &iv[i]; mm[i].msg_hdr.msg_iovlen = 1; }
    R("sendmmsg", sendmmsg(b, mm, 3, 0));
    char rb[3][8]; struct mmsghdr rm[3]; struct iovec riv[3]; memset(rm, 0, sizeof rm);
    for (int i = 0; i < 3; i++) { riv[i].iov_base = rb[i]; riv[i].iov_len = 8; rm[i].msg_hdr.msg_iov = &riv[i]; rm[i].msg_hdr.msg_iovlen = 1; }
    R("recvmmsg", recvmmsg(a, rm, 3, 0, NULL)); printf("lens %u %u %u\n", rm[0].msg_len, rm[1].msg_len, rm[2].msg_len);
    send(b, "abcdef", 6, 0); char pk[4]; R("peek", recv(a, pk, 3, MSG_PEEK)); R("trunc returns real length", recv(a, pk, 3, MSG_TRUNC));
    int n = 0; R("fionread empty", ioctl(a, FIONREAD, &n)); send(b, "xyz", 3, 0); ioctl(a, FIONREAD, &n); printf("fionread %d\n", n); recv(a, pk, 4, 0);
    struct timespec bad = {-1, -1}; R("recvmmsg bad timeout", recvmmsg(a, rm, 1, 0, &bad));
    struct timeval now0; R("siocgstamp", ioctl(a, SIOCGSTAMP, &now0) + (now0.tv_sec > 1000000000));
    int e = socket(AF_INET, SOCK_DGRAM, 0); struct timeval none; R("siocgstamp nothing read", ioctl(e, SIOCGSTAMP, &none));
    char e2[1]; struct msghdr mq; memset(&mq, 0, sizeof mq); R("errqueue never blocks", recvmsg(a, &mq, MSG_ERRQUEUE)); (void)e2;
  }
  printf("-- tcp\n");
  {
    int l = socket(AF_INET, SOCK_STREAM, 0); struct sockaddr_in ad = v4("127.0.0.1", 0); socklen_t al = sizeof ad; bind(l, (void *)&ad, sizeof ad); getsockname(l, (void *)&ad, &al); listen(l, 4);
    int c = socket(AF_INET, SOCK_STREAM, 0); connect(c, (void *)&ad, sizeof ad); int s = accept(l, 0, 0);
    struct pollfd p = {s, POLLIN | POLLOUT | POLLRDHUP, 0}; poll(&p, 1, 0); printf("fresh pair revents %x\n", p.revents);
    shutdown(c, SHUT_WR); p.revents = 0; poll(&p, 1, 0); printf("after peer shutdown(wr) revents %x\n", p.revents);
    char b[8]; R("tcp msg_trunc discards", ({ send(s, "12345", 5, 0); recv(c, b, 2, MSG_TRUNC); }));
    R("remaining after trunc", recv(c, b, 8, 0));
    { char z[4] = "zzz"; send(s, "abcd", 4, 0); recv(c, z, 3, MSG_TRUNC); printf("trunc left the buffer alone %d\n", z[0] == 'z'); recv(c, z, 4, 0); }
    R("waitall short writer", ({ send(s, "ab", 2, 0); struct timeval tv = {0, 200000}; setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv); recv(c, b, 8, MSG_WAITALL); }));
    int r = 0; struct sockaddr_in cn; socklen_t cl = sizeof cn; getsockname(c, (void *)&cn, &cl); int port = ntohs(cn.sin_port);
    shutdown(s, SHUT_WR); p.revents = 0; p.fd = s; poll(&p, 1, 0); printf("both shut revents has HUP %d\n", (p.revents & POLLHUP) != 0);
    close(c); close(s); close(l);
    struct sockaddr_in again = v4("127.0.0.1", port); int x = socket(AF_INET, SOCK_STREAM, 0); R("port held by TIME_WAIT", bind(x, (void *)&again, sizeof again)); (void)r;
    {
      int l2 = socket(AF_INET, SOCK_STREAM, 0); struct sockaddr_in a2 = v4("127.0.0.1", 0); socklen_t a2l = sizeof a2; bind(l2, (void *)&a2, sizeof a2); getsockname(l2, (void *)&a2, &a2l); listen(l2, 2);
      int c2 = socket(AF_INET, SOCK_STREAM, 0); connect(c2, (void *)&a2, sizeof a2); int s2 = accept(l2, 0, 0); char cb[16];
      seti(c2, IPPROTO_TCP, TCP_CORK, 1); R("corked send", send(c2, "abc", 3, 0)); R("corked: nothing yet", recv(s2, cb, sizeof cb, MSG_DONTWAIT));
      seti(c2, IPPROTO_TCP, TCP_CORK, 0); R("uncorked: delivered", recv(s2, cb, sizeof cb, 0));
      seti(c2, IPPROTO_TCP, TCP_CORK, 1); send(c2, "de", 2, 0); R("cork timeout delivers", recv(s2, cb, sizeof cb, 0));
      close(c2); close(s2); close(l2);
    }
    int y = socket(AF_INET, SOCK_STREAM, 0); R("selfconnect", ({ struct sockaddr_in z = v4("127.0.0.1", 0); socklen_t zl = sizeof z; bind(y, (void *)&z, sizeof z); getsockname(y, (void *)&z, &zl); connect(y, (void *)&z, sizeof z); }));
    R("selfconnect echo", ({ send(y, "me", 2, 0); recv(y, b, 8, 0); }));
  }
  printf("done\n"); return 0;
}
