/* Contexts and pictures. wge* is what our SDL2 driver uses; glX* is there for programs that call it themselves. Windows of X do not exist here. */
static int interval = 1, latency = 2;
static struct context *all_contexts[32]; static uint32_t n_contexts;

/* A context's state goes to the player as ordinary records, so the player only ever knows one. */
static void send_state(void)
{
	struct state *s = &S; uint32_t *w, vao = s->vao, on = 0;
	rec(OP_RESET, 2)[1] = 0;     /* another context of the same program: objects stay */
	w = rec(OP_CONTEXT, 2); w[1] = cur - &first_context;
	for (int i = 0; i < NCAPS; i++) { uint64_t m = 1ull << i; if (s->enabled & m) { w = rec(OP_ENABLE, 3); w[1] = caps[i]; w[2] = !!((s->enabled ^ DEFAULT_ON) & m); } }
	glBlendFuncSeparate(s->blend[0], s->blend[1], s->blend[2], s->blend[3]); glBlendEquationSeparate(s->blend_eq[0], s->blend_eq[1]);
	glClearColor(s->clear_color[0], s->clear_color[1], s->clear_color[2], s->clear_color[3]); glClearDepthf(s->clear_depth); glClearStencil(s->clear_stencil);
	glColorMask(s->color_mask[0], s->color_mask[1], s->color_mask[2], s->color_mask[3]); glDepthMask(s->depth_mask); glDepthFunc(s->depth_func); glDepthRangef(s->depth_range[0], s->depth_range[1]);
	glCullFace(s->cull_face); glFrontFace(s->front_face); glAlphaFunc(s->alpha_func, s->alpha_ref); glPolygonOffset(s->poly_offset[0], s->poly_offset[1]); glPointSize(s->point_size);
	glStencilFunc(s->stencil_func, s->stencil_ref, s->stencil_vmask); glStencilMask(s->stencil_wmask); glStencilOp(s->stencil_op[0], s->stencil_op[1], s->stencil_op[2]);
	glViewport(s->viewport[0], s->viewport[1], s->viewport[2], s->viewport[3]); glScissor(s->scissor[0], s->scissor[1], s->scissor[2], s->scissor[3]);
	static const GLenum target[8] = { GL_TEXTURE_1D, GL_TEXTURE_2D, GL_TEXTURE_3D, GL_TEXTURE_CUBE_MAP, GL_TEXTURE_RECTANGLE, GL_TEXTURE_2D_ARRAY, GL_TEXTURE_BUFFER, GL_TEXTURE_2D_MULTISAMPLE };
	for (uint32_t u = 0; u < UNITS; u++) for (int t = 0; t < 8; t++) if (s->tex[u][t]) {
		if (on != u) { rec(OP_ACTIVE_TEXTURE, 2)[1] = u; on = u; }
		w = rec(OP_BIND_TEXTURE, 3); w[1] = target[t]; w[2] = s->tex[u][t];
	}
	if (on != s->active) rec(OP_ACTIVE_TEXTURE, 2)[1] = s->active;
	w = rec(OP_FB_BIND, 3); w[1] = GL_DRAW_FRAMEBUFFER; w[2] = s->draw_fb;
	w = rec(OP_FB_BIND, 3); w[1] = GL_READ_FRAMEBUFFER; w[2] = s->read_fb;
	glUseProgram(s->program);
	/* Vertex arrays of the context itself; objects stay in the player. */
	V = &cur->vao0;
	for (int i = 0; i < ATTRS; i++) {
		struct attr *a = &V->a[i];
		if (a->buffer) { w = rec(OP_ATTRIB_POINTER, 8); w[1] = i; w[2] = a->buffer; w[3] = a->size; w[4] = a->type; w[5] = a->norm | a->integer << 1; w[6] = a->stride; w[7] = (uint32_t)(uintptr_t)a->ptr; }
		if (a->on) { w = rec(OP_ATTRIB_ENABLE, 3); w[1] = i; w[2] = 1; }
		float *v = s->attr_value[i]; value4(i, v[0], v[1], v[2], v[3]);
	}
	if (V->element) { w = rec(OP_BIND_BUFFER, 3); w[1] = GL_ELEMENT_ARRAY_BUFFER; w[2] = V->element; }
	if (vao) glBindVertexArray(vao);
}

API int wgeCreateContext(void)
{
	if (!ring_open()) return 0;
	for (uint32_t i = 0; i < 32; i++) if (!all_contexts[i]) {
		struct context *c = all_contexts[i] = i ? malloc(sizeof *c) : &first_context;
		state_init(c); n_contexts++;
		return i + 1;
	}
	return 0;
}
API void wgeDeleteContext(int id)
{
	if (id < 1 || id > 32 || !all_contexts[id - 1]) return;
	struct context *c = all_contexts[id - 1];
	all_contexts[id - 1] = NULL; n_contexts--;
	if (c == cur) cur = &first_context;
	if (c != &first_context) free(c);
}
static int current_id;
API int wgeMakeCurrent(int id)
{
	struct context *c = id > 0 && id <= 32 ? all_contexts[id - 1] : NULL;
	if (id && !c) return 0;
	/* Another thread may go on from here: everything written so far has to be visible to it. */
	ring_publish(); __sync_synchronize();
	if (id && c != cur) { cur = c; send_state(); }
	current_id = id;
	return 1;
}
API int wgeCurrent(void) { return current_id; }
/* Size of what the program draws into; the page scales it to its canvas. */
API void wgeSetSize(int w, int h)
{
	if (!ring_open()) return;
	window_w = w; window_h = h;
	uint32_t *o = rec(OP_RESIZE, 3); o[1] = w; o[2] = h;
	ring_publish();
}
API void wgeSwapInterval(int n) { interval = n; rec(OP_SWAP_INTERVAL, 2)[1] = n; }
API void wgeSwap(void)
{
	if (R.dead) return;
	rec(OP_SWAP, 2)[1] = ++R.frame;
	ring_publish();
	static int asked;
	if (!asked) { const char *e = getenv("WGE_AHEAD"); if (e) latency = atoi(e); asked = 1; }
	uint32_t seen;
	while ((int32_t)(R.frame - (seen = get(&R.h[H_SHOWN]))) >= latency) ring_sleep(&R.h[H_SHOWN], seen);
}
/* The shared piece, for input and sound */
API volatile uint32_t *wgeShared(void) { return ring_open() ? R.h : NULL; }

/* glX: just enough for programs that look for it */
typedef struct { void *visual; unsigned long visualid; int screen, depth, class_; unsigned long r, g, b; int cmap, bpr; } visual_info;
typedef void Display_; typedef unsigned long XID_;
static int one_config;
API visual_info *glXChooseVisual(Display_ *d, int s, int *a) { (void)d; (void)a; visual_info *v = calloc(1, sizeof *v); v->visualid = 0x21; v->screen = s; v->depth = 24; v->class_ = 4; v->r = 0xff0000; v->g = 0xff00; v->b = 0xff; v->cmap = 256; v->bpr = 8; return v; }
API void *glXCreateContext(Display_ *d, visual_info *v, void *share, int direct) { (void)d; (void)v; (void)share; (void)direct; return (void *)(intptr_t)wgeCreateContext(); }
API void *glXCreateNewContext(Display_ *d, void *c, int t, void *share, int direct) { (void)d; (void)c; (void)t; (void)share; (void)direct; return (void *)(intptr_t)wgeCreateContext(); }
API void *glXCreateContextAttribsARB(Display_ *d, void *c, void *share, int direct, const int *a) { (void)d; (void)c; (void)share; (void)direct; (void)a; return (void *)(intptr_t)wgeCreateContext(); }
API void glXDestroyContext(Display_ *d, void *c) { (void)d; wgeDeleteContext((intptr_t)c); }
static XID_ drawable;
API int glXMakeCurrent(Display_ *d, XID_ w, void *c) { (void)d; drawable = w; return wgeMakeCurrent((intptr_t)c); }
API int glXMakeContextCurrent(Display_ *d, XID_ w, XID_ r, void *c) { (void)r; return glXMakeCurrent(d, w, c); }
API void glXSwapBuffers(Display_ *d, XID_ w) { (void)d; (void)w; wgeSwap(); }
API void *glXGetCurrentContext(void) { return (void *)(intptr_t)current_id; }
API XID_ glXGetCurrentDrawable(void) { return drawable; }
API XID_ glXGetCurrentReadDrawable(void) { return drawable; }
API void *glXGetCurrentDisplay(void) { return NULL; }
API int glXIsDirect(Display_ *d, void *c) { (void)d; (void)c; return 1; }
API int glXQueryExtension(Display_ *d, int *e, int *v) { (void)d; if (e) *e = 0; if (v) *v = 0; return 1; }
API int glXQueryVersion(Display_ *d, int *a, int *b) { (void)d; *a = 1; *b = 4; return 1; }
static const char glx_ext[] = "GLX_ARB_create_context GLX_ARB_create_context_profile GLX_ARB_get_proc_address GLX_ARB_multisample GLX_EXT_swap_control GLX_SGI_swap_control GLX_MESA_swap_control";
API const char *glXQueryExtensionsString(Display_ *d, int s) { (void)d; (void)s; return glx_ext; }
API const char *glXGetClientString(Display_ *d, int n) { (void)d; return n == 1 ? "wge" : n == 2 ? "1.4" : glx_ext; }
API const char *glXQueryServerString(Display_ *d, int s, int n) { (void)s; return glXGetClientString(d, n); }
static int config_value(int a) { switch (a) { case 2: return 32; case 5: case 0x8012: return 1; case 8: case 9: case 10: case 11: case 13: return 8; case 12: return 24; case 0x8010: return 7; case 0x8011: return 1; case 0x8013: return 1; case 0x800B: return 0x21; case 0x22: return 0x8002; case 1: case 4: return 1; } return 0; }
API int glXGetConfig(Display_ *d, visual_info *v, int a, int *o) { (void)d; (void)v; *o = config_value(a); return 0; }
API int glXGetFBConfigAttrib(Display_ *d, void *c, int a, int *o) { (void)d; (void)c; *o = config_value(a); return 0; }
API void **glXChooseFBConfig(Display_ *d, int s, const int *a, int *n) { (void)d; (void)s; (void)a; void **r = malloc(sizeof *r); *r = &one_config; *n = 1; return r; }
API void **glXGetFBConfigs(Display_ *d, int s, int *n) { return glXChooseFBConfig(d, s, NULL, n); }
API visual_info *glXGetVisualFromFBConfig(Display_ *d, void *c) { (void)c; return glXChooseVisual(d, 0, NULL); }
API XID_ glXCreateWindow(Display_ *d, void *c, XID_ w, const int *a) { (void)d; (void)c; (void)a; return w; }
API void glXDestroyWindow(Display_ *d, XID_ w) { (void)d; (void)w; }
API void glXWaitGL(void) { glFlush(); }
API void glXWaitX(void) {}
API void glXSwapIntervalEXT(Display_ *d, XID_ w, int n) { (void)d; (void)w; wgeSwapInterval(n); }
API int glXSwapIntervalSGI(int n) { wgeSwapInterval(n); return 0; }
API int glXSwapIntervalMESA(unsigned n) { wgeSwapInterval(n); return 0; }
API int glXGetSwapIntervalMESA(void) { return interval; }
API void glXQueryDrawable(Display_ *d, XID_ w, int a, unsigned *v) { (void)d; (void)w; *v = a == 0x801D ? (unsigned)window_w : a == 0x801E ? (unsigned)window_h : a == 0x20F1 ? (unsigned)interval : 0; }

API void *glXGetProcAddress(const GLubyte *name);
ALIAS(glXGetProcAddressARB, glXGetProcAddress)
#ifndef NO_NAMES
static const struct { const char *name; void *fn; } name_table[] = {
#include "names.inc"
};
API void *wgeGetProc(const char *name)
{
	int lo = 0, hi = sizeof name_table / sizeof *name_table - 1;
	while (lo <= hi) {
		int m = (lo + hi) / 2, c = strcmp(name, name_table[m].name);
		if (!c) return name_table[m].fn;
		if (c < 0) hi = m - 1; else lo = m + 1;
	}
	wge_log("%s: not there", name);
	return NULL;
}
#else
API void *wgeGetProc(const char *name);
#endif
API void *glXGetProcAddress(const GLubyte *name) { return wgeGetProc((const char *)name); }
