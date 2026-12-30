/* Vertex arrays and drawing. Arrays in the program's own memory are packed into the draw's record. */
static int type_size(GLenum t)
{
	switch (t) {
	case GL_BYTE: case GL_UNSIGNED_BYTE: return 1;
	case GL_SHORT: case GL_UNSIGNED_SHORT: case GL_HALF_FLOAT: return 2;
	case GL_DOUBLE: return 8;
	}
	return 4;
}
static int attr_bytes(const struct attr *a)
{
	if (a->type == GL_INT_2_10_10_10_REV || a->type == GL_UNSIGNED_INT_2_10_10_10_REV) return 4;
	return (a->size == GL_BGRA ? 4 : a->size) * type_size(a->type);
}

static void pointer(int slot, GLint size, GLenum type, int norm, int integer, GLsizei stride, const void *p)
{
	struct attr *a = &V->a[slot];
	a->buffer = S.array; a->ptr = p; a->size = size; a->type = type; a->norm = norm; a->integer = integer;
	a->stride = stride ? stride : attr_bytes(a);
	uint32_t bit = 1u << slot;
	if (a->on && !a->buffer) V->client_on |= bit; else V->client_on &= ~bit;
	if (!a->buffer) return;
	uint32_t *w = rec(OP_ATTRIB_POINTER, 8);
	w[1] = slot; w[2] = a->buffer; w[3] = size; w[4] = type; w[5] = (norm != 0) | (integer != 0) << 1; w[6] = a->stride; w[7] = (uint32_t)(uintptr_t)p;
}
static void enable_array(int slot, int on)
{
	struct attr *a = &V->a[slot];
	if (a->on == on) return;
	a->on = on;
	if (on && !a->buffer) V->client_on |= 1u << slot; else V->client_on &= ~(1u << slot);
	uint32_t *w = rec(OP_ATTRIB_ENABLE, 3); w[1] = slot; w[2] = on;
}
API void glVertexAttribPointer(GLuint i, GLint size, GLenum type, GLboolean norm, GLsizei stride, const void *p)
{
	if (i > 15) { fail(GL_INVALID_VALUE); return; }
	pointer(i, size, type, norm, 0, stride, p);
}
API void glVertexAttribIPointer(GLuint i, GLint size, GLenum type, GLsizei stride, const void *p)
{
	if (i > 15) { fail(GL_INVALID_VALUE); return; }
	pointer(i, size, type, 0, 1, stride, p);
}
API void glEnableVertexAttribArray(GLuint i) { if (i < 16) enable_array(i, 1); else fail(GL_INVALID_VALUE); }
API void glDisableVertexAttribArray(GLuint i) { if (i < 16) enable_array(i, 0); else fail(GL_INVALID_VALUE); }
ALIAS(glVertexAttribPointerARB, glVertexAttribPointer) ALIAS(glVertexAttribIPointerEXT, glVertexAttribIPointer)
ALIAS(glEnableVertexAttribArrayARB, glEnableVertexAttribArray) ALIAS(glDisableVertexAttribArrayARB, glDisableVertexAttribArray)

API void glVertexPointer(GLint size, GLenum type, GLsizei stride, const void *p) { pointer(A_POS, size, type, 0, 0, stride, p); }
API void glNormalPointer(GLenum type, GLsizei stride, const void *p) { pointer(A_NORMAL, 3, type, 1, 0, stride, p); }
API void glColorPointer(GLint size, GLenum type, GLsizei stride, const void *p) { pointer(A_COLOR, size, type, 1, 0, stride, p); }
API void glSecondaryColorPointer(GLint size, GLenum type, GLsizei stride, const void *p) { pointer(A_COLOR2, size, type, 1, 0, stride, p); }
API void glFogCoordPointer(GLenum type, GLsizei stride, const void *p) { pointer(A_FOG, 1, type, 0, 0, stride, p); }
API void glTexCoordPointer(GLint size, GLenum type, GLsizei stride, const void *p) { pointer(A_TEX + (S.client_active & 7), size, type, 0, 0, stride, p); }
ALIAS(glSecondaryColorPointerEXT, glSecondaryColorPointer) ALIAS(glFogCoordPointerEXT, glFogCoordPointer)
API void glClientActiveTexture(GLenum t) { S.client_active = t - GL_TEXTURE0; }
ALIAS(glClientActiveTextureARB, glClientActiveTexture)
static void client_state(GLenum cap, int on)
{
	switch (cap) {
	case GL_VERTEX_ARRAY: enable_array(A_POS, on); break;
	case GL_NORMAL_ARRAY: enable_array(A_NORMAL, on); break;
	case GL_COLOR_ARRAY: enable_array(A_COLOR, on); break;
	case GL_SECONDARY_COLOR_ARRAY: enable_array(A_COLOR2, on); break;
	case GL_FOG_COORD_ARRAY: enable_array(A_FOG, on); break;
	case GL_TEXTURE_COORD_ARRAY: enable_array(A_TEX + (S.client_active & 7), on); break;
	default: fail(GL_INVALID_ENUM);
	}
}
API void glEnableClientState(GLenum cap) { client_state(cap, 1); }
API void glDisableClientState(GLenum cap) { client_state(cap, 0); }

/* Values of attributes without an array */
static void value4(int slot, float x, float y, float z, float w4)
{
	float *v = S.attr_value[slot];
	v[0] = x; v[1] = y; v[2] = z; v[3] = w4;
	uint32_t *w = rec(OP_ATTRIB_VALUE, 6);
	w[1] = slot; memcpy(w + 2, v, 16);
}

/* Immediate mode: vertices are collected as floats and drawn at glEnd. */
struct ivert { float pos[4], col[4], nrm[3], fog, tex[8][4]; };
static struct { struct ivert *v; int n, cap; GLenum mode; int on, texs, generic; float gen[16][4]; } im;
static void im_vertex(float x, float y, float z, float w)
{
	if (!im.on) return;
	if (im.n == im.cap) im.v = realloc(im.v, (im.cap = im.cap ? im.cap * 2 : 256) * sizeof *im.v);
	struct ivert *v = &im.v[im.n++];
	v->pos[0] = x; v->pos[1] = y; v->pos[2] = z; v->pos[3] = w;
	memcpy(v->col, S.attr_value[A_COLOR], 16); memcpy(v->nrm, S.attr_value[A_NORMAL], 12); v->fog = S.attr_value[A_FOG][0];
	memcpy(v->tex, S.attr_value[A_TEX], sizeof v->tex);
}
static void set_value(int slot, float x, float y, float z, float w)
{
	if (slot == A_POS || (slot == 0 && im.on)) { im_vertex(x, y, z, w); return; }
	if (im.on) { float *v = S.attr_value[slot]; v[0] = x; v[1] = y; v[2] = z; v[3] = w; return; }
	value4(slot, x, y, z, w);
}
API void glBegin(GLenum mode) { im.on = 1; im.mode = mode; im.n = 0; }
API void glEnd(void)
{
	im.on = 0;
	if (!im.n) return;
	static const struct { uint8_t slot, size, off; } f[12] = {
		{ A_POS, 4, 0 }, { A_COLOR, 4, 16 }, { A_NORMAL, 3, 32 }, { A_FOG, 1, 44 }, { A_TEX, 4, 48 }, { A_TEX + 1, 4, 64 }, { A_TEX + 2, 4, 80 },
		{ A_TEX + 3, 4, 96 }, { A_TEX + 4, 4, 112 }, { A_TEX + 5, 4, 128 }, { A_TEX + 6, 4, 144 }, { A_TEX + 7, 4, 160 } };
	uint32_t bytes = im.n * sizeof *im.v, head = 9 + 12 * 5, *w = rec_long(OP_DRAW_CLIENT, head + WORDS(bytes));
	w[2] = im.mode; w[3] = im.n; w[4] = 0; w[5] = 0; w[6] = 1; w[7] = 0; w[8] = 12;
	for (int i = 0; i < 12; i++) {
		uint32_t *a = w + 9 + i * 5;
		a[0] = f[i].slot; a[1] = f[i].size; a[2] = GL_FLOAT; a[3] = sizeof *im.v; a[4] = head * 4 + f[i].off;
	}
	memcpy(w + head, im.v, bytes);
	/* The last colour and coordinates stay as current values. */
	for (int s = A_NORMAL; s < ATTRS; s++) if (s <= A_FOG || s >= A_TEX) { float *v = S.attr_value[s]; value4(s, v[0], v[1], v[2], v[3]); }
}
#define VATTR(suffix, T, conv) \
	API void glVertexAttrib1##suffix(GLuint i, T x) { if (i < 16) set_value(i, conv(x), 0, 0, 1); } \
	API void glVertexAttrib2##suffix(GLuint i, T x, T y) { if (i < 16) set_value(i, conv(x), conv(y), 0, 1); } \
	API void glVertexAttrib3##suffix(GLuint i, T x, T y, T z) { if (i < 16) set_value(i, conv(x), conv(y), conv(z), 1); } \
	API void glVertexAttrib4##suffix(GLuint i, T x, T y, T z, T w) { if (i < 16) set_value(i, conv(x), conv(y), conv(z), conv(w)); } \
	API void glVertexAttrib1##suffix##v(GLuint i, const T *v) { if (i < 16) set_value(i, conv(v[0]), 0, 0, 1); } \
	API void glVertexAttrib2##suffix##v(GLuint i, const T *v) { if (i < 16) set_value(i, conv(v[0]), conv(v[1]), 0, 1); } \
	API void glVertexAttrib3##suffix##v(GLuint i, const T *v) { if (i < 16) set_value(i, conv(v[0]), conv(v[1]), conv(v[2]), 1); } \
	API void glVertexAttrib4##suffix##v(GLuint i, const T *v) { if (i < 16) set_value(i, conv(v[0]), conv(v[1]), conv(v[2]), conv(v[3])); }
#define VERTS(name, slot, suffix, T, conv) \
	API void gl##name##2##suffix(T x, T y) { set_value(slot, conv(x), conv(y), 0, 1); } \
	API void gl##name##3##suffix(T x, T y, T z) { set_value(slot, conv(x), conv(y), conv(z), 1); } \
	API void gl##name##4##suffix(T x, T y, T z, T w) { set_value(slot, conv(x), conv(y), conv(z), conv(w)); } \
	API void gl##name##2##suffix##v(const T *v) { set_value(slot, conv(v[0]), conv(v[1]), 0, 1); } \
	API void gl##name##3##suffix##v(const T *v) { set_value(slot, conv(v[0]), conv(v[1]), conv(v[2]), 1); } \
	API void gl##name##4##suffix##v(const T *v) { set_value(slot, conv(v[0]), conv(v[1]), conv(v[2]), conv(v[3])); }
#define COLORS(suffix, T, conv) \
	API void glColor3##suffix(T r, T g, T b) { set_value(A_COLOR, conv(r), conv(g), conv(b), 1); } \
	API void glColor4##suffix(T r, T g, T b, T a) { set_value(A_COLOR, conv(r), conv(g), conv(b), conv(a)); } \
	API void glColor3##suffix##v(const T *v) { set_value(A_COLOR, conv(v[0]), conv(v[1]), conv(v[2]), 1); } \
	API void glColor4##suffix##v(const T *v) { set_value(A_COLOR, conv(v[0]), conv(v[1]), conv(v[2]), conv(v[3])); }
#define SAME(x) ((float)(x))
#define NUB(x) ((x) / 255.0f)
VATTR(f, GLfloat, SAME) VATTR(d, GLdouble, SAME) VATTR(s, GLshort, SAME)
VERTS(Vertex, A_POS, f, GLfloat, SAME) VERTS(Vertex, A_POS, d, GLdouble, SAME) VERTS(Vertex, A_POS, i, GLint, SAME) VERTS(Vertex, A_POS, s, GLshort, SAME)
VERTS(TexCoord, A_TEX, f, GLfloat, SAME) VERTS(TexCoord, A_TEX, d, GLdouble, SAME) VERTS(TexCoord, A_TEX, i, GLint, SAME)
#define NS(x) ((x) / 32767.0f)
COLORS(s, GLshort, NS) COLORS(f, GLfloat, SAME) COLORS(d, GLdouble, SAME) COLORS(ub, GLubyte, NUB)
API void glVertexAttrib4Nub(GLuint i, GLubyte x, GLubyte y, GLubyte z, GLubyte w) { if (i < 16) set_value(i, NUB(x), NUB(y), NUB(z), NUB(w)); }
API void glVertexAttrib4Nubv(GLuint i, const GLubyte *v) { if (i < 16) set_value(i, NUB(v[0]), NUB(v[1]), NUB(v[2]), NUB(v[3])); }
API void glVertexAttrib4ubv(GLuint i, const GLubyte *v) { if (i < 16) set_value(i, v[0], v[1], v[2], v[3]); }
ALIAS(glVertexAttrib1fARB, glVertexAttrib1f) ALIAS(glVertexAttrib2fARB, glVertexAttrib2f) ALIAS(glVertexAttrib3fARB, glVertexAttrib3f) ALIAS(glVertexAttrib4fARB, glVertexAttrib4f)
ALIAS(glVertexAttrib1fvARB, glVertexAttrib1fv) ALIAS(glVertexAttrib2fvARB, glVertexAttrib2fv) ALIAS(glVertexAttrib3fvARB, glVertexAttrib3fv) ALIAS(glVertexAttrib4fvARB, glVertexAttrib4fv)
ALIAS(glVertexAttrib4NubARB, glVertexAttrib4Nub) ALIAS(glVertexAttrib4NubvARB, glVertexAttrib4Nubv) ALIAS(glVertexAttrib4ubvARB, glVertexAttrib4ubv)
API void glNormal3f(GLfloat x, GLfloat y, GLfloat z) { set_value(A_NORMAL, x, y, z, 1); }
API void glNormal3fv(const GLfloat *v) { set_value(A_NORMAL, v[0], v[1], v[2], 1); }
API void glTexCoord1f(GLfloat x) { set_value(A_TEX, x, 0, 0, 1); }
API void glMultiTexCoord2f(GLenum t, GLfloat x, GLfloat y) { set_value(A_TEX + ((t - GL_TEXTURE0) & 7), x, y, 0, 1); }
API void glMultiTexCoord2fv(GLenum t, const GLfloat *v) { set_value(A_TEX + ((t - GL_TEXTURE0) & 7), v[0], v[1], 0, 1); }
API void glMultiTexCoord3f(GLenum t, GLfloat x, GLfloat y, GLfloat z) { set_value(A_TEX + ((t - GL_TEXTURE0) & 7), x, y, z, 1); }
API void glMultiTexCoord4f(GLenum t, GLfloat x, GLfloat y, GLfloat z, GLfloat w) { set_value(A_TEX + ((t - GL_TEXTURE0) & 7), x, y, z, w); }
API void glMultiTexCoord4fv(GLenum t, const GLfloat *v) { set_value(A_TEX + ((t - GL_TEXTURE0) & 7), v[0], v[1], v[2], v[3]); }
ALIAS(glMultiTexCoord2fARB, glMultiTexCoord2f) ALIAS(glMultiTexCoord2fvARB, glMultiTexCoord2fv) ALIAS(glMultiTexCoord3fARB, glMultiTexCoord3f) ALIAS(glMultiTexCoord4fARB, glMultiTexCoord4f) ALIAS(glMultiTexCoord4fvARB, glMultiTexCoord4fv)
API void glSecondaryColor3f(GLfloat r, GLfloat g, GLfloat b) { set_value(A_COLOR2, r, g, b, 1); }
API void glSecondaryColor3fv(const GLfloat *v) { set_value(A_COLOR2, v[0], v[1], v[2], 1); }
ALIAS(glSecondaryColor3fEXT, glSecondaryColor3f) ALIAS(glSecondaryColor3fvEXT, glSecondaryColor3fv)
API void glFogCoordf(GLfloat f) { set_value(A_FOG, f, 0, 0, 1); }
ALIAS(glFogCoordfEXT, glFogCoordf)
API void glRectf(GLfloat a, GLfloat b, GLfloat c, GLfloat d) { glBegin(GL_QUADS); glVertex2f(a, b); glVertex2f(c, b); glVertex2f(c, d); glVertex2f(a, d); glEnd(); }

/* A draw in which at least one array lies in the program's memory. lo..hi are the vertices it uses; idx (n of them) or NULL. */
static uint32_t index_at(GLenum t, const void *p, uint32_t i) { return t == GL_UNSIGNED_BYTE ? ((const uint8_t *)p)[i] : t == GL_UNSIGNED_SHORT ? ((const uint16_t *)p)[i] : ((const uint32_t *)p)[i]; }
static void draw_client(GLenum mode, uint32_t n, GLenum itype, const void *idx, uint32_t lo, uint32_t hi, int32_t base, uint32_t inst)
{
	struct { uint32_t slot; const uint8_t *from; uint32_t bytes, stride, off, group; } p[ATTRS];
	uint32_t np = 0, data = 0, verts = hi - lo + 1;
	for (uint32_t m = V->client_on; m; m &= m - 1) {
		uint32_t slot = __builtin_ctz(m); struct attr *a = &V->a[slot];
		uint32_t count = a->divisor ? (inst + a->divisor - 1) / a->divisor : verts;
		const uint8_t *from = a->ptr + (a->divisor ? 0 : (int64_t)((int32_t)lo + base) * (int32_t)a->stride);
		uint32_t bytes = count ? (count - 1) * a->stride + attr_bytes(a) : 0, g;
		/* Interleaved arrays share one copy. */
		for (g = 0; g < np; g++) if (p[g].group == g && p[g].stride == a->stride && from >= p[g].from && from < p[g].from + a->stride && !a->divisor) break;
		p[np].slot = slot; p[np].from = from; p[np].stride = a->stride; p[np].bytes = bytes; p[np].group = g; p[np].off = 0;
		if (g < np) { uint32_t e = from - p[g].from + bytes; if (e > p[g].bytes) p[g].bytes = e; }
		np++;
	}
	/* Tight arrays with little in a wide stride are rare; they are sent with their gaps. */
	for (uint32_t i = 0; i < np; i++) if (p[i].group == i) { p[i].off = data; data += (p[i].bytes + 3) & ~3u; }
	uint32_t isize = idx ? (verts > 65535 ? 4 : 2) : 0, ibytes = (n * isize + 3) & ~3u, head = 9 + np * 5;
	uint32_t *w = rec_long(OP_DRAW_CLIENT, head + (data + ibytes) / 4);
	w[2] = mode; w[3] = n; w[4] = idx ? (isize == 2 ? GL_UNSIGNED_SHORT : GL_UNSIGNED_INT) : 0; w[5] = head * 4 + data; w[6] = inst; w[7] = lo + base; w[8] = np;
	uint8_t *d = (uint8_t *)(w + head);
	for (uint32_t i = 0; i < np; i++) {
		struct attr *a = &V->a[p[i].slot]; uint32_t g = p[i].group, *q = w + 9 + i * 5;
		q[0] = p[i].slot | a->divisor << 8; q[1] = a->size; q[2] = a->type | a->norm << 16 | a->integer << 17; q[3] = p[i].stride;
		q[4] = head * 4 + p[g].off + (uint32_t)(p[i].from - p[g].from);
		if (g == i) memcpy(d + p[i].off, p[i].from, p[i].bytes);
	}
	if (isize == 2) { uint16_t *o = (uint16_t *)(d + data); for (uint32_t i = 0; i < n; i++) o[i] = index_at(itype, idx, i) - lo; }
	else if (isize) { uint32_t *o = (uint32_t *)(d + data); for (uint32_t i = 0; i < n; i++) o[i] = index_at(itype, idx, i) - lo; }
}

static void draw_arrays(GLenum mode, GLint first, GLsizei n, uint32_t inst)
{
	if (n <= 0 || !inst) return;
	if (unlikely(V->client_on)) { draw_client(mode, n, 0, NULL, first, first + n - 1, 0, inst); return; }
	uint32_t *w = rec(OP_DRAW_ARRAYS, 5);
	w[1] = mode; w[2] = first; w[3] = n; w[4] = inst;
}
static void draw_elements(GLenum mode, GLsizei n, GLenum type, const void *idx, int32_t base, uint32_t inst, uint32_t lo, uint32_t hi)
{
	if (n <= 0 || !inst) return;
	if (unlikely(V->client_on || !V->element)) {
		if (V->element) { struct buf *b = item(&bufs, V->element, 1); idx = shadow(V->element, b, 1) + (uintptr_t)idx; }
		if (lo > hi) {
			for (int i = 0; i < n; i++) { uint32_t x = index_at(type, idx, i); if (x < lo) lo = x; if (lo > hi || x > hi) hi = x; }
		}
		draw_client(mode, n, type, idx, lo, hi, base, inst);
		return;
	}
	uint32_t *w = rec(OP_DRAW_ELEMENTS, 7);
	w[1] = mode; w[2] = n; w[3] = type; w[4] = (uint32_t)(uintptr_t)idx; w[5] = base; w[6] = inst;
}
API void glDrawArrays(GLenum m, GLint f, GLsizei n) { draw_arrays(m, f, n, 1); }
API void glDrawArraysInstanced(GLenum m, GLint f, GLsizei n, GLsizei k) { draw_arrays(m, f, n, k); }
API void glDrawElements(GLenum m, GLsizei n, GLenum t, const void *i) { draw_elements(m, n, t, i, 0, 1, ~0u, 0); }
API void glDrawRangeElements(GLenum m, GLuint a, GLuint b, GLsizei n, GLenum t, const void *i) { (void)a; (void)b; draw_elements(m, n, t, i, 0, 1, ~0u, 0); }
API void glDrawElementsInstanced(GLenum m, GLsizei n, GLenum t, const void *i, GLsizei k) { draw_elements(m, n, t, i, 0, k, ~0u, 0); }
API void glDrawElementsBaseVertex(GLenum m, GLsizei n, GLenum t, const void *i, GLint b) { draw_elements(m, n, t, i, b, 1, ~0u, 0); }
API void glDrawRangeElementsBaseVertex(GLenum m, GLuint lo, GLuint hi, GLsizei n, GLenum t, const void *i, GLint b) { (void)lo; (void)hi; draw_elements(m, n, t, i, b, 1, ~0u, 0); }
API void glDrawElementsInstancedBaseVertex(GLenum m, GLsizei n, GLenum t, const void *i, GLsizei k, GLint b) { draw_elements(m, n, t, i, b, k, ~0u, 0); }
API void glMultiDrawArrays(GLenum m, const GLint *f, const GLsizei *n, GLsizei k) { for (int i = 0; i < k; i++) draw_arrays(m, f[i], n[i], 1); }
API void glMultiDrawElements(GLenum m, const GLsizei *n, GLenum t, const void *const *p, GLsizei k) { for (int i = 0; i < k; i++) draw_elements(m, n[i], t, p[i], 0, 1, ~0u, 0); }
API void glMultiDrawElementsBaseVertex(GLenum m, const GLsizei *n, GLenum t, const void *const *p, GLsizei k, const GLint *b) { for (int i = 0; i < k; i++) draw_elements(m, n[i], t, p[i], b[i], 1, ~0u, 0); }
ALIAS(glDrawArraysEXT, glDrawArrays) ALIAS(glDrawRangeElementsEXT, glDrawRangeElements) ALIAS(glMultiDrawArraysEXT, glMultiDrawArrays) ALIAS(glMultiDrawElementsEXT, glMultiDrawElements)
ALIAS(glDrawArraysInstancedARB, glDrawArraysInstanced) ALIAS(glDrawArraysInstancedEXT, glDrawArraysInstanced)
ALIAS(glDrawElementsInstancedARB, glDrawElementsInstanced) ALIAS(glDrawElementsInstancedEXT, glDrawElementsInstanced)
