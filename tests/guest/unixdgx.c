// AF_UNIX datagram and seqpacket sockets: a datagram socket bound to a path receives
// from a socket that connect()s to it and from one that sendto()s it without connecting; recvfrom names the sender (bound or not);
// message boundaries hold; connect to a missing path is ENOENT; a seqpacket listener accepts a connection and keeps boundaries.
// Deterministic output (paths under a fresh directory in /tmp).
//   gcc -O1 -static -no-pie -o unixdgx unixdgx.c
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
static struct sockaddr_un at(const char *dir, const char *name) { struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX; snprintf(a.sun_path, sizeof a.sun_path, "%s/%s", dir, name); return a; }
static void line(const char *name, long r) { printf("%s r %ld errno %d\n", name, r, r < 0 ? errno : 0); }
int main(void) {
  char dir[] = "/tmp/unixdgxXXXXXX"; if (!mkdtemp(dir)) return 2;
  struct sockaddr_un srv = at(dir, "srv"), cli = at(dir, "cli"), none = at(dir, "none");
  int s = socket(AF_UNIX, SOCK_DGRAM, 0); line("bind-srv", bind(s, (void *)&srv, sizeof srv));
  int c = socket(AF_UNIX, SOCK_DGRAM, 0); line("connect", connect(c, (void *)&srv, sizeof srv));
  line("send-1", send(c, "one", 3, 0)); line("send-2", send(c, "second", 6, 0));
  char b[64]; struct sockaddr_un from; socklen_t len = sizeof from;
  long n = recvfrom(s, b, sizeof b, 0, (void *)&from, &len); printf("recv %ld '%.*s' fromlen-unbound %d\n", n, (int)(n > 0 ? n : 0), b, (int)len);
  n = recv(s, b, 3, 0); printf("recv-trunc %ld '%.*s'\n", n, (int)(n > 0 ? n : 0), b);
  int u = socket(AF_UNIX, SOCK_DGRAM, 0); line("bind-cli", bind(u, (void *)&cli, sizeof cli));
  line("sendto", sendto(u, "hello", 5, 0, (void *)&srv, sizeof srv));
  len = sizeof from; memset(&from, 0, sizeof from); n = recvfrom(s, b, sizeof b, 0, (void *)&from, &len);
  printf("recvfrom %ld '%.*s' from-cli %d\n", n, (int)(n > 0 ? n : 0), b, !strcmp(from.sun_path, cli.sun_path));
  line("reply", sendto(s, "back", 4, 0, (void *)&from, len)); n = recv(u, b, sizeof b, 0); printf("reply-recv %ld '%.*s'\n", n, (int)(n > 0 ? n : 0), b);
  int d = socket(AF_UNIX, SOCK_DGRAM, 0); line("connect-missing", connect(d, (void *)&none, sizeof none)); line("send-unconnected", send(d, "x", 1, 0));
  struct sockaddr_un sp = at(dir, "seq"); int l = socket(AF_UNIX, SOCK_SEQPACKET, 0); line("seq-bind", bind(l, (void *)&sp, sizeof sp)); line("seq-listen", listen(l, 4));
  int k = socket(AF_UNIX, SOCK_SEQPACKET, 0); line("seq-connect", connect(k, (void *)&sp, sizeof sp)); int a = accept(l, 0, 0); printf("seq-accept %d\n", a >= 0);
  line("seq-send-1", send(k, "ab", 2, 0)); line("seq-send-2", send(k, "cde", 3, 0));
  n = recv(a, b, sizeof b, 0); printf("seq-recv %ld '%.*s'\n", n, (int)(n > 0 ? n : 0), b); n = recv(a, b, sizeof b, 0); printf("seq-recv %ld '%.*s'\n", n, (int)(n > 0 ? n : 0), b);
  unlink(srv.sun_path); unlink(cli.sun_path); unlink(sp.sun_path); rmdir(dir);
  return 0;
}
