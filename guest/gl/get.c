/* Queries, fences, glGet*, strings */
static uint8_t slot_used[2048];
static uint32_t *slot_word(uint32_t slot) { return (uint32_t *)((uint8_t *)R.h + R.h[H_QUERY]) + slot * 2; }
API void glGenQueries(GLsizei n, GLuint *ids) { gen(&queries, n, ids); }
API GLboolean glIsQuery(GLuint id) { return id && item(&queries, id, 0) != NULL; }
API void glDeleteQueries(GLsizei n, const GLuint *ids)
{
	for (int i = 0; i < n; i++) {
		struct query *q = ids[i] ? item(&queries, ids[i], 0) : NULL;
		if (!q) continue;
		if (q->slot) slot_used[q->slot] = 0;
		forget(&queries, ids[i]);
	}
	send_delete(K_QUERY, n, ids);
}
static uint32_t in_query[2];
API void glBeginQuery(GLenum target, GLuint id)
{
	struct query *q = id ? item(&queries, id, 1) : NULL;
	int k = target == GL_TIME_ELAPSED;
	if (!q || in_query[k]) { fail(GL_INVALID_OPERATION); return; }
	/* Numbers in the shared table go on for ever, so that a slot's old answer is never taken for a new one. */
	static uint32_t number;
	if (!q->slot) for (uint32_t i = 1; i < 2048; i++) if (!slot_used[i]) { slot_used[q->slot = i] = 1; break; }
	q->target = target; q->gen = ++number ? number : ++number; q->begun = 1; in_query[k] = id;
	uint32_t *w = rec(OP_QUERY_BEGIN, 5); w[1] = target; w[2] = id; w[3] = q->slot; w[4] = q->gen;
}
API void glEndQuery(GLenum target)
{
	int k = target == GL_TIME_ELAPSED;
	struct query *q = in_query[k] ? item(&queries, in_query[k], 0) : NULL;
	if (q) q->begun = 0;
	in_query[k] = 0;
	rec(OP_QUERY_END, 2)[1] = target;
}
static int query_done(struct query *q, uint32_t *v)
{
	if (R.file >= 0) { *v = 1000; return 1; }
	if (!q->gen || !q->slot || R.dead) { *v = q->slot || !q->gen ? 0 : 1; return 1; }
	uint32_t *w = slot_word(q->slot);
	if (get(w) != q->gen) return 0;
	*v = w[1];
	return 1;
}
static uint32_t query_get(GLuint id, GLenum pname)
{
	struct query *q = item(&queries, id, 0); uint32_t v = 0;
	if (!q) { fail(GL_INVALID_OPERATION); return 0; }
	if (query_done(q, &v)) return pname == GL_QUERY_RESULT_AVAILABLE ? 1 : v;
	ring_publish();
	if (pname != GL_QUERY_RESULT) return 0;
	uint32_t *w = slot_word(q->slot), seen;
	while ((seen = get(w)) != q->gen) ring_sleep(w, seen);
	return w[1];
}
API void glGetQueryObjectuiv(GLuint id, GLenum p, GLuint *v) { *v = query_get(id, p); }
API void glGetQueryObjectiv(GLuint id, GLenum p, GLint *v) { *v = query_get(id, p); }
API void glGetQueryObjectui64v(GLuint id, GLenum p, GLuint64 *v) { *v = query_get(id, p); }
API void glGetQueryObjecti64v(GLuint id, GLenum p, GLint64 *v) { *v = query_get(id, p); }
API void glGetQueryiv(GLenum target, GLenum p, GLint *v) { *v = p == GL_QUERY_COUNTER_BITS ? 32 : in_query[target == GL_TIME_ELAPSED]; }
API void glQueryCounter(GLuint id, GLenum target) { (void)target; struct query *q = item(&queries, id, 1); if (q) q->gen = 0; }
ALIAS(glGenQueriesARB, glGenQueries) ALIAS(glIsQueryARB, glIsQuery) ALIAS(glDeleteQueriesARB, glDeleteQueries) ALIAS(glBeginQueryARB, glBeginQuery) ALIAS(glEndQueryARB, glEndQuery)
ALIAS(glGetQueryObjectuivARB, glGetQueryObjectuiv) ALIAS(glGetQueryObjectivARB, glGetQueryObjectiv) ALIAS(glGetQueryivARB, glGetQueryiv)
ALIAS(glGetQueryObjectui64vEXT, glGetQueryObjectui64v) ALIAS(glGetQueryObjecti64vEXT, glGetQueryObjecti64v)

/* Fences: every call has copied its data before it returned, so whatever a fence protects is free at once. */
API GLsync glFenceSync(GLenum c, GLbitfield f) { static uintptr_t n; (void)c; (void)f; return (GLsync)(++n); }
API GLboolean glIsSync(GLsync s) { return s != NULL; }
API void glDeleteSync(GLsync s) { (void)s; }
API GLenum glClientWaitSync(GLsync s, GLbitfield f, GLuint64 t) { (void)s; (void)f; (void)t; return GL_ALREADY_SIGNALED; }
API void glWaitSync(GLsync s, GLbitfield f, GLuint64 t) { (void)s; (void)f; (void)t; }
API void glGetSynciv(GLsync s, GLenum p, GLsizei n, GLsizei *len, GLint *v) { (void)s; (void)n; if (len) *len = 1; *v = p == GL_SYNC_STATUS ? GL_SIGNALED : 0; }
static struct table fences = { .each = sizeof(struct obj) };
API void glGenFencesNV(GLsizei n, GLuint *ids) { gen(&fences, n, ids); }
API void glDeleteFencesNV(GLsizei n, const GLuint *ids) { for (int i = 0; i < n; i++) if (ids[i]) forget(&fences, ids[i]); }
API void glSetFenceNV(GLuint id, GLenum c) { (void)id; (void)c; }
API GLboolean glTestFenceNV(GLuint id) { (void)id; return GL_TRUE; }
API void glFinishFenceNV(GLuint id) { (void)id; }
API GLboolean glIsFenceNV(GLuint id) { return id && item(&fences, id, 0) != NULL; }
ALIAS(glGenFencesAPPLE, glGenFencesNV) ALIAS(glDeleteFencesAPPLE, glDeleteFencesNV) ALIAS(glTestFenceAPPLE, glTestFenceNV) ALIAS(glFinishFenceAPPLE, glFinishFenceNV) ALIAS(glIsFenceAPPLE, glIsFenceNV)
API void glSetFenceAPPLE(GLuint id) { (void)id; }

API void glFlush(void) { rec(OP_FLUSH, 1); ring_publish(); }
API void glFinish(void) { glFlush(); }

/* Enables: a bit for each one that is known. */
static const uint16_t caps[] = {
	GL_BLEND, GL_CULL_FACE, GL_DEPTH_TEST, GL_STENCIL_TEST, GL_SCISSOR_TEST, GL_ALPHA_TEST, GL_DITHER, GL_POLYGON_OFFSET_FILL, GL_POLYGON_OFFSET_LINE, GL_POLYGON_OFFSET_POINT,
	GL_SAMPLE_ALPHA_TO_COVERAGE, GL_SAMPLE_COVERAGE, GL_SAMPLE_ALPHA_TO_ONE, GL_MULTISAMPLE, GL_FRAMEBUFFER_SRGB, GL_COLOR_LOGIC_OP, GL_LINE_SMOOTH, GL_POINT_SMOOTH, GL_POLYGON_SMOOTH,
	GL_LINE_STIPPLE, GL_POLYGON_STIPPLE, GL_CLIP_PLANE0, GL_CLIP_PLANE0 + 1, GL_CLIP_PLANE0 + 2, GL_CLIP_PLANE0 + 3, GL_CLIP_PLANE0 + 4, GL_CLIP_PLANE0 + 5, GL_VERTEX_PROGRAM_POINT_SIZE,
	GL_VERTEX_PROGRAM_TWO_SIDE, GL_POINT_SPRITE, GL_VERTEX_PROGRAM_ARB, GL_FRAGMENT_PROGRAM_ARB, GL_DEPTH_CLAMP, GL_TEXTURE_CUBE_MAP_SEAMLESS, GL_STENCIL_TEST_TWO_SIDE_EXT, GL_PRIMITIVE_RESTART,
	GL_RASTERIZER_DISCARD, GL_LIGHTING, GL_FOG, GL_NORMALIZE, GL_COLOR_MATERIAL, GL_COLOR_SUM, GL_RESCALE_NORMAL, GL_AUTO_NORMAL, GL_TEXTURE_1D, GL_TEXTURE_2D, GL_TEXTURE_3D, GL_TEXTURE_CUBE_MAP,
	GL_TEXTURE_RECTANGLE, GL_TEXTURE_GEN_S, GL_TEXTURE_GEN_T, GL_TEXTURE_GEN_R, GL_TEXTURE_GEN_Q, GL_LIGHT0, GL_LIGHT0 + 1, GL_LIGHT0 + 2, GL_LIGHT0 + 3, GL_LIGHT0 + 4, GL_LIGHT0 + 5, GL_LIGHT0 + 6, GL_LIGHT0 + 7,
};
#define NCAPS ((int)(sizeof caps / sizeof *caps))
#define DEFAULT_ON ((1ull << 6) | (1ull << 13))    /* DITHER, MULTISAMPLE */
static int cap_bit(GLenum c) { for (int i = 0; i < NCAPS; i++) if (caps[i] == c) return i; return -1; }
static void enable(GLenum c, int on)
{
	int b = cap_bit(c);
	if (b < 0) { wge_log("enable %#x: not known", c); fail(GL_INVALID_ENUM); return; }
	uint64_t m = 1ull << b;
	/* Texture targets belong to the active unit, so only the others can be left out when nothing changes. */
	if (((S.enabled ^ DEFAULT_ON) & m) == (on ? m : 0) && !(b >= 44 && b <= 52)) return;
	if (on) S.enabled = (S.enabled ^ DEFAULT_ON | m) ^ DEFAULT_ON; else S.enabled = ((S.enabled ^ DEFAULT_ON) & ~m) ^ DEFAULT_ON;
	uint32_t *w = rec(OP_ENABLE, 3); w[1] = c; w[2] = on;
}
API void glEnable(GLenum c) { enable(c, 1); }
API void glDisable(GLenum c) { enable(c, 0); }
API GLboolean glIsEnabled(GLenum c) { int b = cap_bit(c); return b >= 0 && ((S.enabled ^ DEFAULT_ON) >> b & 1); }
static void enable_i(GLenum c, GLuint i, int on) { uint32_t *w = rec(OP_ENABLE_I, 4); w[1] = c; w[2] = i; w[3] = on; if (i == 0) { int b = cap_bit(c); if (b >= 0) S.enabled = on ? (S.enabled ^ DEFAULT_ON | 1ull << b) ^ DEFAULT_ON : ((S.enabled ^ DEFAULT_ON) & ~(1ull << b)) ^ DEFAULT_ON; } }
API void glEnablei(GLenum c, GLuint i) { enable_i(c, i, 1); }
API void glDisablei(GLenum c, GLuint i) { enable_i(c, i, 0); }
API GLboolean glIsEnabledi(GLenum c, GLuint i) { (void)i; return glIsEnabled(c); }
ALIAS(glEnableIndexedEXT, glEnablei) ALIAS(glDisableIndexedEXT, glDisablei) ALIAS(glIsEnabledIndexedEXT, glIsEnabledi)

API void glClipPlane(GLenum p, const GLdouble *e) { uint32_t *w = rec(OP_CLIP_PLANE, 6); w[1] = p - GL_CLIP_PLANE0; for (int i = 0; i < 4; i++) wf(w + 2 + i, e[i]); }
static void load(uint32_t mul, const float *m) { uint32_t *w = rec(OP_MATRIX, 18); w[1] = mul; memcpy(w + 2, m, 64); }
API void glLoadMatrixf(const GLfloat *m) { load(0, m); }
API void glMultMatrixf(const GLfloat *m) { load(1, m); }
static void narrow(float *f, const double *d, int n) { for (int i = 0; i < n; i++) f[i] = d[i]; }
API void glLoadMatrixd(const GLdouble *m) { float f[16]; narrow(f, m, 16); load(0, f); }
API void glMultMatrixd(const GLdouble *m) { float f[16]; narrow(f, m, 16); load(1, f); }
API void glRotated(GLdouble a, GLdouble x, GLdouble y, GLdouble z) { glRotatef(a, x, y, z); }
API void glTranslated(GLdouble x, GLdouble y, GLdouble z) { glTranslatef(x, y, z); }
API void glScaled(GLdouble x, GLdouble y, GLdouble z) { glScalef(x, y, z); }
/* Lights, materials, fog, texture generation: kind, name, up to four values */
static void light(uint32_t kind, GLenum a, GLenum p, const float *v, int n) { uint32_t *w = rec(OP_LIGHT, 8); w[1] = kind; w[2] = a; w[3] = p; w[4] = w[5] = w[6] = w[7] = 0; memcpy(w + 4, v, n * 4); }
API void glLightfv(GLenum l, GLenum p, const GLfloat *v) { light(0, l - GL_LIGHT0, p, v, p <= GL_POSITION ? 4 : p == GL_SPOT_DIRECTION ? 3 : 1); }
API void glLightf(GLenum l, GLenum p, GLfloat v) { light(0, l - GL_LIGHT0, p, &v, 1); }
API void glLightModelfv(GLenum p, const GLfloat *v) { light(1, 0, p, v, p == GL_LIGHT_MODEL_AMBIENT ? 4 : 1); }
API void glLightModeli(GLenum p, GLint v) { float f = v; light(1, 0, p, &f, 1); }
API void glMaterialfv(GLenum s, GLenum p, const GLfloat *v) { light(2, s, p, v, p == GL_SHININESS ? 1 : 4); }
API void glMaterialf(GLenum s, GLenum p, GLfloat v) { light(2, s, p, &v, 1); }
API void glFogfv(GLenum p, const GLfloat *v) { light(3, 0, p, v, p == GL_FOG_COLOR ? 4 : 1); }
API void glFogf(GLenum p, GLfloat v) { light(3, 0, p, &v, 1); }
API void glFogi(GLenum p, GLint v) { float f = v; light(3, 0, p, &f, 1); }
API void glTexGeni(GLenum c, GLenum p, GLint v) { float f = v; light(4, c, p, &f, 1); }
API void glTexGenfv(GLenum c, GLenum p, const GLfloat *v) { light(4, c, p, v, p == GL_TEXTURE_GEN_MODE ? 1 : 4); }
API void glPointParameterf(GLenum p, GLfloat v) { light(5, 0, p, &v, 1); }
API void glPointParameterfv(GLenum p, const GLfloat *v) { light(5, 0, p, v, p == GL_POINT_DISTANCE_ATTENUATION ? 3 : 1); }

API GLenum glGetError(void) { GLenum e = S.error; S.error = 0; return e; }

static uint32_t ability(int i, uint32_t otherwise) { if (!R.h) ring_open(); return R.dead || !R.h[H_CAPS + i] ? otherwise : R.h[H_CAPS + i]; }

/* Values of a glGet as doubles (exact for 32-bit integers and floats). Returns how many; *f = they are floats scaled 0..1 */
static int fetch(GLenum p, double *v, int *unit)
{
#define ONE(x) v[0] = (x); return 1
#define ARR(a, n) for (int i_ = 0; i_ < (n); i_++) v[i_] = (a)[i_]; return n
	struct tex *t;
	switch (p) {
	case GL_ALPHA_TEST_FUNC: ONE(S.alpha_func); case GL_ALPHA_TEST_REF: *unit = 1; ONE(S.alpha_ref);
	case GL_BLEND_SRC: case GL_BLEND_SRC_RGB: ONE(S.blend[0]); case GL_BLEND_DST: case GL_BLEND_DST_RGB: ONE(S.blend[1]);
	case GL_BLEND_SRC_ALPHA: ONE(S.blend[2]); case GL_BLEND_DST_ALPHA: ONE(S.blend[3]);
	case GL_BLEND_EQUATION: ONE(S.blend_eq[0]); case GL_BLEND_EQUATION_ALPHA: ONE(S.blend_eq[1]);
	case GL_COLOR_CLEAR_VALUE: *unit = 1; ARR(S.clear_color, 4); case GL_DEPTH_CLEAR_VALUE: *unit = 1; ONE(S.clear_depth); case GL_STENCIL_CLEAR_VALUE: ONE(S.clear_stencil);
	case GL_COLOR_WRITEMASK: ARR(S.color_mask, 4); case GL_DEPTH_WRITEMASK: ONE(S.depth_mask);
	case GL_CULL_FACE_MODE: ONE(S.cull_face); case GL_FRONT_FACE: ONE(S.front_face); case GL_DEPTH_FUNC: ONE(S.depth_func); case GL_DEPTH_RANGE: *unit = 1; ARR(S.depth_range, 2);
	case GL_SHADE_MODEL: ONE(S.shade_model); case GL_LINE_WIDTH: ONE(S.line_width); case GL_POINT_SIZE: ONE(S.point_size);
	case GL_POLYGON_OFFSET_FACTOR: ONE(S.poly_offset[0]); case GL_POLYGON_OFFSET_UNITS: ONE(S.poly_offset[1]);
	case GL_SCISSOR_BOX: ARR(S.scissor, 4); case GL_VIEWPORT: ARR(S.viewport, 4);
	case GL_STENCIL_FUNC: ONE(S.stencil_func); case GL_STENCIL_REF: ONE(S.stencil_ref); case GL_STENCIL_VALUE_MASK: ONE(S.stencil_vmask); case GL_STENCIL_WRITEMASK: ONE(S.stencil_wmask);
	case GL_STENCIL_FAIL: ONE(S.stencil_op[0]); case GL_STENCIL_PASS_DEPTH_FAIL: ONE(S.stencil_op[1]); case GL_STENCIL_PASS_DEPTH_PASS: ONE(S.stencil_op[2]);
	case GL_CURRENT_PROGRAM: ONE(S.program); case GL_MATRIX_MODE: ONE(S.matrix_mode);
	case GL_DRAW_FRAMEBUFFER_BINDING: ONE(S.draw_fb); case GL_READ_FRAMEBUFFER_BINDING: ONE(S.read_fb); case GL_RENDERBUFFER_BINDING: ONE(S.renderbuffer);
	case GL_READ_BUFFER: ONE(S.read_buffer); case GL_DRAW_BUFFER: case GL_DRAW_BUFFER0: ONE(S.draw_buffer[0]);
	case GL_ACTIVE_TEXTURE: ONE(GL_TEXTURE0 + S.active); case GL_CLIENT_ACTIVE_TEXTURE: ONE(GL_TEXTURE0 + S.client_active);
	case GL_TEXTURE_BINDING_1D: ONE(S.tex[S.active][0]); case GL_TEXTURE_BINDING_2D: ONE(S.tex[S.active][1]); case GL_TEXTURE_BINDING_3D: ONE(S.tex[S.active][2]);
	case GL_TEXTURE_BINDING_CUBE_MAP: ONE(S.tex[S.active][3]); case GL_TEXTURE_BINDING_RECTANGLE: ONE(S.tex[S.active][4]); case GL_TEXTURE_BINDING_2D_ARRAY: ONE(S.tex[S.active][5]);
	case GL_ARRAY_BUFFER_BINDING: ONE(S.array); case GL_ELEMENT_ARRAY_BUFFER_BINDING: ONE(V->element); case GL_PIXEL_PACK_BUFFER_BINDING: ONE(S.pack_buffer);
	case GL_PIXEL_UNPACK_BUFFER_BINDING: ONE(S.unpack_buffer); case GL_UNIFORM_BUFFER_BINDING: ONE(S.uniform); case GL_VERTEX_ARRAY_BINDING: ONE(S.vao);
	case GL_UNPACK_ROW_LENGTH: ONE(S.unpack[2]); case GL_UNPACK_IMAGE_HEIGHT: ONE(S.unpack[3]); case GL_UNPACK_SKIP_ROWS: ONE(S.unpack[4]); case GL_UNPACK_SKIP_PIXELS: ONE(S.unpack[5]); case GL_UNPACK_ALIGNMENT: ONE(S.unpack[7]);
	case GL_PACK_ROW_LENGTH: ONE(S.pack[2]); case GL_PACK_SKIP_ROWS: ONE(S.pack[4]); case GL_PACK_SKIP_PIXELS: ONE(S.pack[5]); case GL_PACK_ALIGNMENT: ONE(S.pack[7]);
	case GL_CURRENT_COLOR: *unit = 1; ARR(S.attr_value[A_COLOR], 4);
	case GL_MAX_TEXTURE_SIZE: case GL_MAX_RECTANGLE_TEXTURE_SIZE: ONE(ability(CAP_TEX_SIZE, 8192)); case GL_MAX_3D_TEXTURE_SIZE: ONE(ability(CAP_TEX_3D, 2048)); case GL_MAX_CUBE_MAP_TEXTURE_SIZE: ONE(ability(CAP_CUBE, 8192));
	case GL_MAX_RENDERBUFFER_SIZE: ONE(ability(CAP_RB_SIZE, 8192)); case GL_MAX_VIEWPORT_DIMS: v[0] = v[1] = ability(CAP_TEX_SIZE, 8192); return 2;
	case GL_MAX_TEXTURE_UNITS: case GL_MAX_TEXTURE_COORDS: ONE(8); case GL_MAX_TEXTURE_IMAGE_UNITS: ONE(ability(CAP_UNITS, 16)); case GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS: ONE(ability(CAP_VUNITS, 16));
	case GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS: ONE(ability(CAP_ALL_UNITS, 32)); case GL_MAX_VERTEX_ATTRIBS: ONE(16);
	/* The shaders that we make need a few places of their own, so a little less than the browser has is told. */
	case GL_MAX_VERTEX_UNIFORM_COMPONENTS: ONE(ability(CAP_VUNIFORMS, 1024) * 4 - 64); case GL_MAX_FRAGMENT_UNIFORM_COMPONENTS: ONE(ability(CAP_FUNIFORMS, 1024) * 4 - 64);
	case GL_MAX_VARYING_FLOATS: ONE(ability(CAP_VARYINGS, 15) * 4); case GL_MAX_SAMPLES: ONE(ability(CAP_SAMPLES, 4)); case GL_MAX_COLOR_ATTACHMENTS: ONE(ability(CAP_COLOR_ATT, 4));
	case GL_MAX_DRAW_BUFFERS: ONE(ability(CAP_DRAW_BUFFERS, 4)); case GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT: ONE(ability(CAP_ANISO, 1)); case GL_MAX_TEXTURE_LOD_BIAS: ONE(16);
	case GL_MAX_UNIFORM_BLOCK_SIZE: ONE(ability(CAP_UBO_SIZE, 16384)); case GL_MAX_UNIFORM_BUFFER_BINDINGS: ONE(ability(CAP_UBO_BINDINGS, 24)); case GL_MAX_ARRAY_TEXTURE_LAYERS: ONE(ability(CAP_LAYERS, 256));
	case GL_UNIFORM_BUFFER_OFFSET_ALIGNMENT: ONE(256);
	case GL_MAX_CLIP_PLANES: ONE(6); case GL_MAX_LIGHTS: ONE(8); case GL_MAX_ELEMENTS_VERTICES: case GL_MAX_ELEMENTS_INDICES: ONE(1048576);
	case GL_MAX_MODELVIEW_STACK_DEPTH: case GL_MAX_PROJECTION_STACK_DEPTH: ONE(32); case GL_MAX_TEXTURE_STACK_DEPTH: ONE(4);
	case GL_ALIASED_LINE_WIDTH_RANGE: case GL_SMOOTH_LINE_WIDTH_RANGE: v[0] = v[1] = 1; return 2; case GL_ALIASED_POINT_SIZE_RANGE: case GL_SMOOTH_POINT_SIZE_RANGE: v[0] = 1; v[1] = 64; return 2;
	case GL_RED_BITS: case GL_GREEN_BITS: case GL_BLUE_BITS: case GL_ALPHA_BITS: case GL_STENCIL_BITS: ONE(8); case GL_DEPTH_BITS: ONE(24); case GL_SUBPIXEL_BITS: ONE(4);
	case GL_DOUBLEBUFFER: ONE(1); case GL_STEREO: case GL_AUX_BUFFERS: case GL_SAMPLES: case GL_SAMPLE_BUFFERS: ONE(0); case GL_RGBA_MODE: ONE(1);
	case GL_MAJOR_VERSION: ONE(2); case GL_MINOR_VERSION: ONE(1); case GL_CONTEXT_FLAGS: ONE(0); case GL_CONTEXT_PROFILE_MASK: ONE(2);
	case GL_NUM_COMPRESSED_TEXTURE_FORMATS: ONE(4); case GL_COMPRESSED_TEXTURE_FORMATS: v[0] = 0x83F0; v[1] = 0x83F1; v[2] = 0x83F2; v[3] = 0x83F3; return 4;
	case GL_PROGRAM_ERROR_POSITION_ARB: arb_info(); ONE(arb_error);
	case GL_TIMESTAMP: { struct timeval tv; gettimeofday(&tv, NULL); ONE(tv.tv_sec * 1e9 + tv.tv_usec * 1e3); }
	case GL_GPU_MEMORY_INFO_DEDICATED_VIDMEM_NVX: case GL_GPU_MEMORY_INFO_TOTAL_AVAILABLE_MEMORY_NVX: case GL_GPU_MEMORY_INFO_CURRENT_AVAILABLE_VIDMEM_NVX: ONE(1048576);
	case GL_TEXTURE_FREE_MEMORY_ATI: case GL_VBO_FREE_MEMORY_ATI: v[0] = v[1] = v[2] = v[3] = 1048576; return 4;
	case GL_GENERATE_MIPMAP: t = tex_at(GL_TEXTURE_2D); ONE(t ? t->gen_mips : 0);
	}
	int b = cap_bit(p);
	if (b >= 0) { ONE((S.enabled ^ DEFAULT_ON) >> b & 1); }
	if (p == GL_NUM_EXTENSIONS) return -1;
	wge_log("get %#x: not known", p);
	return 0;
}
static int extension_count(void);
static int fetch2(GLenum p, double *v, int *unit) { int n = fetch(p, v, unit); if (n < 0) { v[0] = extension_count(); return 1; } return n; }
API void glGetIntegerv(GLenum p, GLint *o)
{
	double v[16]; int unit = 0, n = fetch2(p, v, &unit);
	if (!n) o[0] = 0;
	for (int i = 0; i < n; i++) o[i] = unit ? (GLint)(v[i] * 2147483647.0) : v[i] > 2147483647.0 ? (GLint)(uint32_t)v[i] : (GLint)v[i];
}
API void glGetFloatv(GLenum p, GLfloat *o) { double v[16]; int u = 0, n = fetch2(p, v, &u); if (!n) o[0] = 0; for (int i = 0; i < n; i++) o[i] = v[i]; }
API void glGetDoublev(GLenum p, GLdouble *o) { double v[16]; int u = 0, n = fetch2(p, v, &u); if (!n) o[0] = 0; for (int i = 0; i < n; i++) o[i] = v[i]; }
API void glGetBooleanv(GLenum p, GLboolean *o) { double v[16]; int u = 0, n = fetch2(p, v, &u); if (!n) o[0] = 0; for (int i = 0; i < n; i++) o[i] = v[i] != 0; }
API void glGetInteger64v(GLenum p, GLint64 *o) { double v[16]; int u = 0, n = fetch2(p, v, &u); if (!n) o[0] = 0; for (int i = 0; i < n; i++) o[i] = v[i]; }
API void glGetIntegeri_v(GLenum p, GLuint i, GLint *o) { (void)i; glGetIntegerv(p, o); }
API void glGetBooleani_v(GLenum p, GLuint i, GLboolean *o) { (void)i; glGetBooleanv(p, o); }
ALIAS(glGetBooleanIndexedvEXT, glGetBooleani_v) ALIAS(glGetIntegerIndexedvEXT, glGetIntegeri_v)
API void glGetVertexAttribiv(GLuint i, GLenum p, GLint *o)
{
	if (i > 15) { fail(GL_INVALID_VALUE); return; }
	struct attr *a = &V->a[i];
	switch (p) {
	case GL_VERTEX_ATTRIB_ARRAY_ENABLED: *o = a->on; break; case GL_VERTEX_ATTRIB_ARRAY_SIZE: *o = a->size; break; case GL_VERTEX_ATTRIB_ARRAY_STRIDE: *o = a->stride; break;
	case GL_VERTEX_ATTRIB_ARRAY_TYPE: *o = a->type; break; case GL_VERTEX_ATTRIB_ARRAY_NORMALIZED: *o = a->norm; break; case GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING: *o = a->buffer; break;
	case GL_CURRENT_VERTEX_ATTRIB: for (int k = 0; k < 4; k++) o[k] = S.attr_value[i][k]; break;
	default: *o = 0;
	}
}
API void glGetVertexAttribfv(GLuint i, GLenum p, GLfloat *o) { GLint v[4] = { 0 }; if (i < 16 && p == GL_CURRENT_VERTEX_ATTRIB) { memcpy(o, S.attr_value[i], 16); return; } glGetVertexAttribiv(i, p, v); *o = v[0]; }
API void glGetVertexAttribPointerv(GLuint i, GLenum p, void **o) { (void)p; *o = i < 16 ? (void *)V->a[i].ptr : NULL; }
ALIAS(glGetVertexAttribivARB, glGetVertexAttribiv) ALIAS(glGetVertexAttribfvARB, glGetVertexAttribfv) ALIAS(glGetVertexAttribPointervARB, glGetVertexAttribPointerv)
API void glGetTexParameteriv(GLenum t, GLenum p, GLint *o) { (void)t; wge_log("GetTexParameter %#x", p); *o = 0; }
API void glGetTexParameterfv(GLenum t, GLenum p, GLfloat *o) { (void)t; (void)p; *o = 0; }
API void glPushAttrib(GLbitfield m) { (void)m; wge_log("PushAttrib"); }
API void glPopAttrib(void) {}
API void glPushClientAttrib(GLbitfield m) { (void)m; }
API void glPopClientAttrib(void) {}
API void glDebugMessageCallback(GLDEBUGPROC f, const void *u) { (void)f; (void)u; }
API void glDebugMessageControl(GLenum a, GLenum b, GLenum c, GLsizei n, const GLuint *i, GLboolean e) { (void)a; (void)b; (void)c; (void)n; (void)i; (void)e; }
ALIAS(glDebugMessageCallbackARB, glDebugMessageCallback) ALIAS(glDebugMessageControlARB, glDebugMessageControl)
API void glStringMarkerGREMEDY(GLsizei n, const void *s) { (void)n; (void)s; }
API void glFrameTerminatorGREMEDY(void) {}
API void glProgramParameteri(GLuint p, GLenum n, GLint v) { (void)p; (void)n; (void)v; }
ALIAS(glProgramParameteriEXT, glProgramParameteri) ALIAS(glProgramParameteriARB, glProgramParameteri)

/* Extensions: what this library and the player do, less what the browser lacks. WGE_GL_EXTENSIONS="-GL_x +GL_y" changes it. */
static const struct { const char *name; uint32_t needs; } ext[] = {
	{ "GL_ARB_color_buffer_float", FLAG_FLOAT_RT }, { "GL_ARB_copy_buffer", 0 }, { "GL_ARB_depth_texture", 0 }, { "GL_ARB_draw_buffers", 0 }, { "GL_ARB_draw_elements_base_vertex", 0 },
	{ "GL_ARB_draw_instanced", 0 }, { "GL_ARB_fragment_program", 0 }, { "GL_ARB_fragment_shader", 0 }, { "GL_ARB_framebuffer_object", 0 }, { "GL_ARB_half_float_pixel", 0 }, { "GL_ARB_half_float_vertex", 0 },
	{ "GL_ARB_instanced_arrays", 0 }, { "GL_ARB_map_buffer_range", 0 }, { "GL_ARB_multisample", 0 }, { "GL_ARB_multitexture", 0 }, { "GL_ARB_occlusion_query", 0 }, { "GL_ARB_pixel_buffer_object", 0 },
	{ "GL_ARB_shader_objects", 0 }, { "GL_ARB_shading_language_100", 0 }, { "GL_ARB_shadow", 0 }, { "GL_ARB_sync", 0 }, { "GL_ARB_texture_border_clamp", 0 }, { "GL_ARB_texture_compression", 0 },
	{ "GL_ARB_texture_cube_map", 0 }, { "GL_ARB_texture_float", FLAG_FLOAT_RT }, { "GL_ARB_texture_mirrored_repeat", 0 }, { "GL_ARB_texture_non_power_of_two", 0 }, { "GL_ARB_texture_rectangle", 0 }, { "GL_ARB_texture_rg", 0 },
	{ "GL_ARB_vertex_array_bgra", 0 }, { "GL_ARB_vertex_array_object", 0 }, { "GL_ARB_vertex_buffer_object", 0 }, { "GL_ARB_vertex_program", 0 }, { "GL_ARB_vertex_shader", 0 },
	{ "GL_ARB_debug_output", 0 }, { "GL_ARB_framebuffer_sRGB", 0 }, { "GL_ARB_sampler_objects", 0 }, { "GL_ARB_timer_query", 0 }, { "GL_EXT_draw_buffers2", 0 }, { "GL_EXT_texture_sRGB_decode", 0 }, { "GL_ARB_vertex_type_2_10_10_10_rev", 0 },
	{ "GL_EXT_abgr", 0 }, { "GL_EXT_bgra", 0 }, { "GL_EXT_blend_color", 0 }, { "GL_EXT_blend_equation_separate", 0 }, { "GL_EXT_blend_func_separate", 0 }, { "GL_EXT_blend_minmax", 0 }, { "GL_EXT_blend_subtract", 0 },
	{ "GL_EXT_draw_range_elements", 0 }, { "GL_EXT_framebuffer_blit", 0 }, { "GL_EXT_framebuffer_multisample", 0 }, { "GL_EXT_framebuffer_object", 0 }, { "GL_EXT_framebuffer_sRGB", 0 }, { "GL_EXT_gpu_program_parameters", 0 },
	{ "GL_EXT_multi_draw_arrays", 0 }, { "GL_EXT_packed_depth_stencil", 0 }, { "GL_EXT_secondary_color", 0 }, { "GL_EXT_stencil_two_side", 0 }, { "GL_EXT_stencil_wrap", 0 }, { "GL_EXT_texture3D", 0 },
	{ "GL_EXT_texture_compression_dxt1", 0 }, { "GL_EXT_texture_compression_s3tc", 0 }, { "GL_EXT_texture_cube_map", 0 }, { "GL_EXT_texture_edge_clamp", 0 }, { "GL_EXT_texture_filter_anisotropic", 0 }, { "GL_EXT_texture_sRGB", 0 },
	{ "GL_EXT_vertex_array_bgra", 0 }, { "GL_SGIS_generate_mipmap", 0 }, { "GL_SGIS_texture_edge_clamp", 0 }, { "GL_SGIS_texture_lod", 0 },
};
#define NEXT_ ((int)(sizeof ext / sizeof *ext))
static char *ext_text; static const char *ext_name[NEXT_ + 64]; static int ext_n;
static void extensions(void)
{
	if (ext_text) return;
	uint32_t flags = ability(CAP_FLAGS, 0);
	const char *e = getenv("WGE_GL_EXTENSIONS"); size_t el = e ? strlen(e) : 0;
	char *t = ext_text = malloc(8192 + el); *t = 0;
	size_t at = 0;
	for (int i = 0; i < NEXT_; i++) {
		if (ext[i].needs & ~flags) continue;
		size_t l = strlen(ext[i].name); const char *f = e; int off = 0;
		while (f && (f = strstr(f, ext[i].name))) { if (f > e && f[-1] == '-' && (!f[l] || f[l] == ' ')) off = 1; f += l; }
		if (off) continue;
		memcpy(t + at, ext[i].name, l); t[at + l] = ' '; at += l + 1; ext_name[ext_n++] = ext[i].name;
	}
	for (const char *f = e; f && (f = strchr(f, '+')) && ext_n < NEXT_ + 64; ) {
		size_t l = strcspn(++f, " "); char *c = malloc(l + 1); memcpy(c, f, l); c[l] = 0; ext_name[ext_n++] = c;
		memcpy(t + at, f, l); t[at + l] = ' '; at += l + 1;
	}
	t[at] = 0;
}
static int extension_count(void) { extensions(); return ext_n; }
static const char *setting(const char *name, const char *otherwise) { const char *e = getenv(name); return e ? e : otherwise; }
API const GLubyte *glGetString(GLenum p)
{
	switch (p) {
	case GL_VENDOR: return (const GLubyte *)setting("WGE_GL_VENDOR", "wge");
	case GL_RENDERER: return (const GLubyte *)setting("WGE_GL_RENDERER", "wge on WebGL 2");
	case GL_VERSION: return (const GLubyte *)setting("WGE_GL_VERSION", "2.1 wge 1");
	case GL_SHADING_LANGUAGE_VERSION: return (const GLubyte *)"1.20 wge 1";
	case GL_EXTENSIONS: extensions(); return (const GLubyte *)ext_text;
	case GL_PROGRAM_ERROR_STRING_ARB: arb_info(); return (const GLubyte *)(arb_text ? arb_text : "");
	}
	fail(GL_INVALID_ENUM);
	return NULL;
}
API const GLubyte *glGetStringi(GLenum p, GLuint i) { extensions(); return p == GL_EXTENSIONS && (int)i < ext_n ? (const GLubyte *)ext_name[i] : NULL; }
