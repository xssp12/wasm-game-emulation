// recv(MSG_WAITALL) on an AF_UNIX stream: the call returns the part that arrived when the peer ends its
// writing (shutdown or close), returns the whole count when it is there, waits for a late sender, and reports the part at SO_RCVTIMEO.
// Expected output: unixeof.native.txt (this host, Linux).
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/wait.h>

static void pair(int sv[2]) { if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) != 0) { perror("socketpair"); _exit(1); } }

int main(void) {
  char in[16];
  int sv[2];
  ssize_t n;

  pair(sv);                                                        // (a) a short send, then shutdown(SHUT_WR)
  send(sv[0], "xy", 2, 0); shutdown(sv[0], SHUT_WR);
  n = recv(sv[1], in, 10, MSG_WAITALL);
  printf("a shutdown: %zd %.*s\n", n, (int)(n > 0 ? n : 0), in);
  close(sv[0]); close(sv[1]);

  pair(sv);                                                        // (b) a short send, then close()
  send(sv[0], "pq", 2, 0); close(sv[0]);
  n = recv(sv[1], in, 10, MSG_WAITALL);
  printf("b close: %zd %.*s\n", n, (int)(n > 0 ? n : 0), in);
  close(sv[1]);

  pair(sv);                                                        // (c) two sends that together make the count
  send(sv[0], "abcd", 4, 0); send(sv[0], "efghij", 6, 0);
  n = recv(sv[1], in, 10, MSG_WAITALL);
  printf("c whole: %zd %.*s\n", n, (int)(n > 0 ? n : 0), in);
  close(sv[0]); close(sv[1]);

  pair(sv);                                                        // (d) the rest comes from a child 100 ms later
  send(sv[0], "12", 2, 0);
  pid_t child = fork();
  if (child == 0) { usleep(100000); send(sv[0], "34567890", 8, 0); _exit(0); }
  n = recv(sv[1], in, 10, MSG_WAITALL);
  printf("d late: %zd %.*s\n", n, (int)(n > 0 ? n : 0), in);
  waitpid(child, NULL, 0);
  close(sv[0]); close(sv[1]);

  pair(sv);                                                        // (e) SO_RCVTIMEO 200 ms reports the part
  struct timeval tv = {0, 200000};
  setsockopt(sv[1], SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  send(sv[0], "zz", 2, 0);
  n = recv(sv[1], in, 10, MSG_WAITALL);
  printf("e timeout: %zd %.*s\n", n, (int)(n > 0 ? n : 0), in);
  close(sv[0]); close(sv[1]);
  return 0;
}
