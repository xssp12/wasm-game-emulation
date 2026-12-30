/* Shaders, programs, uniforms. One question after each link brings all names and places; everything else needs no answer. */
static uint32_t new_object(int is_program)
{
	static uint32_t next;
	do next++; while (item(&shaders, next, 0) || item(&programs, next, 0));
	item(is_program ? &programs : &shaders, next, 1);
	return next;
}
API GLuint glCreateShader(GLenum type) { uint32_t id = new_object(0); ((struct shader *)item(&shaders, id, 1))->type = type; return id; }
API GLuint glCreateProgram(void) { uint32_t id = new_object(1); rec(OP_PROGRAM_NEW, 2)[1] = id; return id; }
API GLboolean glIsShader(GLuint id) { return id && item(&shaders, id, 0) != NULL; }
API GLboolean glIsProgram(GLuint id) { return id && item(&programs, id, 0) != NULL; }
API void glDeleteShader(GLuint id)
{
	struct shader *s = id ? item(&shaders, id, 0) : NULL;
	if (!s) return;
	send_delete(K_SHADER, 1, &id);
	free(s->src); free(s->log); forget(&shaders, id);
}
static void drop_info(struct program *p)
{
	for (uint32_t i = 0; i < p->nu; i++) free(p->u[i].name);
	for (uint32_t i = 0; i < p->na; i++) free(p->a[i].name);
	free(p->u); free(p->a); free(p->log);
	p->u = p->a = NULL; p->log = NULL; p->nu = p->na = p->nblocks = 0; p->asked = 0; p->ok = 0;
}
API void glDeleteProgram(GLuint id)
{
	struct program *p = id ? item(&programs, id, 0) : NULL;
	if (!p) return;
	send_delete(K_PROGRAM, 1, &id);
	drop_info(p); forget(&programs, id);
}
API void glShaderSource(GLuint id, GLsizei n, const GLchar *const *str, const GLint *len)
{
	struct shader *s = item(&shaders, id, 0);
	if (!s) { fail(GL_INVALID_VALUE); return; }
	size_t total = 0;
	for (int i = 0; i < n; i++) total += len && len[i] >= 0 ? (size_t)len[i] : strlen(str[i]);
	free(s->src); s->src = malloc(total + 1); s->len = 0;
	for (int i = 0; i < n; i++) { size_t k = len && len[i] >= 0 ? (size_t)len[i] : strlen(str[i]); memcpy(s->src + s->len, str[i], k); s->len += k; }
	s->src[s->len] = 0;
}
API void glCompileShader(GLuint id)
{
	struct shader *s = item(&shaders, id, 0);
	if (!s) { fail(GL_INVALID_VALUE); return; }
	uint32_t *w = rec_long(OP_SHADER_COMPILE, 5 + WORDS(s->len));
	w[2] = id; w[3] = s->type; w[4] = s->len; copy_in(w + 5, s->src ? s->src : "", s->len);
	s->asked = 0;
}
static char *text(const void *p, uint32_t n) { char *s = malloc(n + 1); memcpy(s, p, n); s[n] = 0; return s; }
static struct shader *shader_info(GLuint id)
{
	struct shader *s = item(&shaders, id, 0);
	if (!s || s->asked) return s;
	if (R.guess) { free(s->log); s->ok = 1; s->log = text("", 0); s->asked = 1; return s; }
	uint32_t *w = rec(OP_SHADER_INFO, 3), n; w[1] = ++R.question; w[2] = id;
	const uint32_t *a = ring_answer(&n);
	free(s->log); s->ok = n ? (int)a[0] : 1; s->log = n ? text(a + 2, a[1]) : text("", 0); s->asked = 1;
	return s;
}
API void glLinkProgram(GLuint id)
{
	struct program *p = item(&programs, id, 0);
	if (!p) { fail(GL_INVALID_VALUE); return; }
	drop_info(p);
	rec(OP_PROGRAM_LINK, 2)[1] = id;
}
static struct program *program_info(GLuint id)
{
	struct program *p = item(&programs, id, 0);
	if (!p || p->asked) return p;
	if (R.guess) { drop_info(p); p->ok = 1; p->log = text("", 0); p->asked = 1; return p; }
	uint32_t *w = rec(OP_PROGRAM_INFO, 3), n; w[1] = ++R.question; w[2] = id;
	const uint32_t *a = ring_answer(&n);
	p->asked = 1;
	if (!n) { p->ok = 1; p->log = text("", 0); return p; }
	p->ok = a[0]; p->nu = a[1]; p->na = a[2]; p->nblocks = a[3]; p->log = text(a + 5, a[4]); a += 5 + WORDS(a[4]);
	p->u = calloc(p->nu + 1, sizeof *p->u); p->a = calloc(p->na + 1, sizeof *p->a);
	for (uint32_t i = 0; i < p->nu + p->na; i++) {
		struct uniform *u = i < p->nu ? &p->u[i] : &p->a[i - p->nu];
		u->type = a[0]; u->size = a[1]; u->loc = a[2]; u->name = text(a + 4, a[3]);
		a += 4 + WORDS(a[3]);
	}
	return p;
}
static void put_log(const char *log, GLsizei max, GLsizei *len, GLchar *out)
{
	GLsizei n = log ? strlen(log) : 0;
	if (max <= 0) { if (len) *len = 0; return; }
	if (n > max - 1) n = max - 1;
	if (out) { memcpy(out, log ? log : "", n); out[n] = 0; }
	if (len) *len = n;
}
static int longest(struct uniform *u, uint32_t n) { size_t m = 0; for (uint32_t i = 0; i < n; i++) if (strlen(u[i].name) + 1 > m) m = strlen(u[i].name) + 1; return m; }
API void glGetShaderiv(GLuint id, GLenum pname, GLint *v)
{
	struct shader *s = item(&shaders, id, 0);
	if (!s) { fail(GL_INVALID_VALUE); return; }
	switch (pname) {
	case GL_COMPILE_STATUS: *v = shader_info(id)->ok; break;
	case GL_INFO_LOG_LENGTH: s = shader_info(id); *v = s->log[0] ? strlen(s->log) + 1 : 0; break;
	case GL_SHADER_TYPE: *v = s->type; break;
	case GL_SHADER_SOURCE_LENGTH: *v = s->src ? s->len + 1 : 0; break;
	case GL_DELETE_STATUS: *v = 0; break;
	case GL_COMPLETION_STATUS_ARB: *v = 1; break;
	default: fail(GL_INVALID_ENUM);
	}
}
API void glGetProgramiv(GLuint id, GLenum pname, GLint *v)
{
	struct program *p = program_info(id);
	if (!p) { fail(GL_INVALID_VALUE); return; }
	switch (pname) {
	case GL_LINK_STATUS: case GL_VALIDATE_STATUS: *v = p->ok; break;
	case GL_INFO_LOG_LENGTH: *v = p->log[0] ? strlen(p->log) + 1 : 0; break;
	case GL_ACTIVE_UNIFORMS: *v = p->nu; break;
	case GL_ACTIVE_ATTRIBUTES: *v = p->na; break;
	case GL_ACTIVE_UNIFORM_MAX_LENGTH: *v = longest(p->u, p->nu); break;
	case GL_ACTIVE_ATTRIBUTE_MAX_LENGTH: *v = longest(p->a, p->na); break;
	case GL_ACTIVE_UNIFORM_BLOCKS: *v = p->nblocks; break;
	case GL_ATTACHED_SHADERS: *v = 2; break;
	case GL_DELETE_STATUS: *v = 0; break;
	case GL_COMPLETION_STATUS_ARB: *v = 1; break;
	default: fail(GL_INVALID_ENUM);
	}
}
API void glGetShaderInfoLog(GLuint id, GLsizei max, GLsizei *len, GLchar *out) { struct shader *s = shader_info(id); put_log(s ? s->log : NULL, max, len, out); }
API void glGetProgramInfoLog(GLuint id, GLsizei max, GLsizei *len, GLchar *out) { struct program *p = program_info(id); put_log(p ? p->log : NULL, max, len, out); }
API void glGetShaderSource(GLuint id, GLsizei max, GLsizei *len, GLchar *out) { struct shader *s = item(&shaders, id, 0); put_log(s ? s->src : NULL, max, len, out); }

static GLint place(struct uniform *u, uint32_t n, const char *name)
{
	/* "a[3]" is three places behind "a"; the player reports arrays as "a[0]". */
	size_t l = strlen(name); int at = 0, idx = 0;
	if (l && name[l - 1] == ']') {
		size_t b = l - 1; while (b && name[b] != '[') b--;
		if (b) { idx = atoi(name + b + 1); l = b; at = 1; }
	}
	for (uint32_t i = 0; i < n; i++) {
		size_t k = strlen(u[i].name); int arr = k > 3 && !strcmp(u[i].name + k - 3, "[0]");
		if (arr) k -= 3;
		if (k == l && !memcmp(u[i].name, name, l) && (arr || !at) && idx < u[i].size) return u[i].loc < 0 ? -1 : u[i].loc + idx;
	}
	return -1;
}
/* Without asking: every name gets places of our own (4096 for each name, so that "a" + 3 works), and the player hears which. */
static GLint guess_place(struct program *p, GLuint id, const char *name)
{
	size_t l = strlen(name); int idx = 0;
	if (l && name[l - 1] == ']') { size_t b = l - 1; while (b && name[b] != '[') b--; if (b) { idx = atoi(name + b + 1); l = b; } }
	for (uint32_t i = 0; i < p->nu; i++) if (strlen(p->u[i].name) == l && !memcmp(p->u[i].name, name, l)) return p->u[i].loc + idx;
	p->u = realloc(p->u, (p->nu + 1) * sizeof *p->u);
	struct uniform *u = &p->u[p->nu++];
	u->name = text(name, l); u->size = 1; u->type = 0; u->loc = p->nu << 12;
	uint32_t *w = rec(OP_UNIFORM_NAME, 4 + WORDS(l)); w[1] = id; w[2] = u->loc; w[3] = l; copy_in(w + 4, name, l);
	return u->loc + idx;
}
API GLint glGetUniformLocation(GLuint id, const GLchar *name) { if (R.guess) { struct program *p = program_info(id); return p ? guess_place(p, id, name) : -1; } struct program *p = program_info(id); return p ? place(p->u, p->nu, name) : -1; }
API GLint glGetAttribLocation(GLuint id, const GLchar *name) { struct program *p = program_info(id); return p ? place(p->a, p->na, name) : -1; }
static void active(struct uniform *u, uint32_t n, GLuint i, GLsizei max, GLsizei *len, GLint *size, GLenum *type, GLchar *name)
{
	if (i >= n) { fail(GL_INVALID_VALUE); return; }
	if (size) *size = u[i].size;
	if (type) *type = u[i].type;
	put_log(u[i].name, max, len, name);
}
API void glGetActiveUniform(GLuint id, GLuint i, GLsizei max, GLsizei *len, GLint *size, GLenum *type, GLchar *name) { struct program *p = program_info(id); if (p) active(p->u, p->nu, i, max, len, size, type, name); }
API void glGetActiveAttrib(GLuint id, GLuint i, GLsizei max, GLsizei *len, GLint *size, GLenum *type, GLchar *name) { struct program *p = program_info(id); if (p) active(p->a, p->na, i, max, len, size, type, name); }
static void bind_name(uint32_t op, GLuint id, GLuint i, const char *name)
{
	uint32_t n = strlen(name), *w = rec(op, 4 + WORDS(n)); w[1] = id; w[2] = i; w[3] = n; copy_in(w + 4, name, n);
}
API void glBindAttribLocation(GLuint id, GLuint i, const GLchar *name) { bind_name(OP_BIND_ATTRIB, id, i, name); }
API void glBindFragDataLocation(GLuint id, GLuint i, const GLchar *name) { bind_name(OP_BIND_FRAG, id, i, name); }
API GLint glGetFragDataLocation(GLuint id, const GLchar *name) { (void)id; (void)name; return 0; }
ALIAS(glBindFragDataLocationEXT, glBindFragDataLocation) ALIAS(glGetFragDataLocationEXT, glGetFragDataLocation)
API GLuint glGetUniformBlockIndex(GLuint id, const GLchar *name)
{
	uint32_t n = strlen(name), *w = rec(OP_UNIFORM_BLOCK, 5 + WORDS(n)); w[1] = ++R.question; w[2] = id; w[3] = 0; w[4] = n; copy_in(w + 5, name, n);
	const uint32_t *a = ring_answer(&n);
	return n ? a[0] : GL_INVALID_INDEX;
}
API void glUniformBlockBinding(GLuint id, GLuint block, GLuint binding) { uint32_t *w = rec(OP_UNIFORM_BLOCK, 5); w[1] = 0; w[2] = id; w[3] = block; w[4] = binding; }

/* The old ARB_shader_objects names. Objects of both kinds share their names, so a name says what it is. */
API GLhandleARB glCreateShaderObjectARB(GLenum type) { return glCreateShader(type); }
ALIAS(glCreateProgramObjectARB, glCreateProgram) ALIAS(glLinkProgramARB, glLinkProgram) ALIAS(glCompileShaderARB, glCompileShader)
ALIAS(glGetUniformLocationARB, glGetUniformLocation) ALIAS(glGetAttribLocationARB, glGetAttribLocation) ALIAS(glBindAttribLocationARB, glBindAttribLocation)
ALIAS(glGetActiveUniformARB, glGetActiveUniform) ALIAS(glGetActiveAttribARB, glGetActiveAttrib) ALIAS(glShaderSourceARB, glShaderSource) ALIAS(glGetShaderSourceARB, glGetShaderSource)
API void glDeleteObjectARB(GLhandleARB id) { if (item(&programs, id, 0)) glDeleteProgram(id); else glDeleteShader(id); }
API void glGetObjectParameterivARB(GLhandleARB id, GLenum pname, GLint *v)
{
	int prog = item(&programs, id, 0) != NULL;
	if (pname == GL_OBJECT_TYPE_ARB) *v = prog ? GL_PROGRAM_OBJECT_ARB : GL_SHADER_OBJECT_ARB;
	else if (prog) glGetProgramiv(id, pname, v);
	else glGetShaderiv(id, pname == GL_OBJECT_SUBTYPE_ARB ? GL_SHADER_TYPE : pname, v);
}
API void glGetObjectParameterfvARB(GLhandleARB id, GLenum pname, GLfloat *v) { GLint i = 0; glGetObjectParameterivARB(id, pname, &i); *v = i; }
API void glGetInfoLogARB(GLhandleARB id, GLsizei max, GLsizei *len, GLcharARB *out) { if (item(&programs, id, 0)) glGetProgramInfoLog(id, max, len, out); else glGetShaderInfoLog(id, max, len, out); }
API GLhandleARB glGetHandleARB(GLenum p) { (void)p; return S.program; }

/* Uniforms: w[1] = place, the values follow. */
static inline void uniform(uint32_t op, GLint loc, int n, int count, const void *v)
{
	if (loc < 0 || count <= 0) return;
	uint32_t *w = rec(op, 2 + n * count);
	w[1] = loc; memcpy(w + 2, v, 4 * n * count);
}
#define UNI(T, suffix, K) \
	API void glUniform1##suffix(GLint l, T a) { uniform(OP_U_##K##1, l, 1, 1, &a); } \
	API void glUniform2##suffix(GLint l, T a, T b) { T v[2] = { a, b }; uniform(OP_U_##K##2, l, 2, 1, v); } \
	API void glUniform3##suffix(GLint l, T a, T b, T c) { T v[3] = { a, b, c }; uniform(OP_U_##K##3, l, 3, 1, v); } \
	API void glUniform4##suffix(GLint l, T a, T b, T c, T d) { T v[4] = { a, b, c, d }; uniform(OP_U_##K##4, l, 4, 1, v); } \
	API void glUniform1##suffix##v(GLint l, GLsizei n, const T *v) { uniform(OP_U_##K##1, l, 1, n, v); } \
	API void glUniform2##suffix##v(GLint l, GLsizei n, const T *v) { uniform(OP_U_##K##2, l, 2, n, v); } \
	API void glUniform3##suffix##v(GLint l, GLsizei n, const T *v) { uniform(OP_U_##K##3, l, 3, n, v); } \
	API void glUniform4##suffix##v(GLint l, GLsizei n, const T *v) { uniform(OP_U_##K##4, l, 4, n, v); }
UNI(GLfloat, f, F) UNI(GLint, i, I) UNI(GLuint, ui, U)
#define UNI_ARB(x) ALIAS(glUniform##x##ARB, glUniform##x)
UNI_ARB(1f) UNI_ARB(2f) UNI_ARB(3f) UNI_ARB(4f) UNI_ARB(1i) UNI_ARB(2i) UNI_ARB(3i) UNI_ARB(4i)
UNI_ARB(1fv) UNI_ARB(2fv) UNI_ARB(3fv) UNI_ARB(4fv) UNI_ARB(1iv) UNI_ARB(2iv) UNI_ARB(3iv) UNI_ARB(4iv)
static void matrix(uint32_t op, GLint loc, int cols, int rows, int count, int transpose, const float *v)
{
	if (loc < 0 || count <= 0) return;
	int n = cols * rows;
	uint32_t *w = rec(op, 2 + n * count); w[1] = loc;
	if (!transpose) { memcpy(w + 2, v, 4 * n * count); return; }
	for (int m = 0; m < count; m++) for (int c = 0; c < cols; c++) for (int r = 0; r < rows; r++) wf(w + 2 + m * n + c * rows + r, v[m * n + r * cols + c]);
}
#define UMAT(name, K, c, r) API void glUniformMatrix##name##fv(GLint l, GLsizei n, GLboolean t, const GLfloat *v) { matrix(OP_U_M##K, l, c, r, n, t, v); }
UMAT(2, 2, 2, 2) UMAT(3, 3, 3, 3) UMAT(4, 4, 4, 4) UMAT(2x3, 23, 2, 3) UMAT(3x2, 32, 3, 2) UMAT(2x4, 24, 2, 4) UMAT(4x2, 42, 4, 2) UMAT(3x4, 34, 3, 4) UMAT(4x3, 43, 4, 3)
ALIAS(glUniformMatrix2fvARB, glUniformMatrix2fv) ALIAS(glUniformMatrix3fvARB, glUniformMatrix3fv) ALIAS(glUniformMatrix4fvARB, glUniformMatrix4fv)
API void glGetUniformfv(GLuint id, GLint loc, GLfloat *v)
{
	uint32_t *w = rec(OP_UNIFORM_GET, 4), n; w[1] = ++R.question; w[2] = id; w[3] = loc;
	const uint32_t *a = ring_answer(&n); memcpy(v, a, n);
}
API void glGetUniformiv(GLuint id, GLint loc, GLint *v) { float f[16] = { 0 }; glGetUniformfv(id, loc, f); v[0] = (GLint)f[0]; }
ALIAS(glGetUniformfvARB, glGetUniformfv) ALIAS(glGetUniformivARB, glGetUniformiv)

/* ARB_vertex_program, ARB_fragment_program */
API void glGenProgramsARB(GLsizei n, GLuint *ids) { gen(&arbs, n, ids); }
API void glDeleteProgramsARB(GLsizei n, const GLuint *ids) { send_delete(K_ARB, n, ids); for (int i = 0; i < n; i++) if (ids[i]) forget(&arbs, ids[i]); }
API GLboolean glIsProgramARB(GLuint id) { return id && item(&arbs, id, 0) != NULL; }
API void glBindProgramARB(GLenum target, GLuint id)
{
	if (id) item(&arbs, id, 1);
	*(target == GL_VERTEX_PROGRAM_ARB ? &S.arb_vp : &S.arb_fp) = id;
	uint32_t *w = rec(OP_ARB_BIND, 3); w[1] = target; w[2] = id;
}
static int arb_error = -1, arb_asked = 1; static char *arb_text;
API void glProgramStringARB(GLenum target, GLenum fmt, GLsizei len, const void *str)
{
	(void)fmt;
	uint32_t *w = rec_long(OP_ARB_STRING, 4 + WORDS(len)); w[2] = target; w[3] = len; copy_in(w + 4, str, len);
	arb_asked = 0;
}
static void arb_info(void)
{
	if (arb_asked) return;
	uint32_t *w = rec(OP_ARB_INFO, 2), n; w[1] = ++R.question;
	const uint32_t *a = ring_answer(&n);
	arb_asked = 1; arb_error = n ? (int)a[0] : -1; free(arb_text); arb_text = n ? text(a + 2, a[1]) : text("", 0);
}
static void arb_param(uint32_t op, GLenum target, GLuint i, int n, const float *v)
{
	uint32_t *w = rec(op, 3 + n * 4); w[1] = target; w[2] = i; memcpy(w + 3, v, n * 16);
}
#define ARBP(Name, OPN) \
	API void glProgram##Name##4fvARB(GLenum t, GLuint i, const GLfloat *v) { arb_param(OPN, t, i, 1, v); } \
	API void glProgram##Name##4fARB(GLenum t, GLuint i, GLfloat x, GLfloat y, GLfloat z, GLfloat w) { float v[4] = { x, y, z, w }; arb_param(OPN, t, i, 1, v); } \
	API void glProgram##Name##4dvARB(GLenum t, GLuint i, const GLdouble *d) { float v[4] = { d[0], d[1], d[2], d[3] }; arb_param(OPN, t, i, 1, v); }
ARBP(EnvParameter, OP_ARB_ENV) ARBP(LocalParameter, OP_ARB_LOCAL)
API void glProgramEnvParameters4fvEXT(GLenum t, GLuint i, GLsizei n, const GLfloat *v) { arb_param(OP_ARB_ENV, t, i, n, v); }
API void glProgramLocalParameters4fvEXT(GLenum t, GLuint i, GLsizei n, const GLfloat *v) { arb_param(OP_ARB_LOCAL, t, i, n, v); }
API void glGetProgramivARB(GLenum target, GLenum pname, GLint *v)
{
	switch (pname) {
	case GL_PROGRAM_BINDING_ARB: *v = target == GL_VERTEX_PROGRAM_ARB ? S.arb_vp : S.arb_fp; break;
	case GL_PROGRAM_UNDER_NATIVE_LIMITS_ARB: *v = 1; break;
	case GL_MAX_PROGRAM_ENV_PARAMETERS_ARB: case GL_MAX_PROGRAM_LOCAL_PARAMETERS_ARB: case GL_MAX_PROGRAM_PARAMETERS_ARB: case GL_MAX_PROGRAM_NATIVE_PARAMETERS_ARB: *v = 256; break;
	case GL_MAX_PROGRAM_ATTRIBS_ARB: case GL_MAX_PROGRAM_NATIVE_ATTRIBS_ARB: *v = 16; break;
	case GL_MAX_PROGRAM_TEMPORARIES_ARB: case GL_MAX_PROGRAM_NATIVE_TEMPORARIES_ARB: *v = 32; break;
	case GL_MAX_PROGRAM_ADDRESS_REGISTERS_ARB: case GL_MAX_PROGRAM_NATIVE_ADDRESS_REGISTERS_ARB: *v = target == GL_VERTEX_PROGRAM_ARB ? 1 : 0; break;
	case GL_PROGRAM_FORMAT_ARB: *v = GL_PROGRAM_FORMAT_ASCII_ARB; break;
	case GL_PROGRAM_LENGTH_ARB: *v = 0; break;
	default: *v = 1024;
	}
}
