// Guest stores into code, the harder forms: (1) ONE `rep movsb` rewrites two
// functions on two pages of an RWX mapping, both called before and after; (2) a store into a never-touched page of an RWX mapping is
// seen by a forked child. Deterministic output.
//   gcc -O1 -static -no-pie -o smcrep smcrep.c
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

static void put(uint8_t *at, int value) {   // mov eax, value; ret
  const uint8_t code[] = {0xb8, (uint8_t)value, 0, 0, 0, 0xc3};
  memcpy(at, code, sizeof code);
}

int main(void) {
  uint8_t *p = mmap(0, 8192, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) return 2;
  put(p + 0x100, 1);
  put(p + 0x1100, 1);
  int (*a)(void) = (int (*)(void))(p + 0x100), (*b)(void) = (int (*)(void))(p + 0x1100);
  int a1 = a(), b1 = b();
  uint8_t *image = malloc(0x1010);
  memcpy(image, p + 0x100, 0x1010);
  put(image, 2);
  put(image + 0x1000, 2);
  uint8_t *to = p + 0x100, *from = image;
  size_t count = 0x1010;
  __asm__ volatile("rep movsb" : "+D"(to), "+S"(from), "+c"(count) : : "memory");
  printf("rep before %d %d after %d %d\n", a1, b1, a(), b());
  uint8_t *q = mmap(0, 8192, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (q == MAP_FAILED) return 2;
  ((volatile uint8_t *)q)[0x1800] = 0x5a;
  pid_t child = fork();
  if (child == 0) { printf("child sees %02x\n", ((volatile uint8_t *)q)[0x1800]); fflush(stdout); _exit(0); }
  int status = 0;
  waitpid(child, &status, 0);
  printf("parent sees %02x child status %d\n", ((volatile uint8_t *)q)[0x1800], status);
  return 0;
}
