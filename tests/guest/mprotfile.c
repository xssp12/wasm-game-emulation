// mprotect over part of a private file mapping, as program loaders do it. Writes a 3-page file in /tmp,
// maps it MAP_PRIVATE read-write, protects the middle page read-only, then reads one byte of each page and writes the first page. Prints
// each result and exits 0.
//   gcc -O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -nostdlib -static-pie -fPIE -fno-asynchronous-unwind-tables -o mprotfile mprotfile.c
typedef unsigned long u64;
static long sys(long n, long a, long b, long c, long d, long e, long f) {
  long r; register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
  __asm__ volatile("syscall" : "=a"(r) : "0"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory"); return r;
}
static char out[512]; static int at;
static void text(const char *s) { while (*s) out[at++] = *s++; }
static void num(long v) { char d[24]; int n = 0; if (v < 0) { out[at++] = '-'; v = -v; } do d[n++] = '0' + v % 10; while (v /= 10); while (n) out[at++] = d[--n]; }
static char page[4096];
__attribute__((force_align_arg_pointer)) void entry(void) {
  const char *path = "/tmp/mprotfile.bin";
  long fd = sys(2, (long)path, 0102 | 01000, 0600, 0, 0, 0);               // open O_CREAT | O_RDWR | O_TRUNC
  for (int p = 0; p < 3; p++) { for (int n = 0; n < 4096; n++) page[n] = (char)(p * 16 + 1); sys(1, fd, (long)page, 4096, 0, 0, 0); }
  char *m = (char *)sys(9, 0, 3 * 4096, 3, 2, fd, 0);                     // mmap PROT_READ|PROT_WRITE, MAP_PRIVATE
  text("mmap "); num((long)m < 0 ? (long)m : 0); text("\n");
  long r = sys(10, (long)(m + 4096), 4096, 1, 0, 0, 0);                    // mprotect the middle page PROT_READ
  text("mprotect "); num(r); text("\n");
  text("bytes "); num(m[0]); text(" "); num(m[4096]); text(" "); num(m[8192]); text("\n");
  m[0] = 99; text("written "); num(m[0]); text("\n");
  sys(11, (long)m, 3 * 4096, 0, 0, 0, 0); sys(3, fd, 0, 0, 0, 0, 0); sys(87, (long)path, 0, 0, 0, 0, 0);
  sys(1, 1, (long)out, at, 0, 0, 0);
  sys(60, 0, 0, 0, 0, 0, 0);
}
__asm__(".text\n.globl _start\n_start:\n\tcall entry\n");
