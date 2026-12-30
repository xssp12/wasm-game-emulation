// /proc system files: cpuinfo, meminfo, uptime, loadavg, stat, version, cmdline, devices, filesystems, mounts, mountinfo, sys/*.
// Every line is a yes / no against values the program computes itself or what Linux documents, so the output is the same natively and on the emulator.
//   gcc -O1 -static -no-pie -pthread -o procdev_system procdev_system.c
#define _GNU_SOURCE
#include <dirent.h>
#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
static char buf[1 << 16];
static void ok(const char *name, int yes) { printf("%s %d\n", name, yes != 0); }
static long slurp(const char *path) { int fd = open(path, O_RDONLY); if (fd < 0) return -errno; long n = 0, r; while ((r = read(fd, buf + n, sizeof buf - 1 - n)) > 0) n += r; close(fd); buf[n] = 0; return n; }
static int link_is(const char *path, const char *want) { char out[PATH_MAX + 64]; ssize_t n = readlink(path, out, sizeof out - 1); if (n < 0) return 0; out[n] = 0; return !strcmp(out, want); }
static int link_starts(const char *path, const char *prefix) { char out[PATH_MAX + 64]; ssize_t n = readlink(path, out, sizeof out - 1); if (n < 0) return 0; out[n] = 0; return !strncmp(out, prefix, strlen(prefix)); }
static int dir_has(const char *path, const char *name, int *count) { DIR *d = opendir(path); if (!d) return 0; struct dirent *e; int found = 0, seen = 0; while ((e = readdir(d))) { if (!strcmp(e->d_name, name)) { found = 1; seen++; } } closedir(d); if (count) *count = seen; return found; }
static int numeric_file(const char *path) { if (slurp(path) <= 0) return 0; char *end; strtol(buf, &end, 10); return end != buf && (*end == '\n' || *end == 0); }
static volatile int release;
static void *thread_body(void *arg) { long *tid = arg; *tid = syscall(SYS_gettid); while (!release) usleep(1000); return 0; }
int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);   // a crash keeps the lines before it
  char path[PATH_MAX + 64], text[PATH_MAX + 64];
  pid_t pid = getpid(); (void)pid;
  // system files
  { long n = slurp("/proc/cpuinfo"); ok("cpuinfo fields", n > 0 && strstr(buf, "processor") && strstr(buf, "vendor_id") && strstr(buf, "model name") && strstr(buf, "flags") && strstr(buf, " sse2") && strstr(buf, "cpu MHz") && strstr(buf, "bogomips")); }
  { long a = slurp("/proc/cpuinfo"); char first[4096]; memcpy(first, buf, a < 4095 ? a + 1 : 4096); long b = slurp("/proc/cpuinfo"); ok("cpuinfo stable", a == b && !memcmp(first, buf, a < 4095 ? a : 4095)); }
  { long n = slurp("/proc/meminfo"); ok("meminfo", n > 0 && strstr(buf, "MemTotal:") && strstr(buf, "MemFree:") && buf[n - 1] == '\n'); }
  { slurp("/proc/uptime"); double u0 = atof(buf); usleep(1100000); slurp("/proc/uptime"); double u1 = atof(buf); ok("uptime advances", u1 >= u0 + 0.99 && u1 < u0 + 59.99); }
  { long n = slurp("/proc/loadavg"); double x; int running, total, last; ok("loadavg", n > 0 && buf[n - 1] == '\n' && sscanf(buf, "%lf %lf %lf %d/%d %d", &x, &x, &x, &running, &total, &last) == 6); }
  { long n = slurp("/proc/stat"); ok("stat cpu line", n > 0 && !strncmp(buf, "cpu ", 4) && strstr(buf, "\nintr ") && strstr(buf, "\nctxt ") && strstr(buf, "\nbtime ") && strstr(buf, "\nprocesses ") && strstr(buf, "\nprocs_running ") && strstr(buf, "\nsoftirq ") && buf[n - 1] == '\n'); }
  { slurp("/proc/stat"); unsigned long u0, n0, s0, i0; sscanf(buf, "cpu %lu %lu %lu %lu", &u0, &n0, &s0, &i0); struct timespec t = {0, 300000000}; nanosleep(&t, 0); slurp("/proc/stat"); unsigned long u1, n1, s1, i1; sscanf(buf, "cpu %lu %lu %lu %lu", &u1, &n1, &s1, &i1); ok("stat idle time accrues while asleep", i1 > i0 && u1 >= u0 && n1 >= n0 && s1 >= s0); }
  { struct utsname u; uname(&u); long n = slurp("/proc/sys/kernel/hostname"); snprintf(text, sizeof text, "%s\n", u.nodename); ok("hostname matches uname", n > 0 && !strcmp(buf, text)); n = slurp("/proc/sys/kernel/domainname"); snprintf(text, sizeof text, "%s\n", u.domainname); ok("domainname matches uname", n > 0 && !strcmp(buf, text)); n = slurp("/proc/sys/kernel/osrelease"); snprintf(text, sizeof text, "%s\n", u.release); ok("osrelease matches uname", n > 0 && !strcmp(buf, text)); n = slurp("/proc/version"); snprintf(text, sizeof text, "%s version ", u.sysname); ok("version", n > 0 && !strncmp(buf, text, strlen(text))); }
  { slurp("/proc/sys/kernel/random/uuid"); char a[64]; strcpy(a, buf); slurp("/proc/sys/kernel/random/uuid"); ok("uuid", strlen(a) == 37 && strlen(buf) == 37 && strcmp(a, buf) && a[8] == '-' && a[14] == '4'); }
  ok("sys numbers", numeric_file("/proc/sys/vm/max_map_count") && numeric_file("/proc/sys/vm/mmap_min_addr") && numeric_file("/proc/sys/vm/overcommit_memory") && numeric_file("/proc/sys/kernel/cap_last_cap") && numeric_file("/proc/sys/kernel/overflowuid") && numeric_file("/proc/sys/kernel/randomize_va_space"));
  { slurp("/proc/sys/fs/file-nr"); long before; sscanf(buf, "%ld", &before); int many[100]; for (int k = 0; k < 100; k++) many[k] = open("/dev/null", O_RDONLY); slurp("/proc/sys/fs/file-nr"); long during; sscanf(buf, "%ld", &during); for (int k = 0; k < 100; k++) close(many[k]); slurp("/proc/sys/fs/file-nr"); long after; sscanf(buf, "%ld", &after); ok("file-nr tracks open files", during >= before + 50 && after <= during - 50); }
  ok("mounts link", link_is("/proc/mounts", "self/mounts"));
  { slurp("/proc/self/mounts"); ok("mounts has proc", strstr(buf, " /proc proc ") != 0); slurp("/proc/self/mountinfo"); ok("mountinfo has proc", strstr(buf, " /proc ") && strstr(buf, " - proc proc ")); }
  ok("filesystems", slurp("/proc/filesystems") > 0 && strstr(buf, "proc"));
  ok("devices", slurp("/proc/devices") > 0 && !strncmp(buf, "Character devices:\n", 19) && strstr(buf, "\n\nBlock devices:\n") && strstr(buf, "1 mem\n"));
  ok("cmdline file", slurp("/proc/cmdline") > 0);
  return 0;
}
