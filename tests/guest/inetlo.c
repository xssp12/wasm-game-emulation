// Loopback-only inet sockets: TCP and UDP over 127.0.0.1 and ::1, in-kernel, no host network.
// Deterministic output (no ports, no timing). Expected output: inetlo.native.txt (what Linux prints natively, in a network namespace that has only lo).
//   gcc -O1 -static -no-pie -o inetlo inetlo.c
#include <errno.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#define R(name, expr) do { errno = 0; long r_ = (long)(expr); int e_ = errno; printf("%-28s %ld", name, r_); if (r_ < 0) printf(" errno %d", e_); printf("\n"); } while (0)
static struct sockaddr_in v4(const char *ip, int port) { struct sockaddr_in a; memset(&a, 0, sizeof a); a.sin_family = AF_INET; a.sin_port = htons(port); inet_pton(AF_INET, ip, &a.sin_addr); return a; }
static struct sockaddr_in6 v6(const char *ip, int port) { struct sockaddr_in6 a; memset(&a, 0, sizeof a); a.sin6_family = AF_INET6; a.sin6_port = htons(port); inet_pton(AF_INET6, ip, &a.sin6_addr); return a; }
static void tcp(int family, const char *lo) {
  printf("-- tcp %s\n", family == AF_INET ? "v4" : "v6");
  struct sockaddr_in a4 = v4(lo, 0); struct sockaddr_in6 a6 = v6(lo, 0);
  struct sockaddr *ad = family == AF_INET ? (void *)&a4 : (void *)&a6; socklen_t al = family == AF_INET ? sizeof a4 : sizeof a6;
  int l = socket(family, SOCK_STREAM, 0);
  R("listen-unbound-ok", 0); // placeholder line keeps both families aligned
  R("bind", bind(l, ad, al)); socklen_t n = al; R("getsockname", getsockname(l, ad, &n)); printf("sockname-len-ok %d port-set %d\n", n == al, family == AF_INET ? ntohs(a4.sin_port) > 32767 : ntohs(a6.sin6_port) > 32767);
  int d = socket(family, SOCK_STREAM, 0); R("bind-in-use", bind(d, ad, al));
  R("listen", listen(l, 4));
  int c = socket(family, SOCK_STREAM, 0); R("connect", connect(c, ad, al));
  struct pollfd p = {l, POLLIN, 0}; R("poll-listener-readable", poll(&p, 1, 0));
  struct sockaddr_storage peer; socklen_t pl = sizeof peer; int s = accept(l, (void *)&peer, &pl); R("accept>=0", s >= 0); printf("peer-family-ok %d\n", ((struct sockaddr *)&peer)->sa_family == family);
  R("accept-empty-blocking-nb", ({ fcntl(l, F_SETFL, O_NONBLOCK); accept(l, 0, 0); }));
  R("send", send(c, "hello", 5, 0)); char b[32]; R("recv", recv(s, b, sizeof b, 0)); printf("data %.5s\n", b);
  R("recv-empty-nonblock", ({ fcntl(s, F_SETFL, O_NONBLOCK); recv(s, b, sizeof b, 0); }));
  R("shutdown-wr", shutdown(c, SHUT_WR)); R("recv-eof", recv(s, b, sizeof b, 0));
  R("send-after-shutdown", send(c, "x", 1, MSG_NOSIGNAL)); R("reply", send(s, "back", 4, 0)); R("recv-reply", recv(c, b, sizeof b, 0));
  struct sockaddr_storage q; socklen_t ql = sizeof q; R("getpeername", getpeername(c, (void *)&q, &ql));
  R("connect-again", connect(c, ad, al));
  close(s); R("recv-eof-after-close", recv(c, b, sizeof b, 0));
  close(c); close(d); close(l);
  int x = socket(family, SOCK_STREAM, 0); R("connect-refused", connect(x, ad, al));
  R("getpeername-unconnected", getpeername(x, (void *)&q, &ql)); R("send-unconnected", send(x, "x", 1, MSG_NOSIGNAL)); close(x);
}
static void udp(int family, const char *lo) {
  printf("-- udp %s\n", family == AF_INET ? "v4" : "v6");
  struct sockaddr_in a4 = v4(lo, 0); struct sockaddr_in6 a6 = v6(lo, 0);
  struct sockaddr *ad = family == AF_INET ? (void *)&a4 : (void *)&a6; socklen_t al = family == AF_INET ? sizeof a4 : sizeof a6;
  int r = socket(family, SOCK_DGRAM, 0), t = socket(family, SOCK_DGRAM, 0);
  R("bind", bind(r, ad, al)); socklen_t n = al; getsockname(r, ad, &n);
  R("sendto-before-bind", sendto(t, "ping", 4, 0, ad, al));
  char b[32]; struct sockaddr_storage from; socklen_t fl = sizeof from;
  R("recvfrom", recvfrom(r, b, sizeof b, 0, (void *)&from, &fl)); printf("data %.4s from-family-ok %d\n", b, ((struct sockaddr *)&from)->sa_family == family);
  R("reply-to-sender", sendto(r, "pong", 4, 0, (void *)&from, fl)); R("recv-reply", recv(t, b, sizeof b, 0));
  R("recv-empty", ({ fcntl(r, F_SETFL, O_NONBLOCK); recv(r, b, sizeof b, 0); }));
  R("send-no-dest", send(r, "x", 1, 0));
  R("connect", connect(t, ad, al)); R("send-connected", send(t, "abc", 3, 0)); R("recv-connected", recv(r, b, sizeof b, 0));
  R("dgram-boundary", ({ send(t, "12", 2, 0); send(t, "345", 3, 0); recv(r, b, sizeof b, 0); }));
  R("dgram-truncate", ({ char s2[2]; recv(r, s2, 2, 0); }));
  int dup = socket(family, SOCK_DGRAM, 0); R("bind-in-use", bind(dup, ad, al));
  int one = 1; setsockopt(dup, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one); setsockopt(r, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one); close(dup);
  close(r); close(t);
}
int main(void) {
  tcp(AF_INET, "127.0.0.1"); tcp(AF_INET6, "::1"); udp(AF_INET, "127.0.0.1"); udp(AF_INET6, "::1");
  printf("-- refusal\n");
  struct sockaddr_in o = v4("10.1.2.3", 9); struct sockaddr_in6 o6 = v6("2001:db8::1", 9);
  int s = socket(AF_INET, SOCK_STREAM, 0); R("bind-nonloopback-v4", bind(s, (void *)&o, sizeof o));
  int s6 = socket(AF_INET6, SOCK_STREAM, 0); R("bind-nonloopback-v6", bind(s6, (void *)&o6, sizeof o6));
  struct sockaddr_in lo = v4("127.0.0.7", 0); int s7 = socket(AF_INET, SOCK_STREAM, 0); R("bind-127.0.0.7", bind(s7, (void *)&lo, sizeof lo));
  R("socket-raw", socket(AF_INET, SOCK_RAW, 1)); R("socket-bad-proto", socket(AF_INET, SOCK_STREAM, 17));
  printf("done\n"); return 0;
}
