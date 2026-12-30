// 32-bit probe: write(1, "hi32\n") and exit(7) through int 0x80, no libc.
static long sys3(long n, long a, long b, long c) { long r; __asm__ volatile("int $0x80" : "=a"(r) : "0"(n), "b"(a), "c"(b), "d"(c) : "memory"); return r; }
void _start(void) { sys3(4, 1, (long)"hi32\n", 5); sys3(1, 7, 0, 0); for (;;) {} }
