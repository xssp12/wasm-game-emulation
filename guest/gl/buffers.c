/* Buffers. Data are copied into the ring at once, so a program may overwrite its memory right after the call and fences never have to wait. */
#define CHUNK (1u << 20)

static uint32_t *buffer_slot(GLenum target)
{
	switch (target) {
	case GL_ARRAY_BUFFER: return &S.array;
	case GL_ELEMENT_ARRAY_BUFFER: return &V->element;
	case GL_PIXEL_PACK_BUFFER: return &S.pack_buffer;
	case GL_PIXEL_UNPACK_BUFFER: return &S.unpack_buffer;
	case GL_COPY_READ_BUFFER: return &S.copy_read;
	case GL_COPY_WRITE_BUFFER: return &S.copy_write;
	case GL_UNIFORM_BUFFER: return &S.uniform;
	case GL_TEXTURE_BUFFER: return &S.texbuf;
	}
	fail(GL_INVALID_ENUM);
	return NULL;
}
static struct buf *buffer_at(GLenum target, uint32_t *id)
{
	uint32_t *s = buffer_slot(target);
	if (!s) return NULL;
	if (!(*id = *s)) { fail(GL_INVALID_OPERATION); return NULL; }
	return item(&bufs, *id, 1);
}

API void glGenBuffers(GLsizei n, GLuint *ids) { gen(&bufs, n, ids); }
API GLboolean glIsBuffer(GLuint id) { return id && item(&bufs, id, 0) != NULL; }
API void glDeleteBuffers(GLsizei n, const GLuint *ids)
{
	send_delete(K_BUFFER, n, ids);
	for (int i = 0; i < n; i++) {
		uint32_t id = ids[i];
		struct buf *b = id ? item(&bufs, id, 0) : NULL;
		if (!b) continue;
		free(b->shadow); forget(&bufs, id);
		if (S.array == id) S.array = 0;
		if (V->element == id) V->element = 0;
		if (S.pack_buffer == id) S.pack_buffer = 0;
		if (S.unpack_buffer == id) S.unpack_buffer = 0;
		if (S.copy_read == id) S.copy_read = 0;
		if (S.copy_write == id) S.copy_write = 0;
		if (S.uniform == id) S.uniform = 0;
		for (int k = 0; k < ATTRS; k++) if (V->a[k].buffer == id) V->a[k].buffer = 0;
	}
}
API void glBindBuffer(GLenum target, GLuint id)
{
	uint32_t *s = buffer_slot(target);
	if (!s) return;
	if (id) item(&bufs, id, 1);
	*s = id;
	/* The player gets a buffer's name with each record that needs one; only the index buffer is part of its own state. */
	if (target == GL_ELEMENT_ARRAY_BUFFER) { uint32_t *w = rec(OP_BIND_BUFFER, 3); w[1] = target; w[2] = id; }
}
static void bind_range(GLenum target, GLuint index, GLuint id, uint32_t off, uint32_t size)
{
	uint32_t *s = buffer_slot(target);
	if (s) *s = id;
	if (id) item(&bufs, id, 1);
	uint32_t *w = rec(OP_BIND_BUFFER_RANGE, 6);
	w[1] = target; w[2] = index; w[3] = id; w[4] = off; w[5] = size;
}
API void glBindBufferBase(GLenum target, GLuint index, GLuint id) { bind_range(target, index, id, 0, 0); }
API void glBindBufferRange(GLenum target, GLuint index, GLuint id, GLintptr off, GLsizeiptr size) { bind_range(target, index, id, off, size); }

static void send_range(uint32_t id, uint32_t off, uint32_t size, const uint8_t *p)
{
	while (size) {
		uint32_t n = size > CHUNK ? CHUNK : size, *w = rec_long(OP_BUFFER_SUB, 5 + WORDS(n));
		w[2] = id; w[3] = off; w[4] = n; copy_in(w + 5, p, n);
		off += n; p += n; size -= n;
	}
}
static void send_new(GLenum target, uint32_t id, uint32_t size, uint32_t usage)
{
	uint32_t *w = rec(OP_BUFFER_DATA, 5);
	w[1] = target; w[2] = id; w[3] = size; w[4] = usage;
}
API void glBufferData(GLenum target, GLsizeiptr size, const void *data, GLenum usage)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b) return;
	b->mapped = NULL;
	if (b->size != (uint32_t)size) { free(b->shadow); b->shadow = NULL; }
	b->size = size; b->usage = usage; b->defined = data != NULL;
	if (R.file >= 0 && !b->shadow) b->shadow = calloc(1, size ? size : 1);
	send_new(target, id, size, usage);
	if (!data) return;
	if (b->shadow) memcpy(b->shadow, data, size);
	send_range(id, 0, size, data);
}
API void glBufferStorage(GLenum target, GLsizeiptr size, const void *data, GLbitfield flags) { (void)flags; glBufferData(target, size, data, GL_DYNAMIC_DRAW); }
API void glBufferSubData(GLenum target, GLintptr off, GLsizeiptr size, const void *data)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b) return;
	if (off < 0 || size < 0 || (uint64_t)off + size > b->size) { fail(GL_INVALID_VALUE); return; }
	b->defined = 1;
	if (b->shadow) memcpy(b->shadow + off, data, size);
	send_range(id, off, size, data);
}
/* The buffer's bytes in the guest. Asks the player only if they were sent away earlier without a copy: once for each buffer at most. */
static uint8_t *shadow(uint32_t id, struct buf *b, int contents)
{
	if (b->shadow) return b->shadow;
	b->shadow = malloc(b->size ? b->size : 1);
	if (!contents || !b->defined) return b->shadow;
	wge_log("buffer %u: %u bytes read back", id, b->size);
	for (uint32_t off = 0; off < b->size; ) {
		uint32_t n = b->size - off, got, max = R.dead ? n : R.h[H_ANSWER_SIZE] & ~4095u;
		if (n > max) n = max;
		uint32_t *w = rec(OP_BUFFER_GET, 5);
		w[1] = ++R.question; w[2] = id; w[3] = off; w[4] = n;
		const uint32_t *a = ring_answer(&got);
		if (got) memcpy(b->shadow + off, a, n);
		off += n;
	}
	return b->shadow;
}
API void glGetBufferSubData(GLenum target, GLintptr off, GLsizeiptr size, void *data)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b) return;
	if (off < 0 || size < 0 || (uint64_t)off + size > b->size) { fail(GL_INVALID_VALUE); return; }
	memcpy(data, shadow(id, b, 1) + off, size);
}
API void *glMapBufferRange(GLenum target, GLintptr off, GLsizeiptr len, GLbitfield access)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b) return NULL;
	if (off < 0 || len < 0 || (uint64_t)off + len > b->size) { fail(GL_INVALID_VALUE); return NULL; }
	if (b->mapped) { fail(GL_INVALID_OPERATION); return NULL; }
	if (access & GL_MAP_INVALIDATE_BUFFER_BIT) { b->defined = 0; send_new(target, id, b->size, b->usage); }
	/* Old bytes matter if they are read, or if the whole range is sent back although only a part of it was written. */
	int contents = (access & GL_MAP_READ_BIT) || !(access & (GL_MAP_INVALIDATE_RANGE_BIT | GL_MAP_INVALIDATE_BUFFER_BIT | GL_MAP_FLUSH_EXPLICIT_BIT));
	b->mapped = shadow(id, b, contents) + off;
	b->map_off = off; b->map_len = len; b->access = access;
	return b->mapped;
}
API void *glMapBuffer(GLenum target, GLenum access)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b) return NULL;
	return glMapBufferRange(target, 0, b->size, access == GL_READ_ONLY ? GL_MAP_READ_BIT : access == GL_WRITE_ONLY ? GL_MAP_WRITE_BIT : GL_MAP_READ_BIT | GL_MAP_WRITE_BIT);
}
API void glFlushMappedBufferRange(GLenum target, GLintptr off, GLsizeiptr len)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b || !b->mapped) return;
	b->defined = 1;
	send_range(id, b->map_off + off, len, b->mapped + off);
}
API GLboolean glUnmapBuffer(GLenum target)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b || !b->mapped) { fail(GL_INVALID_OPERATION); return GL_FALSE; }
	if ((b->access & GL_MAP_WRITE_BIT) && !(b->access & GL_MAP_FLUSH_EXPLICIT_BIT)) { b->defined = 1; send_range(id, b->map_off, b->map_len, b->mapped); }
	b->mapped = NULL;
	return GL_TRUE;
}
API void glGetBufferPointerv(GLenum target, GLenum pname, void **p)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	(void)pname; *p = b ? b->mapped : NULL;
}
API void glGetBufferParameteriv(GLenum target, GLenum pname, GLint *p)
{
	uint32_t id; struct buf *b = buffer_at(target, &id);
	if (!b) return;
	switch (pname) {
	case GL_BUFFER_SIZE: *p = b->size; break;
	case GL_BUFFER_USAGE: *p = b->usage; break;
	case GL_BUFFER_MAPPED: *p = b->mapped != NULL; break;
	case GL_BUFFER_ACCESS: *p = (b->access & 3) == 3 || !b->access ? GL_READ_WRITE : b->access & GL_MAP_READ_BIT ? GL_READ_ONLY : GL_WRITE_ONLY; break;
	case GL_BUFFER_ACCESS_FLAGS: *p = b->access; break;
	case GL_BUFFER_MAP_OFFSET: *p = b->map_off; break;
	case GL_BUFFER_MAP_LENGTH: *p = b->map_len; break;
	case GL_BUFFER_SERIALIZED_MODIFY_APPLE: case GL_BUFFER_FLUSHING_UNMAP_APPLE: *p = 1; break;
	default: fail(GL_INVALID_ENUM);
	}
}
API void glCopyBufferSubData(GLenum from, GLenum to, GLintptr a, GLintptr c, GLsizeiptr size)
{
	uint32_t f, t; struct buf *x = buffer_at(from, &f), *y = buffer_at(to, &t);
	if (!x || !y) return;
	uint32_t *w = rec(OP_BUFFER_COPY, 6);
	w[1] = f; w[2] = t; w[3] = a; w[4] = c; w[5] = size;
	y->defined = 1; free(y->shadow); y->shadow = NULL;
}
ALIAS(glGenBuffersARB, glGenBuffers) ALIAS(glIsBufferARB, glIsBuffer) ALIAS(glDeleteBuffersARB, glDeleteBuffers) ALIAS(glBindBufferARB, glBindBuffer)
ALIAS(glBindBufferBaseEXT, glBindBufferBase) ALIAS(glBindBufferRangeEXT, glBindBufferRange)
ALIAS(glBufferDataARB, glBufferData) ALIAS(glBufferSubDataARB, glBufferSubData) ALIAS(glGetBufferSubDataARB, glGetBufferSubData) ALIAS(glMapBufferARB, glMapBuffer)
ALIAS(glUnmapBufferARB, glUnmapBuffer) ALIAS(glGetBufferPointervARB, glGetBufferPointerv) ALIAS(glGetBufferParameterivARB, glGetBufferParameteriv)
ALIAS(glFlushMappedBufferRangeAPPLE, glFlushMappedBufferRange) ALIAS(glCopyBufferSubDataEXT, glCopyBufferSubData)
API void glBufferParameteriAPPLE(GLenum t, GLenum p, GLint v) { (void)t; (void)p; (void)v; }

/* Vertex array objects */
API void glGenVertexArrays(GLsizei n, GLuint *ids) { gen(&vaos, n, ids); }
API GLboolean glIsVertexArray(GLuint id) { return id && item(&vaos, id, 0) != NULL; }
API void glBindVertexArray(GLuint id)
{
	S.vao = id; V = id ? item(&vaos, id, 1) : &cur->vao0;
	uint32_t *w = rec(OP_BIND_VAO, 2); w[1] = id;
}
API void glDeleteVertexArrays(GLsizei n, const GLuint *ids)
{
	for (int i = 0; i < n; i++) if (ids[i] && ids[i] == S.vao) glBindVertexArray(0);
	send_delete(K_VAO, n, ids);
	for (int i = 0; i < n; i++) if (ids[i]) forget(&vaos, ids[i]);
}
ALIAS(glGenVertexArraysAPPLE, glGenVertexArrays) ALIAS(glBindVertexArrayAPPLE, glBindVertexArray) ALIAS(glDeleteVertexArraysAPPLE, glDeleteVertexArrays)
