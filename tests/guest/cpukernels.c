/* cpukernels: six small CPU kernels for comparing the emulator with the processor.
 * Each kernel prints one line "<name> sum=<16 hex digits> <ok|FAIL>"; the harness compares the
 * whole line with the native run. Usage: cpukernels <alu|memcpy|chase|sort|calls|sse|all> [scale]
 * Build: cc -O2 -static -o cpukernels cpukernels.c */
#include <emmintrin.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t rng = 0x9e3779b97f4a7c15ull;
static uint64_t next(void) { rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17; return rng; }

/* Integer arithmetic: adds, xors, shifts, multiplies and a data-dependent rotate, no memory traffic. */
static int k_alu(long scale, uint64_t *out) {
    uint64_t a = 1, b = 2, c = 3;
    for (long i = 0; i < 200000000L * scale; i++) {
        a += b ^ (c >> 3);
        b = b * 6364136223846793005ull + (uint64_t)i;
        c ^= (a << 7) | (a >> 57);
        c = (c << (b & 15)) | (c >> (64 - (b & 15)) % 64);
    }
    *out = a ^ b ^ c;
    return 1;
}

/* Block copies of mixed sizes through libc memcpy, with a running checksum of the destination. */
static int k_memcpy(long scale, uint64_t *out) {
    enum { N = 1 << 20 };
    unsigned char *src = malloc(N), *dst = malloc(N);
    if (!src || !dst) return 0;
    for (int i = 0; i < N; i++) src[i] = (unsigned char)next();
    static const int sizes[] = {16, 64, 256, 4096, 65536};
    uint64_t sum = 0;
    int ok = 1;
    for (long r = 0; r < 400000L * scale; r++) {
        int size = sizes[r % 5];
        int from = (int)(next() % (uint64_t)(N - size)), to = (int)(next() % (uint64_t)(N - size));
        memcpy(dst + to, src + from, (size_t)size);
        sum = sum * 31 + dst[to] + dst[to + size - 1];
        if (memcmp(dst + to, src + from, (size_t)size) != 0) ok = 0;
    }
    free(src); free(dst);
    *out = sum;
    return ok;
}

/* Pointer chasing through one random cycle over 2 M slots (16 MB): dependent loads that miss the caches. */
static int k_chase(long scale, uint64_t *out) {
    enum { N = 1 << 21 };
    uint32_t *next_of = malloc(sizeof *next_of * N), *order = malloc(sizeof *order * N);
    if (!next_of || !order) return 0;
    for (uint32_t i = 0; i < N; i++) order[i] = i;
    for (uint32_t i = N - 1; i > 0; i--) { uint32_t j = (uint32_t)(next() % (i + 1)); uint32_t t = order[i]; order[i] = order[j]; order[j] = t; }
    for (uint32_t i = 0; i < N; i++) next_of[order[i]] = order[(i + 1) % N];
    uint32_t p = order[0];
    uint64_t sum = 0;
    for (long i = 0; i < 6000000L * scale; i++) { p = next_of[p]; sum += p; }
    free(next_of); free(order);
    *out = sum;
    return 1;
}

/* A hand-written quicksort (insertion sort below 16), branchy and data-dependent, then a sortedness check. */
static void isort(int32_t *v, long n) {
    for (long i = 1; i < n; i++) { int32_t x = v[i]; long j = i - 1; while (j >= 0 && v[j] > x) { v[j + 1] = v[j]; j--; } v[j + 1] = x; }
}
static void qsort_own(int32_t *v, long n) {
    while (n > 16) {
        int32_t pivot = v[n / 2];
        long i = 0, j = n - 1;
        while (i <= j) {
            while (v[i] < pivot) i++;
            while (v[j] > pivot) j--;
            if (i <= j) { int32_t t = v[i]; v[i] = v[j]; v[j] = t; i++; j--; }
        }
        if (j + 1 < n - i) { qsort_own(v, j + 1); v += i; n -= i; } else { qsort_own(v + i, n - i); n = j + 1; }
    }
    isort(v, n);
}
static int k_sort(long scale, uint64_t *out) {
    long n = 4000000L * scale;
    int32_t *v = malloc(sizeof *v * (size_t)n);
    if (!v) return 0;
    for (long i = 0; i < n; i++) v[i] = (int32_t)next();
    qsort_own(v, n);
    int ok = 1;
    uint64_t sum = 0;
    for (long i = 0; i < n; i++) { if (i && v[i - 1] > v[i]) ok = 0; sum = sum * 1099511628211ull + (uint32_t)v[i]; }
    free(v);
    *out = sum;
    return ok;
}

/* Calls: plain recursion plus indirect calls through a function-pointer table. */
static uint64_t fib(int n) { return n < 2 ? (uint64_t)n : fib(n - 1) + fib(n - 2); }
static uint64_t op_add(uint64_t a, uint64_t b) { return a + b; }
static uint64_t op_xor(uint64_t a, uint64_t b) { return a ^ (b << 1); }
static uint64_t op_mul(uint64_t a, uint64_t b) { return a * (b | 1); }
static uint64_t op_sub(uint64_t a, uint64_t b) { return a - (b >> 3); }
static uint64_t (*volatile ops[4])(uint64_t, uint64_t) = {op_add, op_xor, op_mul, op_sub};
static int k_calls(long scale, uint64_t *out) {
    uint64_t sum = 0;
    for (long r = 0; r < scale; r++) sum += fib(34);
    uint64_t acc = 7;
    for (long i = 0; i < 200000000L * scale; i++) acc = ops[(acc >> 7) & 3](acc, (uint64_t)i);
    *out = sum ^ acc;
    return sum == 5702887ull * (uint64_t)scale;
}

/* SSE2 single-precision vector arithmetic (multiply-add, min/max, square root) over a 64 KB working set. */
static int k_sse(long scale, uint64_t *out) {
    enum { N = 16384 };
    float *x = aligned_alloc(16, sizeof *x * N), *y = aligned_alloc(16, sizeof *y * N);
    if (!x || !y) return 0;
    for (int i = 0; i < N; i++) { x[i] = (float)(next() % 1000) / 100.0f; y[i] = (float)(next() % 1000) / 250.0f; }
    __m128 acc = _mm_setzero_ps();
    const __m128 k = _mm_set1_ps(0.5f), lo = _mm_set1_ps(0.5f), hi = _mm_set1_ps(40.0f);
    uint64_t h = 0;
    for (long r = 0; r < 60000L * scale; r++) {
        acc = _mm_setzero_ps();
        for (int i = 0; i < N; i += 4) {
            __m128 a = _mm_load_ps(x + i), b = _mm_load_ps(y + i);
            __m128 t = _mm_add_ps(_mm_mul_ps(a, k), b);
            t = _mm_min_ps(_mm_max_ps(t, lo), hi);
            _mm_store_ps(x + i, _mm_sqrt_ps(_mm_mul_ps(t, t)));
            acc = _mm_add_ps(acc, t);
        }
        uint32_t bits[4];
        _mm_storeu_si128((__m128i *)bits, _mm_castps_si128(acc));
        for (int l = 0; l < 4; l++) h = (h ^ bits[l]) * 1099511628211ull;
    }
    free(x); free(y);
    *out = h;
    return 1;
}

static const struct { const char *name; int (*run)(long, uint64_t *); } kernels[] = {
    {"alu", k_alu}, {"memcpy", k_memcpy}, {"chase", k_chase}, {"sort", k_sort}, {"calls", k_calls}, {"sse", k_sse},
};

int main(int argc, char **argv) {
    const char *which = argc > 1 ? argv[1] : "all";
    long scale = argc > 2 ? atol(argv[2]) : 1;
    if (scale < 1) scale = 1;
    int matched = 0, failed = 0;
    for (size_t i = 0; i < sizeof kernels / sizeof kernels[0]; i++) {
        if (strcmp(which, "all") && strcmp(which, kernels[i].name)) continue;
        matched = 1;
        rng = 0x9e3779b97f4a7c15ull;
        uint64_t sum = 0;
        int ok = kernels[i].run(scale, &sum);
        printf("%s sum=%016llx %s\n", kernels[i].name, (unsigned long long)sum, ok ? "ok" : "FAIL");
        failed |= !ok;
    }
    if (!matched) { fprintf(stderr, "unknown kernel %s\n", which); return 2; }
    return failed;
}
