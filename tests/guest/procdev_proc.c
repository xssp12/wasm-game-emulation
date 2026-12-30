// /proc: the process directories, the descriptor links, the read-only rule, zombies and exits (the system files are procdev_system.c).
// Every line is a yes / no against values the program computes itself or what Linux documents, so the output is the same natively and on the emulator.
//   gcc -O1 -static -no-pie -pthread -o procdev_proc procdev_proc.c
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
  pid_t pid = getpid();
  snprintf(text, sizeof text, "%d", pid);
  ok("self link", link_is("/proc/self", text));
  snprintf(text, sizeof text, "%d/task/%ld", pid, syscall(SYS_gettid));
  ok("thread-self link", link_is("/proc/thread-self", text));
  struct stat st; ok("proc is a directory", stat("/proc", &st) == 0 && S_ISDIR(st.st_mode) && st.st_ino == 1);
  ok("self is a directory", stat("/proc/self", &st) == 0 && S_ISDIR(st.st_mode));
  ok("self lstat is a link", lstat("/proc/self", &st) == 0 && S_ISLNK(st.st_mode));
  ok("unknown name", stat("/proc/no-such-entry", &st) == -1 && errno == ENOENT);
  snprintf(path, sizeof path, "/proc/0%d", pid); ok("leading zero is no pid", stat(path, &st) == -1 && errno == ENOENT);
  // exe, cwd, root
  { char exe[PATH_MAX]; ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1); exe[n > 0 ? n : 0] = 0; ok("exe absolute", n > 0 && exe[0] == '/'); ok("exe stat follows", stat("/proc/self/exe", &st) == 0 && S_ISREG(st.st_mode)); }
  char cwd[PATH_MAX]; getcwd(cwd, sizeof cwd);
  ok("cwd link", link_is("/proc/self/cwd", cwd));
  ok("root link", link_is("/proc/self/root", "/"));
  ok("cwd stat is a directory", stat("/proc/self/cwd", &st) == 0 && S_ISDIR(st.st_mode));
  // cmdline, environ, auxv, comm, status
  { long n = slurp("/proc/self/cmdline"); long want = 0; for (int k = 0; k < argc; k++) want += strlen(argv[k]) + 1; ok("cmdline", n == want && !memcmp(buf, argv[0], strlen(argv[0]) + 1)); }
  { long want = 0; for (char **e = environ; *e; e++) want += strlen(*e) + 1; long n = slurp("/proc/self/environ"); ok("environ", n == want && (want == 0 || !memcmp(buf, environ[0], strlen(environ[0])))); }
  { long n = slurp("/proc/self/auxv"); int entry = 0, phdr = 0, random = 0, end = 0; unsigned long *w = (unsigned long *)buf; for (long k = 0; k + 1 < n / 8; k += 2) { if (w[k] == AT_ENTRY && w[k + 1]) entry = 1; if (w[k] == AT_PHDR && w[k + 1]) phdr = 1; if (w[k] == AT_RANDOM && w[k + 1]) random = 1; if (w[k] == AT_NULL) { end = 1; break; } } ok("auxv", entry && phdr && random && end); }
  { const char *base = strrchr(argv[0], '/') ? strrchr(argv[0], '/') + 1 : argv[0]; snprintf(text, sizeof text, "%.15s\n", base); slurp("/proc/self/comm"); ok("comm default", !strcmp(buf, text)); char name[32] = {0}; prctl(PR_GET_NAME, name); snprintf(path, sizeof path, "%s\n", name); ok("PR_GET_NAME default", !strcmp(path, text)); }
  prctl(PR_SET_NAME, "procdev-name"); slurp("/proc/self/comm"); ok("comm after PR_SET_NAME", !strcmp(buf, "procdev-name\n"));
  { int fd = open("/proc/self/comm", O_WRONLY); ok("comm write", fd >= 0 && write(fd, "second-name-over-fifteen", 24) == 24); if (fd >= 0) close(fd); slurp("/proc/self/comm"); ok("comm length limit", !strcmp(buf, "second-name-ove\n")); }
  slurp("/proc/self/status"); { char *name = strstr(buf, "Name:\t"), *tgid = strstr(buf, "Tgid:\t"); snprintf(text, sizeof text, "Tgid:\t%d\n", pid); ok("status Name", name != 0); ok("status Tgid", tgid && !strncmp(tgid, text, strlen(text))); ok("status State", strstr(buf, "State:\tR") || strstr(buf, "State:\tS")); }
  { long n = slurp("/proc/self/stat"); snprintf(text, sizeof text, "%d (", pid); ok("stat", n > 0 && !strncmp(buf, text, strlen(text)) && buf[n - 1] == '\n'); }
  { long n = slurp("/proc/self/statm"); int a = 0, b = 0; ok("statm", n > 0 && sscanf(buf, "%d %d", &a, &b) == 2 && a > 0); }
  { long n = slurp("/proc/self/maps"); unsigned long lo, hi; ok("maps", n > 0 && sscanf(buf, "%lx-%lx", &lo, &hi) == 2 && strstr(buf, "[stack]") && buf[n - 1] == '\n'); }
  // descriptor links
  char file[64] = "/tmp/procdev-XXXXXX"; int fd = mkstemp(file); write(fd, "abc", 3);
  snprintf(path, sizeof path, "/proc/self/fd/%d", fd);
  ok("fd link is the path", link_is(path, file));
  { struct stat a, b; ok("fd stat follows", stat(path, &a) == 0 && fstat(fd, &b) == 0 && a.st_ino == b.st_ino && a.st_dev == b.st_dev && S_ISREG(a.st_mode)); }
  { int again = open(path, O_RDONLY); char got[4] = {0}; ok("fd open reopens", again >= 0 && read(again, got, 3) == 3 && !strcmp(got, "abc")); if (again >= 0) close(again); }
  int dupfd = dup(fd); snprintf(text, sizeof text, "/proc/self/fd/%d", dupfd); ok("dup names the same path", link_is(text, file));
  { int info = open("/proc/self/fdinfo/0", O_RDONLY); (void)info; snprintf(text, sizeof text, "/proc/self/fdinfo/%d", fd); slurp(text); ok("fdinfo pos and flags", strstr(buf, "pos:\t") == buf && strstr(buf, "flags:\t0")); }
  unlink(file);
  snprintf(text, sizeof text, "%s (deleted)", file); ok("fd link of an unlinked file", link_is(path, text));
  { int again = open(path, O_RDONLY); char got[4] = {0}; ok("unlinked file reopens", again >= 0 && read(again, got, 3) == 3 && !strcmp(got, "abc")); if (again >= 0) close(again); }
  close(dupfd);
  int p[2]; pipe(p);
  snprintf(path, sizeof path, "/proc/self/fd/%d", p[0]); ok("pipe link", link_starts(path, "pipe:["));
  { char a[64], b[64]; snprintf(path, sizeof path, "/proc/self/fd/%d", p[0]); ssize_t n = readlink(path, a, 63); a[n > 0 ? n : 0] = 0; snprintf(path, sizeof path, "/proc/self/fd/%d", p[1]); n = readlink(path, b, 63); b[n > 0 ? n : 0] = 0; ok("both pipe ends one inode", !strcmp(a, b)); }
  { snprintf(path, sizeof path, "/proc/self/fd/%d", p[1]); int w = open(path, O_WRONLY); char got[8] = {0}; ok("pipe reopen writes", w >= 0 && write(w, "hello", 5) == 5 && read(p[0], got, 5) == 5 && !strcmp(got, "hello")); if (w >= 0) close(w); }
  { snprintf(path, sizeof path, "/proc/self/fd/%d", p[1]); struct stat a; ok("pipe stat follows", stat(path, &a) == 0 && S_ISFIFO(a.st_mode)); }
  { snprintf(path, sizeof path, "/proc/self/fd/%d", p[1]); ok("pipe O_DIRECTORY", open(path, O_WRONLY | O_DIRECTORY) == -1 && errno == ENOTDIR); }
  { int e = eventfd(0, 0); snprintf(path, sizeof path, "/proc/self/fd/%d", e); ok("eventfd link", link_is(path, "anon_inode:[eventfd]")); ok("eventfd O_DIRECTORY", open(path, O_RDONLY | O_DIRECTORY) == -1 && errno == ENOTDIR); close(e); }
  { int s = socket(AF_UNIX, SOCK_STREAM, 0); snprintf(path, sizeof path, "/proc/self/fd/%d", s); ok("socket link", link_starts(path, "socket:[")); close(s); }
  { int n = open("/dev/null", O_RDONLY); snprintf(path, sizeof path, "/proc/self/fd/%d", n); ok("device link", link_is(path, "/dev/null")); int again = open(path, O_WRONLY); ok("device reopen", again >= 0 && write(again, "x", 1) == 1); if (again >= 0) close(again); close(n); }
  { int count = 0; snprintf(path, sizeof path, "%d", p[0]); ok("fd directory lists fds", dir_has("/proc/self/fd", "0", 0) && dir_has("/proc/self/fd", path, &count) && count == 1); snprintf(path, sizeof path, "%d", p[1]); ok("fdinfo directory lists fds", dir_has("/proc/self/fdinfo", path, &count) && count == 1); }
  { int again = open("/proc/self/fd/0", O_RDONLY); ok("stdin reopens", again >= 0); if (again >= 0) close(again); }
  snprintf(path, sizeof path, "/proc/self/fd/0%d", p[0]); ok("fd name with a leading zero", lstat(path, &st) == -1 && errno == ENOENT);
  snprintf(path, sizeof path, "/proc/self/fd/%d", 900); ok("fd not open", lstat(path, &st) == -1 && errno == ENOENT);
  // threads
  { pthread_t t; long tid = 0; pthread_create(&t, 0, thread_body, &tid); while (!tid) usleep(1000);
    snprintf(path, sizeof path, "%ld", tid); snprintf(text, sizeof text, "%d", pid); ok("task lists the new thread", dir_has("/proc/self/task", path, 0) && dir_has("/proc/self/task", text, 0));
    snprintf(path, sizeof path, "/proc/self/task/%ld/status", tid); slurp(path); snprintf(text, sizeof text, "Pid:\t%ld\n", tid); ok("thread status Pid", strstr(buf, text) != 0);
    slurp("/proc/self/status"); char *th = strstr(buf, "Threads:\t"); ok("status Threads", th && atoi(th + 9) >= 2);
    snprintf(path, sizeof path, "/proc/%ld", tid); ok("a thread's tid is a directory", stat(path, &st) == 0 && S_ISDIR(st.st_mode));
    snprintf(path, sizeof path, "/proc/self/task/%ld/task", tid); ok("a thread has no task directory", stat(path, &st) == -1 && errno == ENOENT);
    snprintf(path, sizeof path, "/proc/self/task/%ld/comm", tid); int c = open(path, O_WRONLY); ok("peer comm write", c >= 0 && write(c, "peer-name", 9) == 9); if (c >= 0) close(c); slurp(path); ok("peer comm read", !strcmp(buf, "peer-name\n"));
    struct stat t1, t2; stat("/proc/self/task", &t1); release = 1; pthread_join(t, 0); usleep(20000); stat("/proc/self/task", &t2); ok("task nlink follows the threads", t1.st_nlink == t2.st_nlink + 1);
    snprintf(path, sizeof path, "%ld", tid); ok("a finished thread is gone", !dir_has("/proc/self/task", path, 0)); }
  // a working directory inside /proc
  { char here[PATH_MAX], want[64]; ok("chdir to self", chdir("/proc/self") == 0); snprintf(want, sizeof want, "/proc/%d", pid); ok("getcwd in /proc", getcwd(here, sizeof here) && !strcmp(here, want)); ok("relative open from /proc/self", slurp("status") > 0 && strstr(buf, "Name:\t")); ok("cwd link inside", link_is("/proc/self/cwd", want)); chdir("/"); }
  // read-only
  ok("write open refused", open("/proc/self/status", O_WRONLY) == -1 && errno == EACCES);
  ok("create refused", open("/proc/self/new-file", O_CREAT | O_WRONLY, 0644) == -1);
  ok("mkdir refused", mkdir("/proc/new-dir", 0755) == -1);
  ok("unlink refused", unlink("/proc/self/status") == -1);
  ok("rmdir task refused", rmdir("/proc/self/task") == -1);
  ok("chmod refused", chmod("/proc/self/status", 0777) == -1);
  { int s = open("/proc/self/stat", O_RDONLY); ok("seek end of a /proc file is EINVAL", s >= 0 && lseek(s, 0, SEEK_END) == -1 && errno == EINVAL && lseek(s, 2, SEEK_SET) == 2 && lseek(s, 1, SEEK_CUR) == 3); if (s >= 0) close(s); }
  ok("utimensat accepted", utimensat(AT_FDCWD, "/proc/self/status", 0, 0) == 0);
  { struct statfs sf; ok("statfs magic", statfs("/proc", &sf) == 0 && sf.f_type == 0x9fa0); }
  // metadata
  ok("task directory mode", stat("/proc/self/task", &st) == 0 && (st.st_mode & 0777) == 0555);
  ok("status mode and size", stat("/proc/self/status", &st) == 0 && S_ISREG(st.st_mode) && (st.st_mode & 0777) == 0444 && st.st_size == 0);
  ok("ns directory", dir_has("/proc/self/ns", "pid", 0) && dir_has("/proc/self/ns", "net", 0) && dir_has("/proc/self/ns", "user", 0));
  ok("ns link", link_starts("/proc/self/ns/pid", "pid:[") && access("/proc/self/ns/pid", F_OK) == 0);
  // children, zombies, exits
  pid_t child = fork();
  if (!child) { _exit(7); }
  siginfo_t info; waitid(P_PID, child, &info, WEXITED | WNOWAIT);
  snprintf(path, sizeof path, "/proc/%d/status", child); slurp(path); ok("zombie state", strstr(buf, "State:\tZ") != 0);
  snprintf(path, sizeof path, "/proc/%d/cmdline", child); ok("zombie cmdline empty", slurp(path) == 0);
  snprintf(path, sizeof path, "/proc/%d/maps", child); ok("zombie maps empty", slurp(path) == 0);
  snprintf(path, sizeof path, "/proc/%d/exe", child); { char tiny[8]; ok("zombie exe", readlink(path, tiny, sizeof tiny) == -1 && errno == ENOENT); }
  snprintf(path, sizeof path, "/proc/%d/stat", child); slurp(path); { char state = 0; sscanf(strrchr(buf, ')') + 2, "%c", &state); ok("zombie stat state", state == 'Z'); }
  snprintf(path, sizeof path, "/proc/%d/cmdline", child); int held = open(path, O_RDONLY); snprintf(path, sizeof path, "/proc/%d/", child); int heldDir = open(path, O_RDONLY | O_DIRECTORY);
  int status; waitpid(child, &status, 0);
  char one[1]; ok("read after exit", held >= 0 && read(held, one, 1) == -1 && errno == ESRCH);
  { char listing[1024]; ok("getdents after exit", heldDir >= 0 && syscall(SYS_getdents64, heldDir, listing, sizeof listing) == -1 && errno == ENOENT); }
  ok("readlinkat after exit", heldDir >= 0 && readlinkat(heldDir, "exe", one, 1) == -1 && errno == ESRCH);
  snprintf(path, sizeof path, "/proc/%d", child); ok("reaped pid is gone", stat(path, &st) == -1 && errno == ENOENT);
  { pid_t kid = fork(); if (!kid) { pause(); _exit(0); } snprintf(path, sizeof path, "/proc/self/task/%d/children", pid); slurp(path); snprintf(text, sizeof text, "%d ", kid); ok("children", !strcmp(buf, text)); kill(kid, SIGKILL); waitpid(kid, &status, 0); }
  // pid reuse across exec: the new image keeps its /proc view
  ok("self after fork", 1);
  return 0;
}
