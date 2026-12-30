// SCM_CREDENTIALS / SO_PASSCRED / control-buffer rules of AF_UNIX sockets (stream, datagram, seqpacket). Prints only values that do not depend on the run
// (pids are compared with getpid()). The expected output (scmcred.native.txt) is what Linux prints natively.
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <stdlib.h>

static const char *tname(int t) { return t == SOCK_STREAM ? "stream" : t == SOCK_DGRAM ? "dgram" : "seqpacket"; }
static void passcred(int fd, int on) { if (setsockopt(fd, SOL_SOCKET, SO_PASSCRED, &on, sizeof on)) printf("setsockopt failed %d\n", errno); }
static int getpc(int fd) { int v = -7; socklen_t l = sizeof v; if (getsockopt(fd, SOL_SOCKET, SO_PASSCRED, &v, &l)) return -errno; return v; }
static int me_ok(const struct ucred *u) { return u->pid == getpid() && u->uid == getuid() && u->gid == getgid(); }
static const char *who(const struct ucred *u) { return me_ok(u) ? "me" : (u->pid == 0 && u->uid == 65534 && u->gid == 65534) ? "nobody" : "other"; }

// receive with a control buffer of `cap` bytes; prints data length, flags, controllen, and each cmsg (level,type,len / creds owner / fd count)
static void recvshow(const char *label, int fd, size_t want, size_t cap, int flags, int nullctl) {
  char data[256]; char ctl[256]; struct iovec iov = {data, want}; struct msghdr m = {0};
  m.msg_iov = &iov; m.msg_iovlen = 1; m.msg_control = nullctl ? NULL : ctl; m.msg_controllen = cap; memset(ctl, 0, sizeof ctl);
  m.msg_flags = 0;
  ssize_t n = recvmsg(fd, &m, flags | MSG_DONTWAIT);
  printf("%s: n=%zd", label, n);
  if (n < 0) { printf(" errno=%d\n", errno); return; }
  printf(" data=%.*s flags=%#x controllen=%zu", (int)(n < (ssize_t)want ? n : (ssize_t)want), data, m.msg_flags, (size_t)m.msg_controllen);
  if (!nullctl) for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c; c = CMSG_NXTHDR(&m, c)) {
    printf(" [lvl=%d type=%d len=%zu", c->cmsg_level, c->cmsg_type, (size_t)c->cmsg_len);
    if (c->cmsg_type == SCM_CREDENTIALS && c->cmsg_len >= CMSG_LEN(sizeof(struct ucred))) { struct ucred u; memcpy(&u, CMSG_DATA(c), sizeof u); printf(" creds=%s", who(&u)); }
    if (c->cmsg_type == SCM_RIGHTS) { printf(" fds=%zu", (c->cmsg_len - CMSG_LEN(0)) / sizeof(int)); int f; memcpy(&f, CMSG_DATA(c), sizeof f); if (c->cmsg_len >= CMSG_LEN(4)) { printf(" cloexec=%d", fcntl(f, F_GETFD) & FD_CLOEXEC); close(f); } }
    printf("]");
  }
  printf("\n");
}
static void sendplain(int fd, const char *s) { if (send(fd, s, strlen(s), 0) < 0) printf("send failed %d\n", errno); }
static void sendcreds(int fd, const char *s, struct ucred u, int len) {
  struct msghdr m = {0}; char ctl[64]; memset(ctl, 0, sizeof ctl); struct iovec iov = {(void *)s, strlen(s)};
  m.msg_iov = &iov; m.msg_iovlen = 1; m.msg_control = ctl; m.msg_controllen = CMSG_SPACE(len);
  struct cmsghdr *c = CMSG_FIRSTHDR(&m); c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_CREDENTIALS; c->cmsg_len = CMSG_LEN(len); memcpy(CMSG_DATA(c), &u, len > (int)sizeof u ? sizeof u : len);
  ssize_t n = sendmsg(fd, &m, 0); printf("sendmsg creds(len=%d): %zd errno=%d\n", len, n, n < 0 ? errno : 0);
}
static void sendfd(int fd, const char *s, int pass) {
  struct msghdr m = {0}; char ctl[CMSG_SPACE(sizeof(int))]; struct iovec iov = {(void *)s, strlen(s)};
  m.msg_iov = &iov; m.msg_iovlen = 1; m.msg_control = ctl; m.msg_controllen = sizeof ctl;
  struct cmsghdr *c = CMSG_FIRSTHDR(&m); c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_RIGHTS; c->cmsg_len = CMSG_LEN(sizeof(int)); memcpy(CMSG_DATA(c), &pass, sizeof(int));
  ssize_t n = sendmsg(fd, &m, 0); if (n < 0) printf("sendmsg fd failed %d\n", errno);
}
static void pair(int t, int sv[2]) { if (socketpair(AF_UNIX, t, 0, sv)) { printf("socketpair failed %d\n", errno); exit(1); } }

static void one(int t) {
  int sv[2], spare[2]; struct ucred mine = {getpid(), getuid(), getgid()};
  printf("== %s\n", tname(t));
  pair(t, sv); printf("passcred default %d %d\n", getpc(sv[0]), getpc(sv[1]));
  passcred(sv[0], 1); printf("after set: %d %d\n", getpc(sv[0]), getpc(sv[1]));
  passcred(sv[0], 0); printf("after clear: %d %d\n", getpc(sv[0]), getpc(sv[1]));
  { int v = 5; passcred(sv[1], v); printf("value 5 reads back %d\n", getpc(sv[1])); }
  close(sv[0]); close(sv[1]);

  pair(t, sv); sendplain(sv[0], "a"); recvshow("no passcred, plain", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); passcred(sv[1], 1); sendplain(sv[0], "b"); recvshow("recv passcred before send", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); sendplain(sv[0], "c"); passcred(sv[1], 1); recvshow("recv passcred after send", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); passcred(sv[0], 1); sendplain(sv[0], "d"); recvshow("send passcred only", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); passcred(sv[0], 1); sendplain(sv[0], "e"); passcred(sv[1], 1); recvshow("send passcred, recv set after", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); sendcreds(sv[0], "f", mine, sizeof mine); recvshow("explicit creds, no passcred", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); passcred(sv[1], 1); sendcreds(sv[0], "g", mine, sizeof mine); recvshow("explicit creds, passcred", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); sendcreds(sv[0], "g2", mine, sizeof mine); passcred(sv[1], 1); recvshow("explicit creds, passcred set after send", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);
  pair(t, sv); { struct ucred bad = mine; bad.pid = getpid() + 1; sendcreds(sv[0], "h", bad, sizeof bad); bad = mine; bad.uid = 0; sendcreds(sv[0], "h", bad, sizeof bad);
    bad = mine; bad.gid = 0; sendcreds(sv[0], "h", bad, sizeof bad); bad = mine; bad.uid = (uid_t)-1; sendcreds(sv[0], "h", bad, sizeof bad);
    sendcreds(sv[0], "h", mine, 0); sendcreds(sv[0], "h", mine, 8); sendcreds(sv[0], "h", mine, 16); } close(sv[0]); close(sv[1]);

  // truncation of the credentials message
  size_t caps[] = {64, 28 + 4, 32, 28, 20, 16, 15, 8, 0};
  for (size_t i = 0; i < sizeof caps / sizeof *caps; i++) {
    pair(t, sv); passcred(sv[1], 1); sendcreds(sv[0], "i", mine, sizeof mine); char l[40]; snprintf(l, sizeof l, "creds into %zu bytes", caps[i]); recvshow(l, sv[1], 8, caps[i], 0, 0); close(sv[0]); close(sv[1]); }
  pair(t, sv); passcred(sv[1], 1); sendplain(sv[0], "j"); recvshow("creds into NULL control", sv[1], 8, 32, 0, 1); close(sv[0]); close(sv[1]);
  pair(t, sv); sendplain(sv[0], "k"); recvshow("no creds into NULL control", sv[1], 8, 32, 0, 1); close(sv[0]); close(sv[1]);
  pair(t, sv); passcred(sv[1], 1); sendplain(sv[0], "l"); recvshow("peek with passcred", sv[1], 8, 64, MSG_PEEK, 0); recvshow("then read", sv[1], 8, 64, 0, 0); close(sv[0]); close(sv[1]);

  // rights
  pair(t, sv); pair(t, spare);
  sendfd(sv[0], "m", spare[1]); recvshow("rights in 64", sv[1], 8, 64, 0, 0);
  sendfd(sv[0], "n", spare[1]); recvshow("rights in NULL control", sv[1], 8, 32, 0, 1);
  sendfd(sv[0], "o", spare[1]); recvshow("rights in 16", sv[1], 8, 16, 0, 0);
  sendfd(sv[0], "p", spare[1]); recvshow("rights in 8", sv[1], 8, 8, 0, 0);
  sendfd(sv[0], "q", spare[1]); recvshow("rights in 0", sv[1], 8, 0, 0, 0);
  sendfd(sv[0], "r", spare[1]); recvshow("rights cloexec", sv[1], 8, 64, MSG_CMSG_CLOEXEC, 0);
  passcred(sv[1], 1);
  sendfd(sv[0], "s", spare[1]); recvshow("rights+creds in 64", sv[1], 8, 64, 0, 0);
  sendfd(sv[0], "t", spare[1]); recvshow("rights+creds in 40", sv[1], 8, 40, 0, 0);
  sendfd(sv[0], "u", spare[1]); recvshow("rights+creds in 28", sv[1], 8, 28, 0, 0);
  sendfd(sv[0], "v", spare[1]); recvshow("rights+creds in 16", sv[1], 8, 16, 0, 0);
  sendfd(sv[0], "w", spare[1]); recvshow("rights+creds in 8", sv[1], 8, 8, 0, 0);
  sendfd(sv[0], "x", spare[1]); recvshow("rights+creds in 44", sv[1], 8, 44, 0, 0);
  // zero-length receive
  sendfd(sv[0], "y", spare[1]); recvshow("zero-length recv", sv[1], 0, 64, 0, 0); recvshow("then data", sv[1], 8, 64, 0, 0);
  close(sv[0]); close(sv[1]); close(spare[0]); close(spare[1]);
}

static void stream_glue(void) {
  int sv[2]; printf("== stream gluing\n"); pair(SOCK_STREAM, sv);
  sendplain(sv[0], "aa"); passcred(sv[1], 1); sendplain(sv[0], "bb"); sendplain(sv[0], "cc");
  recvshow("glue 1", sv[1], 16, 64, 0, 0); recvshow("glue 2", sv[1], 16, 64, 0, 0);
  passcred(sv[1], 0); sendplain(sv[0], "dd"); passcred(sv[1], 1); sendplain(sv[0], "ee");
  recvshow("glue 3", sv[1], 16, 64, 0, 0); recvshow("glue 4", sv[1], 16, 64, 0, 0);
  close(sv[0]); close(sv[1]);
  // a stream read goes on into a later message that carries descriptors, and ends there
  { int spare[2]; pair(SOCK_STREAM, sv); pair(SOCK_STREAM, spare);
    sendplain(sv[0], "ab"); sendfd(sv[0], "cd", spare[1]); sendplain(sv[0], "ef");
    recvshow("coalesced with rights", sv[1], 16, 64, 0, 0); recvshow("after the rights message", sv[1], 16, 64, 0, 0);
    sendfd(sv[0], "gh", spare[1]); sendplain(sv[0], "ij"); recvshow("rights first", sv[1], 16, 64, 0, 0); recvshow("then plain", sv[1], 16, 64, 0, 0);
    passcred(sv[1], 1); sendplain(sv[0], "kl"); sendfd(sv[0], "mn", spare[1]); recvshow("coalesced with rights and creds", sv[1], 16, 64, 0, 0);
    close(sv[0]); close(sv[1]); close(spare[0]); close(spare[1]); }
  // a child writes, the parent reads with SO_PASSCRED
  pair(SOCK_STREAM, sv); passcred(sv[1], 1);
  pid_t ch = fork(); if (ch == 0) { sendplain(sv[0], "child"); _exit(0); }
  waitpid(ch, NULL, 0);
  { char d[16]; char ctl[64]; struct iovec iov = {d, sizeof d}; struct msghdr m = {0}; m.msg_iov = &iov; m.msg_iovlen = 1; m.msg_control = ctl; m.msg_controllen = sizeof ctl;
    ssize_t n = recvmsg(sv[1], &m, 0); struct cmsghdr *c = CMSG_FIRSTHDR(&m); struct ucred u; memcpy(&u, CMSG_DATA(c), sizeof u);
    printf("child sender: n=%zd pid_is_child=%d pid_is_parent=%d\n", n, u.pid == ch, u.pid == getpid()); }
  close(sv[0]); close(sv[1]);
  // accepted sockets inherit SO_PASSCRED of the listener
  { int l = socket(AF_UNIX, SOCK_STREAM, 0); struct sockaddr_un a = {AF_UNIX}; strcpy(a.sun_path + 1, "scmcred-probe"); passcred(l, 1);
    int rb = bind(l, (void *)&a, sizeof(sa_family_t) + 1 + 13); int rl = listen(l, 2); printf("bind %d listen %d\n", rb, rl);
    int c = socket(AF_UNIX, SOCK_STREAM, 0); int rc = connect(c, (void *)&a, sizeof(sa_family_t) + 1 + 13); printf("connect %d\n", rc);
    int s = accept(l, NULL, NULL); printf("accepted passcred %d client passcred %d\n", getpc(s), getpc(c)); close(s); close(c); close(l); }
}
int main(void) { setvbuf(stdout, NULL, _IOLBF, 0); one(SOCK_STREAM); one(SOCK_DGRAM); one(SOCK_SEQPACKET); stream_glue(); return 0; }
