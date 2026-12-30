/* The guest's side of the call ring. One translation unit (libgl.c) includes everything, so rec() is inlined into each call. */
#ifndef WGE_H
#define WGE_H
#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include <stdarg.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/time.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#ifdef __x86_64__
__asm__(".symver memcpy, memcpy@GLIBC_2.2.5");      /* programs' C libraries may be older than 2.14 */
#endif
#pragma GCC visibility push(default)
#include <GL/gl.h>
#include <GL/glext.h>
#pragma GCC visibility pop

#define API __attribute__((visibility("default")))
#define ALIAS(new, old) extern __typeof(old) new __attribute__((alias(#old), visibility("default")));
#define likely(x) __builtin_expect(!!(x), 1)
#define unlikely(x) __builtin_expect(!!(x), 0)

/* Words of the head page (docs/protocol.md) */
enum {
	H_MAGIC, H_VERSION, H_SIZE, H_RING, H_RING_SIZE, H_INPUT, H_INPUT_N, H_SOUND, H_SOUND_SIZE, H_ANSWER, H_ANSWER_SIZE, H_READY,
	H_QUERY, H_QUERY_N,
	H_HEAD = 16, H_GUEST_SLEEPS, H_TAIL = 32, H_PLAYER_SLEEPS, H_ANSWERED, H_ANSWER_LEN, H_SHOWN,
	H_IN_HEAD = 48, H_IN_TAIL, H_SND_HEAD = 64, H_SND_TAIL, H_SND_RATE, H_SND_CH,
	H_WIDTH = 80, H_HEIGHT, H_LOCK, H_POINTER, H_CAPS = 256
};
enum { CAP_TEX_SIZE, CAP_TEX_3D, CAP_CUBE, CAP_UNITS, CAP_VUNITS, CAP_ALL_UNITS, CAP_VUNIFORMS, CAP_FUNIFORMS, CAP_VARYINGS, CAP_ATTRIBS,
	CAP_SAMPLES, CAP_COLOR_ATT, CAP_DRAW_BUFFERS, CAP_ANISO, CAP_FLAGS, CAP_RB_SIZE, CAP_UBO_SIZE, CAP_UBO_BINDINGS, CAP_LAYERS };
enum { FLAG_S3TC = 1, FLAG_S3TC_SRGB = 2, FLAG_FLOAT_RT = 4, FLAG_FLOAT_LINEAR = 8, FLAG_CLIP = 16, FLAG_RGTC = 32, FLAG_BPTC = 64 };

struct ring {
	uint32_t *h;             /* head page; also the start of the whole piece */
	uint8_t *cmd;
	uint32_t size, pos;      /* pos: bytes written, modulo 2^32 */
	uint32_t room;           /* words that may be written before rec_slow() has to look again */
	uint32_t published, question, frame;
	int dead;                /* no device: calls go nowhere */
	int guess;               /* WGE_GUESS=1: shaders and frame buffers are said to be fine without asking, uniforms get places of our own */
	int file;                /* WGE_RECORD=file: no player; the ring's bytes are written into a file */
};
extern struct ring R;

/* The words that announce data are the only ones whose order matters: written with XCHG, read with LOCK XADD. */
static inline void put(uint32_t *p, uint32_t v) { __asm__ volatile("xchgl %0, %1" : "+r"(v), "+m"(*p) :: "memory"); }
static inline uint32_t get(uint32_t *p) { uint32_t v = 0; __asm__ volatile("lock xaddl %0, %1" : "+r"(v), "+m"(*p) :: "memory", "cc"); return v; }

uint32_t *rec_slow(uint32_t op, uint32_t words);
int ring_open(void);
void ring_publish(void);
const uint32_t *ring_answer(uint32_t *bytes);
void ring_sleep(uint32_t *word, uint32_t seen);
void wge_log(const char *fmt, ...) __attribute__((format(printf, 1, 2)));

/* A record of `words` words, the first one filled in. The caller fills the rest before its next call of rec(). */
static inline uint32_t *rec(uint32_t op, uint32_t words)
{
	if (unlikely(words > R.room)) return rec_slow(op, words);
	uint32_t *w = (uint32_t *)(R.cmd + (R.pos & (R.size - 1)));
	R.pos += words * 4; R.room -= words;
	w[0] = op | words << 16;
	return w;
}
/* A record that may be longer than 65535 words: w[1] is the length; the caller starts at w[2]. */
static inline uint32_t *rec_long(uint32_t op, uint32_t words)
{
	uint32_t *w = rec(op, words);
	w[0] = op; w[1] = words;
	return w;
}
static inline void wf(uint32_t *w, float f) { memcpy(w, &f, 4); }
#endif
