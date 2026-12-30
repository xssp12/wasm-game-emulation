// capget / capset as an unprivileged user: header versions v1 / v3 / unknown,
// a NULL data pointer, own / other / missing / negative pids, capset with an empty and a non-empty set. Deterministic output.
//   gcc -O1 -static -no-pie -o capx capx.c
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <unistd.h>
struct header { uint32_t version; int pid; };
struct data { uint32_t effective, permitted, inheritable; };
static void show(const char *name, long r, struct header *h, struct data *d, int n) {
  printf("%s r %ld errno %d version %08x", name, r, r < 0 ? errno : 0, h->version);
  for (int k = 0; k < n; k++) printf(" [%x %x %x]", d[k].effective, d[k].permitted, d[k].inheritable);
  printf("\n");
}
int main(void) {
  struct data d[2];
  struct header h;
  for (int k = 0; k < 2; k++) d[k] = (struct data){0xaaaa, 0xbbbb, 0xcccc};
  h = (struct header){0x19980330, 0}; show("get-v1", syscall(SYS_capget, &h, d), &h, d, 2);
  for (int k = 0; k < 2; k++) d[k] = (struct data){0xaaaa, 0xbbbb, 0xcccc};
  h = (struct header){0x20080522, 0}; show("get-v3", syscall(SYS_capget, &h, d), &h, d, 2);
  h = (struct header){0x20071026, 0}; show("get-v2", syscall(SYS_capget, &h, d), &h, d, 2);
  h = (struct header){0x12345678, 0}; show("get-bad", syscall(SYS_capget, &h, d), &h, d, 0);
  h = (struct header){0x12345678, 0}; show("get-bad-null", syscall(SYS_capget, &h, 0), &h, d, 0);
  h = (struct header){0x20080522, 0}; show("get-null", syscall(SYS_capget, &h, 0), &h, d, 0);
  h = (struct header){0x20080522, getpid()}; show("get-self", syscall(SYS_capget, &h, d), &h, d, 2);
  h = (struct header){0x20080522, -1}; show("get-neg", syscall(SYS_capget, &h, d), &h, d, 0);
  h = (struct header){0x20080522, 999999}; show("get-missing", syscall(SYS_capget, &h, d), &h, d, 0);
  h = (struct header){0x20080522, getppid()}; show("get-parent", syscall(SYS_capget, &h, d), &h, d, 2);
  for (int k = 0; k < 2; k++) d[k] = (struct data){0, 0, 0};
  h = (struct header){0x20080522, 0}; show("set-empty", syscall(SYS_capset, &h, d), &h, d, 0);
  d[0].permitted = 1; d[0].effective = 1;
  h = (struct header){0x20080522, 0}; show("set-one", syscall(SYS_capset, &h, d), &h, d, 0);
  h = (struct header){0x20080522, 1}; show("set-other", syscall(SYS_capset, &h, d), &h, d, 0);
  h = (struct header){0x12345678, 0}; show("set-bad", syscall(SYS_capset, &h, d), &h, d, 0);
  return 0;
}
