/* Opens the shared piece, makes room in the call ring, sleeps and wakes. */
struct ring R = { .file = -1 };
static uint32_t nowhere[70000];      /* where calls go when there is no device */

#define FUTEX_WAIT_ 0
#define FUTEX_WAKE_ 1
#define PUBLISH_EVERY 65536u

void wge_log(const char *fmt, ...)
{
	static int on = -1;
	if (on < 0) { const char *e = getenv("WGE_LOG"); on = e ? atoi(e) : 0; }
	if (!on) return;
	char b[512]; va_list a;
	va_start(a, fmt); int n = vsnprintf(b, sizeof b, fmt, a); va_end(a);
	if (n > (int)sizeof b - 1) n = sizeof b - 1;
	if (write(2, "wge: ", 5) < 0 || write(2, b, n) < 0 || write(2, "\n", 1) < 0) return;
}

static void futex_wake(uint32_t *w) { syscall(SYS_futex, w, FUTEX_WAKE_, 0x7fffffff, NULL, NULL, 0); }

/* Sleeps until *word is no longer `seen`, at most 20 ms: the caller looks again in a loop. */
void ring_sleep(uint32_t *word, uint32_t seen)
{
	struct { long s, ns; } t = { 0, 20000000 };
	put(&R.h[H_GUEST_SLEEPS], 1);
	if (get(word) == seen) syscall(SYS_futex, word, FUTEX_WAIT_, seen, &t, NULL, 0);
	put(&R.h[H_GUEST_SLEEPS], 0);
}

void ring_publish(void)
{
	if (R.dead || R.published == R.pos) return;
	if (R.file >= 0) {
		while (R.published != R.pos) {
			uint32_t at = R.published & (R.size - 1), n = R.pos - R.published; if (at + n > R.size) n = R.size - at;
			ssize_t k = write(R.file, R.cmd + at, n); if (k <= 0) { wge_log("the record cannot be written"); R.file = open("/dev/null", O_WRONLY); break; }
			R.published += k;
		}
		R.published = R.h[H_HEAD] = R.h[H_TAIL] = R.pos; R.h[H_SHOWN] = R.frame;
		return;
	}
	R.published = R.pos;
	put(&R.h[H_HEAD], R.pos);
	if (get(&R.h[H_PLAYER_SLEEPS])) futex_wake(&R.h[H_HEAD]);
}

uint32_t *rec_slow(uint32_t op, uint32_t words)
{
	if (!R.h && !R.dead) ring_open();
	if (R.dead) {
		static uint32_t *big; static uint32_t bign;
		if (words <= sizeof nowhere / 4) return nowhere;
		if (words > bign) { free(big); big = malloc((size_t)words * 4); bign = words; }
		return big;
	}
	ring_publish();
	uint32_t bytes = words * 4, at = R.pos & (R.size - 1), pad = at + bytes > R.size ? R.size - at : 0, tail;
	while (R.size - (R.pos - (tail = get(&R.h[H_TAIL]))) < pad + bytes) ring_sleep(&R.h[H_TAIL], tail);
	if (pad) {
		uint32_t *p = (uint32_t *)(R.cmd + at);
		p[0] = OP_PAD; if (pad > 4) p[1] = pad / 4; else p[0] |= 1 << 16;
		R.pos += pad; at = 0;
	}
	uint32_t *w = (uint32_t *)(R.cmd + at);
	R.pos += bytes;
	uint32_t room = R.size - (R.pos - tail), end = R.size - (at + bytes);
	if (room > end) room = end;
	if (room > PUBLISH_EVERY) room = PUBLISH_EVERY;
	R.room = room / 4;
	w[0] = op | words << 16;
	return w;
}

/* After a question's record: sleeps until the player has answered it; the answer stays valid until the next question. */
const uint32_t *ring_answer(uint32_t *bytes)
{
	static const uint32_t none[64];
	if (R.dead || R.file >= 0) { ring_publish(); if (bytes) *bytes = 0; return none; }
	uint32_t seen;
	ring_publish();
	while ((seen = get(&R.h[H_ANSWERED])) != R.question) ring_sleep(&R.h[H_ANSWERED], seen);
	if (bytes) *bytes = R.h[H_ANSWER_LEN];
	return (uint32_t *)((uint8_t *)R.h + R.h[H_ANSWER]);
}

int ring_open(void)
{
	if (R.h) return 1;
	if (R.dead) return 0;
	const char *guess = getenv("WGE_GUESS"), *record = getenv("WGE_RECORD");
	R.guess = guess && atoi(guess);
	if (record && (R.file = open(record, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600)) >= 0) {
		static const uint32_t like[] = { 16384, 2048, 16384, 16, 16, 32, 1024, 1024, 30, 16, 4, 8, 8, 16, FLAG_S3TC | FLAG_S3TC_SRGB | FLAG_FLOAT_RT | FLAG_FLOAT_LINEAR, 16384, 65536, 24, 2048 };
		R.size = 1u << 25;
		uint32_t *m = mmap(NULL, 0x10000 + R.size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
		if (m != MAP_FAILED) {
			memcpy(m + H_CAPS, like, sizeof like); m[H_QUERY] = 0x9000; m[H_QUERY_N] = 2048; m[H_INPUT] = 0x1000; m[H_INPUT_N] = 1024; m[H_ANSWER_SIZE] = 0xe0000;
			R.h = m; R.cmd = (uint8_t *)m + 0x10000; R.guess = 1; R.room = 0;
			rec(OP_RESET, 2)[1] = 1;     /* a new program: nothing of the last one stays */
			return 1;
		}
	}
	const char *name = getenv("WGE_RING");
	int fd = open(name ? name : "/dev/wge", O_RDWR | O_CLOEXEC);
	uint32_t *h = fd < 0 ? MAP_FAILED : mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	uint32_t size = 0;
	if (h != MAP_FAILED) {
		if (get(&h[H_MAGIC]) == 0x31454757 && h[H_VERSION] == 1) size = h[H_SIZE];
		munmap(h, 4096);
	}
	h = size ? mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0) : MAP_FAILED;
	if (fd >= 0) close(fd);
	if (h == MAP_FAILED) {
		static const char m[] = "wge: no graphics device (/dev/wge or WGE_RING)\n";
		if (write(2, m, sizeof m - 1) < 0) {}
		R.dead = 1; R.room = 0;
		return 0;
	}
	uint32_t t;
	while (!get(&h[H_READY])) { R.h = h; ring_sleep(&h[H_READY], 0); }
	/* A program that died before us has left whole records only: let the player finish them. */
	R.pos = h[H_HEAD]; R.h = h;
	while ((t = get(&h[H_TAIL])) != R.pos) ring_sleep(&h[H_TAIL], t);
	R.cmd = (uint8_t *)h + h[H_RING]; R.size = h[H_RING_SIZE];
	R.published = R.pos; R.question = get(&h[H_ANSWERED]); R.frame = get(&h[H_SHOWN]); R.room = 0;
	rec(OP_RESET, 2)[1] = 1;     /* a new program: nothing of the last one stays */
	return 1;
}
