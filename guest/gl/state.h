/* The copy of the state that the guest keeps, so that glGet* does not have to ask the player. */
#define UNITS 32
#define ATTRS 32          /* 0..15 the generic ones, 16.. the named arrays of old OpenGL */
enum { A_POS = 16, A_NORMAL, A_COLOR, A_COLOR2, A_FOG, A_TEX = 24 };

struct attr {
	uint32_t buffer; const uint8_t *ptr;
	int32_t size; uint32_t type, stride, divisor; uint8_t norm, integer;
	uint8_t on;
};
struct vao { struct attr a[ATTRS]; uint32_t element; uint32_t client_on; /* bit: enabled and in the program's own memory */ };

struct state {
	float clear_color[4], clear_depth, depth_range[2], alpha_ref, line_width, point_size, poly_offset[2];
	uint32_t alpha_func, blend[4], blend_eq[2], cull_face, front_face, depth_func, shade_model, stencil_func, stencil_vmask, stencil_wmask, stencil_op[3];
	int32_t clear_stencil, stencil_ref, scissor[4], viewport[4];
	uint8_t color_mask[4], depth_mask;
	uint32_t program, renderbuffer, matrix_mode, draw_fb, read_fb, read_buffer, draw_buffer[8];
	uint32_t active, client_active;                   /* texture units, from 0 */
	uint32_t tex[UNITS][8];                           /* names bound, by target */
	uint32_t array, pack_buffer, unpack_buffer, copy_read, copy_write, uniform, texbuf, vao;
	uint64_t enabled;
	int32_t unpack[8], pack[8];                       /* swap, lsb, row length, image height, skip rows, skip pixels, skip images, alignment */
	uint32_t arb_vp, arb_fp;
	float attr_value[ATTRS][4];
	uint32_t error;
};
struct context { struct state s; struct vao *v; struct vao vao0; };
static struct context first_context, *cur = &first_context;
#define S (cur->s)
#define V (cur->v)
static int window_w = 640, window_h = 480;

static void fail(uint32_t e) { if (!S.error) S.error = e; }

/* Things with a name: a table by name for each kind. Programs may invent names, so every use may make one. */
struct table { void **p; uint32_t cap, next; size_t each; };
static void *item(struct table *t, uint32_t id, int make)
{
	if (id >= t->cap) {
		if (!make || id > 1u << 22) return NULL;
		uint32_t cap = t->cap ? t->cap : 256;
		while (cap <= id) cap *= 2;
		t->p = realloc(t->p, cap * sizeof *t->p);
		memset(t->p + t->cap, 0, (cap - t->cap) * sizeof *t->p);
		t->cap = cap;
	}
	if (!t->p[id] && make) t->p[id] = calloc(1, t->each);
	return t->p[id];
}
static void gen(struct table *t, int n, GLuint *ids)
{
	for (int i = 0; i < n; i++) {
		do t->next++; while (item(t, t->next, 0));
		item(t, ids[i] = t->next, 1);
	}
}

struct buf { uint32_t size, usage; uint8_t *shadow; uint8_t defined; uint8_t *mapped; uint32_t map_off, map_len, access; };
struct level;
struct tex { uint32_t target; uint16_t w, h, d; uint32_t fmt; uint8_t gen_mips, drawn; struct level *levels; };
struct shader { uint32_t type; char *src; uint32_t len; int asked; int ok; char *log; uint8_t gone; };
struct uniform { char *name; uint32_t type; int32_t size, loc; };
struct program { int asked, ok; char *log; struct uniform *u, *a; uint32_t nu, na, nblocks; uint32_t sh[8]; uint8_t nsh, gone; };
struct query { uint32_t target, gen, slot; uint8_t begun; };
struct obj { uint8_t used; };
static struct table bufs = { .each = sizeof(struct buf) }, texs = { .each = sizeof(struct tex) }, rbs = { .each = sizeof(struct obj) },
	fbs = { .each = sizeof(struct obj) }, vaos = { .each = sizeof(struct vao) }, shaders = { .each = sizeof(struct shader) },
	programs = { .each = sizeof(struct program) }, queries = { .each = sizeof(struct query) }, arbs = { .each = sizeof(struct obj) },
	samplers = { .each = sizeof(struct obj) };
static void level_other(GLenum target, int level);    /* the player has changed this level; < 0: all but the first */
static void tex_drawn(uint32_t id);                   /* from now on the player may change any level at any time */
static void tex_param(GLenum target, GLenum p, int v);
/* Shaders and programs share their names. */
enum { K_TEXTURE, K_BUFFER, K_RENDERBUFFER, K_FRAMEBUFFER, K_VAO, K_SHADER, K_PROGRAM, K_QUERY, K_ARB, K_SAMPLER };

static void send_delete(uint32_t kind, int n, const GLuint *ids)
{
	for (int i = 0; i < n; i++) if (ids[i]) { uint32_t *w = rec(OP_DELETE, 3); w[1] = kind; w[2] = ids[i]; }
}
static void forget(struct table *t, uint32_t id) { if (id < t->cap) { free(t->p[id]); t->p[id] = NULL; } }

/* Copies bytes into a record; its last word is filled up with zeros. */
static void copy_in(uint32_t *w, const void *p, size_t n)
{
	if (n & 3) w[n / 4] = 0;
	memcpy(w, p, n);
}
#define WORDS(bytes) (((bytes) + 3) / 4)

static void state_init(struct context *c)
{
	struct state *s = &c->s;
	memset(c, 0, sizeof *c);
	c->v = &c->vao0;
	s->clear_depth = s->depth_range[1] = s->line_width = s->point_size = 1;
	s->alpha_func = GL_ALWAYS; s->blend[0] = s->blend[2] = GL_ONE; s->blend_eq[0] = s->blend_eq[1] = GL_FUNC_ADD;
	s->cull_face = GL_BACK; s->front_face = GL_CCW; s->depth_func = GL_LESS; s->shade_model = GL_SMOOTH;
	s->stencil_func = GL_ALWAYS; s->stencil_vmask = s->stencil_wmask = ~0u;
	s->stencil_op[0] = s->stencil_op[1] = s->stencil_op[2] = GL_KEEP;
	memset(s->color_mask, 1, 4); s->depth_mask = 1;
	s->matrix_mode = GL_MODELVIEW; s->read_buffer = s->draw_buffer[0] = GL_BACK;
	s->unpack[7] = s->pack[7] = 4;
	s->viewport[2] = s->scissor[2] = window_w; s->viewport[3] = s->scissor[3] = window_h;
	for (int i = 0; i < ATTRS; i++) s->attr_value[i][3] = 1;
	for (int i = 0; i < 4; i++) s->attr_value[A_COLOR][i] = 1;
	s->attr_value[A_NORMAL][2] = 1;
}
