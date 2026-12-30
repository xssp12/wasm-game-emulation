// /dev memory devices: stat, lseek, pread, pwrite, preadv, write on /dev/null, zero, full, random, urandom.
// Every line is a yes / no against what Linux documents (drivers/char/mem.c, random.c), so the output is the same natively and on the emulator.
//   gcc -O1 -static -no-pie -o procdev_dev procdev_dev.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/uio.h>
#include <unistd.h>
static int ok(const char *name, int yes) { printf("%s %d\n", name, yes); return yes; }
static int dev(const char *path, int flags) { int fd = open(path, flags); return fd; }
int main(void) {
  const char *names[] = {"null", "zero", "full", "random", "urandom"};
  const int minors[] = {3, 5, 7, 8, 9};
  char path[64], line[64], buf[16];
  for (int k = 0; k < 5; k++) {
    snprintf(path, sizeof path, "/dev/%s", names[k]);
    struct stat st; int s = stat(path, &st);
    snprintf(line, sizeof line, "%s stat", names[k]);
    ok(line, s == 0 && S_ISCHR(st.st_mode) && major(st.st_rdev) == 1 && (int)minor(st.st_rdev) == minors[k] && (st.st_mode & 0777) == 0666);
    int fd = dev(path, O_RDWR);
    snprintf(line, sizeof line, "%s open rdwr", names[k]);
    if (!ok(line, fd >= 0)) continue;
    int zeroLike = k < 3;
    snprintf(line, sizeof line, "%s lseek set", names[k]);
    ok(line, lseek(fd, 123, SEEK_SET) == 0);
    snprintf(line, sizeof line, "%s lseek cur", names[k]);
    ok(line, lseek(fd, -10, SEEK_CUR) == 0);
    snprintf(line, sizeof line, "%s lseek end", names[k]);
    ok(line, lseek(fd, 0, SEEK_END) == 0);
    memset(buf, 0x55, sizeof buf);
    ssize_t r = pread(fd, buf, 4, 1000);
    snprintf(line, sizeof line, "%s pread", names[k]);
    ok(line, k == 0 ? r == 0 : r == 4);
    if (k == 1 || k == 2) { snprintf(line, sizeof line, "%s pread zeros", names[k]); ok(line, !memcmp(buf, "\0\0\0\0", 4) && buf[4] == 0x55); }
    ssize_t w = pwrite(fd, "abcd", 4, 77);
    snprintf(line, sizeof line, "%s pwrite", names[k]);
    if (k == 2) ok(line, w == -1 && errno == ENOSPC); else ok(line, w == 4);
    w = write(fd, "abcd", 4);
    snprintf(line, sizeof line, "%s write", names[k]);
    if (k == 2) ok(line, w == -1 && errno == ENOSPC); else ok(line, w == 4);
    struct iovec iov[2] = {{buf, 2}, {buf + 8, 2}};
    r = preadv(fd, iov, 2, 5);
    snprintf(line, sizeof line, "%s preadv", names[k]);
    ok(line, k == 0 ? r == 0 : r == 4);
    r = pread(fd, buf, 4, -1);
    snprintf(line, sizeof line, "%s pread negative offset", names[k]);
    ok(line, r == -1 && errno == EINVAL);
    (void)zeroLike;
    close(fd);
  }
  // the same device by another name
  int a = dev("/dev//null", O_RDONLY), b = dev("/dev/./zero", O_RDONLY);
  ok("alias null", a >= 0 && read(a, buf, 1) == 0);
  ok("alias zero", b >= 0 && read(b, buf, 1) == 1 && buf[0] == 0);
  int d = open("/dev", O_RDONLY | O_DIRECTORY), c = d >= 0 ? openat(d, "null", O_WRONLY) : -1;
  ok("openat null", c >= 0 && write(c, "x", 1) == 1);
  // pipes stay streams
  int p[2]; if (pipe(p) == 0) {
    ok("pipe lseek ESPIPE", lseek(p[0], 0, SEEK_CUR) == -1 && errno == ESPIPE);
    ok("pipe pread ESPIPE", pread(p[0], buf, 1, 0) == -1 && errno == ESPIPE);
    ok("pipe pwrite ESPIPE", pwrite(p[1], "x", 1, 0) == -1 && errno == ESPIPE);
  }
  // /dev/tty is a character node of rw-rw-rw-; the sandbox has no controlling terminal, so its open is not asserted
  { struct stat st; ok("tty stat", stat("/dev/tty", &st) == 0 && S_ISCHR(st.st_mode) && (st.st_mode & 0777) == 0666); }
  return 0;
}
