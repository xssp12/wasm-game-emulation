// A very small C library for test programs: start-up, printf with %s %d %u %x %llx %016llx %.nf, malloc that never frees, memory functions.
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
static long sys(long n, long a, long b, long c) {
#ifdef __x86_64__
  long r; __asm__ volatile("syscall" : "=a"(r) : "a"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory"); return r;
#else
  long r; __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r;
#endif
}
#ifdef __x86_64__
enum { WRITE = 1, BRK = 12, EXIT = 231 };
__asm__(".globl _start\n_start: xor %ebp,%ebp\n mov (%rsp),%rdi\n lea 8(%rsp),%rsi\n and $-16,%rsp\n call begin\n hlt\n");
#else
enum { WRITE = 4, BRK = 45, EXIT = 252 };
__asm__(".globl _start\n_start: xor %ebp,%ebp\n mov %esp,%ecx\n and $-16,%esp\n sub $8,%esp\n lea 4(%ecx),%eax\n push %eax\n push (%ecx)\n call begin\n hlt\n");
#endif
int main(int, char **);
void exit(int c) { for (;;) sys(EXIT, c, 0, 0); }
__attribute__((used)) void begin(long argc, char **argv) { exit(main((int)argc, argv)); }
void *stdout, *stderr;
void *memcpy(void *restrict d, const void *restrict s, size_t n) {
  char *a = d; const char *b = s;
  typedef long long v2 __attribute__((vector_size(16), aligned(1), may_alias));
  for (; n >= 64; n -= 64, a += 64, b += 64) { v2 w = ((v2 *)b)[0], x = ((v2 *)b)[1], y = ((v2 *)b)[2], z = ((v2 *)b)[3]; ((v2 *)a)[0] = w; ((v2 *)a)[1] = x; ((v2 *)a)[2] = y; ((v2 *)a)[3] = z; }
  for (; n >= 16; n -= 16, a += 16, b += 16) *(v2 *)a = *(v2 *)b;
  while (n--) *a++ = *b++;
  return d;
}
void *memmove(void *d, const void *s, size_t n) { char *a = d; const char *b = s; if (a <= b) return memcpy(d, s, n); while (n--) a[n] = b[n]; return d; }
void *memset(void *d, int c, size_t n) { char *a = d; while (n--) { *a++ = c; __asm__ volatile(""); } return d; }
int memcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = a, *y = b; typedef unsigned long w __attribute__((aligned(1), may_alias));
  for (; n >= sizeof(w); n -= sizeof(w), x += sizeof(w), y += sizeof(w)) if (*(w *)x != *(w *)y) break;
  for (; n; n--, x++, y++) if (*x != *y) return *x - *y;
  return 0;
}
size_t strlen(const char *s) { size_t n = 0; while (s[n]) n++; return n; }
int strcmp(const char *a, const char *b) { while (*a && *a == *b) a++, b++; return (unsigned char)*a - (unsigned char)*b; }
long atol(const char *s) { long v = 0; int neg = *s == '-'; if (neg) s++; while (*s >= '0' && *s <= '9') v = v * 10 + *s++ - '0'; return neg ? -v : v; }
long __isoc23_strtol(const char *s, char **e, int b) { (void)e; (void)b; return atol(s); }
int atoi(const char *s) { return atol(s); }
void *malloc(size_t n) { static uintptr_t top; if (!top) top = sys(BRK, 0, 0, 0); uintptr_t p = (top + 15) & ~15ul; top = p + n; return sys(BRK, top, 0, 0) == (long)top ? (void *)p : 0; }
void free(void *p) { (void)p; }
void *aligned_alloc(size_t a, size_t n) { (void)a; return malloc(n); }
void *calloc(size_t a, size_t b) { return malloc(a * b); }
static int print(int fd, const char *f, va_list v) {
  char out[1024]; int n = 0;
  for (; *f && n < 900; f++) {
    if (*f != '%') { out[n++] = *f; continue; }
    int zero = 0, width = 0, prec = -1, l = 0; f++;
    if (*f == '0') zero = 1, f++; while (*f >= '0' && *f <= '9') width = width * 10 + *f++ - '0';
    if (*f == '.') { prec = 0; f++; while (*f >= '0' && *f <= '9') prec = prec * 10 + *f++ - '0'; }
    while (*f == 'l' || *f == 'z') l += *f == 'z' ? (sizeof(long) == 8) : 1, f++;
    char t[64]; int m = 0;
    switch (*f) {
      case 's': { const char *s = va_arg(v, const char *); while (*s && n < 900) out[n++] = *s++; continue; }
      case 'c': out[n++] = va_arg(v, int); continue;
      case 'd': case 'u': case 'x': {
        unsigned long long u; int neg = 0;
        if (*f == 'd') { long long d = l > 1 ? va_arg(v, long long) : l ? va_arg(v, long) : va_arg(v, int); neg = d < 0; u = neg ? -d : d; } else u = l > 1 ? va_arg(v, unsigned long long) : l ? va_arg(v, unsigned long) : va_arg(v, unsigned);
        int base = *f == 'x' ? 16 : 10; do t[m++] = "0123456789abcdef"[u % base]; while (u /= base); if (neg) t[m++] = '-'; break;
      }
      case 'f': { double d = va_arg(v, double); if (d < 0) out[n++] = '-', d = -d; if (prec < 0) prec = 6; unsigned long long p = 1; for (int k = 0; k < prec; k++) p *= 10; unsigned long long u = (unsigned long long)(d * p + 0.5); for (int k = 0; k < prec; k++) { t[m++] = '0' + u % 10; u /= 10; } if (prec) t[m++] = '.'; do t[m++] = '0' + u % 10; while (u /= 10); break; }
      default: out[n++] = *f; continue;
    }
    while (m < width) t[m++] = zero ? '0' : ' ';
    while (m) out[n++] = t[--m];
  }
  return sys(WRITE, fd, (long)out, n);
}
int printf(const char *f, ...) { va_list v; va_start(v, f); int r = print(1, f, v); va_end(v); return r; }
int fprintf(void *file, const char *f, ...) { va_list v; va_start(v, f); int r = print(file == &stdout ? 1 : 2, f, v); va_end(v); return r; }
int puts(const char *s) { return printf("%s\n", s); }
int putchar(int c) { char b = c; sys(WRITE, 1, (long)&b, 1); return c; }
