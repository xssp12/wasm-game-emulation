/* Textures and pixels. Rows are packed tightly in the guest, so the player never sees glPixelStore. */
static int tindex(GLenum t)
{
	switch (t) {
	case GL_TEXTURE_1D: return 0; case GL_TEXTURE_2D: return 1; case GL_TEXTURE_3D: return 2; case GL_TEXTURE_CUBE_MAP: return 3;
	case GL_TEXTURE_RECTANGLE: return 4; case GL_TEXTURE_2D_ARRAY: return 5; case GL_TEXTURE_BUFFER: return 6;
	case GL_TEXTURE_2D_MULTISAMPLE: return 7;
	}
	if (t >= GL_TEXTURE_CUBE_MAP_POSITIVE_X && t <= GL_TEXTURE_CUBE_MAP_NEGATIVE_Z) return 3;
	return 1;
}
static void levels_forget(struct tex *t);
static struct tex *tex_at(GLenum target) { return item(&texs, S.tex[S.active][tindex(target)], 1); }

API void glGenTextures(GLsizei n, GLuint *ids) { gen(&texs, n, ids); }
API GLboolean glIsTexture(GLuint id) { return id && item(&texs, id, 0) != NULL; }
API void glDeleteTextures(GLsizei n, const GLuint *ids)
{
	send_delete(K_TEXTURE, n, ids);
	for (int i = 0; i < n; i++) {
		if (!ids[i]) continue;
		for (int u = 0; u < UNITS; u++) for (int t = 0; t < 8; t++) if (S.tex[u][t] == ids[i]) S.tex[u][t] = 0;
		struct tex *t = item(&texs, ids[i], 0); if (t) levels_forget(t);
		forget(&texs, ids[i]);
	}
}
API void glActiveTexture(GLenum t)
{
	uint32_t u = t - GL_TEXTURE0;
	if (u >= UNITS) { fail(GL_INVALID_ENUM); return; }
	if (u == S.active) return;
	S.active = u;
	rec(OP_ACTIVE_TEXTURE, 2)[1] = u;
}
API void glBindTexture(GLenum target, GLuint id)
{
	uint32_t *s = &S.tex[S.active][tindex(target)];
	if (*s == id) return;
	if (id) { struct tex *t = item(&texs, id, 1); if (t && !t->target) t->target = target; }
	*s = id;
	uint32_t *w = rec(OP_BIND_TEXTURE, 3); w[1] = target; w[2] = id;
}
ALIAS(glGenTexturesEXT, glGenTextures) ALIAS(glDeleteTexturesEXT, glDeleteTextures) ALIAS(glBindTextureEXT, glBindTexture) ALIAS(glActiveTextureARB, glActiveTexture)
API GLboolean glAreTexturesResident(GLsizei n, const GLuint *ids, GLboolean *r) { (void)n; (void)ids; (void)r; return GL_TRUE; }
API void glPrioritizeTextures(GLsizei n, const GLuint *ids, const GLclampf *p) { (void)n; (void)ids; (void)p; }

API void glPixelStorei(GLenum p, GLint v)
{
	switch (p) {
	case GL_UNPACK_SWAP_BYTES: S.unpack[0] = v; break; case GL_UNPACK_LSB_FIRST: S.unpack[1] = v; break;
	case GL_UNPACK_ROW_LENGTH: S.unpack[2] = v; break; case GL_UNPACK_IMAGE_HEIGHT: S.unpack[3] = v; break;
	case GL_UNPACK_SKIP_ROWS: S.unpack[4] = v; break; case GL_UNPACK_SKIP_PIXELS: S.unpack[5] = v; break;
	case GL_UNPACK_SKIP_IMAGES: S.unpack[6] = v; break; case GL_UNPACK_ALIGNMENT: S.unpack[7] = v; break;
	case GL_PACK_SWAP_BYTES: S.pack[0] = v; break; case GL_PACK_LSB_FIRST: S.pack[1] = v; break;
	case GL_PACK_ROW_LENGTH: S.pack[2] = v; break; case GL_PACK_IMAGE_HEIGHT: S.pack[3] = v; break;
	case GL_PACK_SKIP_ROWS: S.pack[4] = v; break; case GL_PACK_SKIP_PIXELS: S.pack[5] = v; break;
	case GL_PACK_SKIP_IMAGES: S.pack[6] = v; break; case GL_PACK_ALIGNMENT: S.pack[7] = v; break;
	default: wge_log("PixelStore %#x", p);
	}
}
API void glPixelStoref(GLenum p, GLfloat v) { glPixelStorei(p, (GLint)v); }

/* Bytes of one pixel; 0 = unknown */
static int pixel_bytes(GLenum fmt, GLenum type)
{
	int c;
	switch (fmt) {
	case GL_RED: case GL_GREEN: case GL_BLUE: case GL_ALPHA: case GL_LUMINANCE: case GL_INTENSITY: case GL_DEPTH_COMPONENT: case GL_STENCIL_INDEX: case GL_RED_INTEGER: c = 1; break;
	case GL_RG: case GL_LUMINANCE_ALPHA: case GL_DEPTH_STENCIL: case GL_RG_INTEGER: c = 2; break;
	case GL_RGB: case GL_BGR: case GL_RGB_INTEGER: c = 3; break;
	case GL_RGBA: case GL_BGRA: case GL_RGBA_INTEGER: case GL_BGRA_INTEGER: c = 4; break;
	default: return 0;
	}
	switch (type) {
	case GL_UNSIGNED_BYTE: case GL_BYTE: return c;
	case GL_UNSIGNED_SHORT: case GL_SHORT: case GL_HALF_FLOAT: return c * 2;
	case GL_UNSIGNED_INT: case GL_INT: case GL_FLOAT: return c * 4;
	case GL_UNSIGNED_BYTE_3_3_2: case GL_UNSIGNED_BYTE_2_3_3_REV: return 1;
	case GL_UNSIGNED_SHORT_5_6_5: case GL_UNSIGNED_SHORT_5_6_5_REV: case GL_UNSIGNED_SHORT_4_4_4_4: case GL_UNSIGNED_SHORT_4_4_4_4_REV:
	case GL_UNSIGNED_SHORT_5_5_5_1: case GL_UNSIGNED_SHORT_1_5_5_5_REV: return 2;
	case GL_UNSIGNED_INT_8_8_8_8: case GL_UNSIGNED_INT_8_8_8_8_REV: case GL_UNSIGNED_INT_10_10_10_2: case GL_UNSIGNED_INT_2_10_10_10_REV:
	case GL_UNSIGNED_INT_24_8: case GL_UNSIGNED_INT_10F_11F_11F_REV: case GL_UNSIGNED_INT_5_9_9_9_REV: return 4;
	case GL_FLOAT_32_UNSIGNED_INT_24_8_REV: return 8;
	}
	return 0;
}
struct layout { uint32_t bpp, row, image; uint64_t skip; };
static struct layout layout(const int32_t *st, int w, int h, uint32_t bpp)
{
	struct layout l = { .bpp = bpp };
	uint32_t a = st[7];
	l.row = ((st[2] > 0 ? st[2] : w) * bpp + a - 1) & ~(a - 1);
	l.image = l.row * (st[3] > 0 ? st[3] : h);
	l.skip = (uint64_t)st[6] * l.image + (uint64_t)st[4] * l.row + (uint64_t)st[5] * bpp;
	return l;
}
/* Pixels may come from a buffer: the guest has that buffer's bytes, so the player sees ordinary uploads only. */
static const uint8_t *from_unpack(const void *p)
{
	if (!S.unpack_buffer) return p;
	struct buf *b = item(&bufs, S.unpack_buffer, 1);
	return shadow(S.unpack_buffer, b, 1) + (uintptr_t)p;
}

/* ---------------------------------------------------------------- what was uploaded
 * Some programs read a level back right after they have written it. Asking the player costs a wait each time and gives rounded values, so the bytes are kept
 * here for a while: until the level is drawn into, or until newer ones need the room (WGE_KEEP megabytes, 24; a game that reads everything back needed 6; blocks of compressed textures get an eighth of it). */
struct level {
	struct level *next, *older, *newer; struct tex *t; uint8_t *px;
	uint32_t ifmt, bytes; uint16_t fmt, type, w, h, d; uint8_t face, level, contents;
};
static struct { struct level *oldest, *newest; uint32_t bytes; } kept[2];      /* [1]: compressed */
static uint32_t keep_most(int packed) { static int64_t most = -1; if (most < 0) { const char *e = getenv("WGE_KEEP"); most = (int64_t)(e ? atoi(e) : 24) << 20; } return packed ? most / 8 : most - most / 8; }

static int face_of(GLenum t) { return t >= GL_TEXTURE_CUBE_MAP_POSITIVE_X && t <= GL_TEXTURE_CUBE_MAP_NEGATIVE_Z ? t - GL_TEXTURE_CUBE_MAP_POSITIVE_X : 0; }
static struct level *level_of(struct tex *t, GLenum target, int level, int make)
{
	int f = face_of(target); if (!t) return NULL;
	for (struct level *l = t->levels; l; l = l->next) if (l->level == level && l->face == f) return l;
	if (!make) return NULL;
	struct level *l = calloc(1, sizeof *l); if (!l) return NULL;
	l->t = t; l->face = f; l->level = level; l->next = t->levels; return t->levels = l;
}
static void level_drop(struct level *l)
{
	if (!l->px) return;
	int c = !l->type; *(l->older ? &l->older->newer : &kept[c].oldest) = l->newer; *(l->newer ? &l->newer->older : &kept[c].newest) = l->older;
	kept[c].bytes -= l->bytes; free(l->px); l->px = NULL; l->older = l->newer = NULL;
}
static int level_keep(struct level *l, GLenum fmt, GLenum type, uint32_t bytes, int zero)
{
	int c = !type; if (bytes > keep_most(c) / 2) return 0;
	while (kept[c].oldest && kept[c].bytes + bytes > keep_most(c)) level_drop(kept[c].oldest);
	if (!(l->px = zero ? calloc(1, bytes + 4) : malloc(bytes + 4))) return 0;
	l->fmt = fmt; l->type = type; l->bytes = bytes; kept[c].bytes += bytes;
	l->older = kept[c].newest; *(l->older ? &l->older->newer : &kept[c].oldest) = l; kept[c].newest = l; return 1;
}
static void levels_forget(struct tex *t) { for (struct level *l = t->levels, *n; l; l = n) { n = l->next; level_drop(l); free(l); } t->levels = NULL; }
static void level_other(GLenum target, int level)
{
	struct tex *t = tex_at(target); if (!t) return;
	if (level < 0) { for (struct level *l = t->levels; l; l = l->next) if (l->level) level_drop(l); for (int i = 1, w = t->w, h = t->h, d = t->d; w > 1 || h > 1; i++) { w = w > 1 ? w / 2 : 1; h = h > 1 ? h / 2 : 1; if (t->target == GL_TEXTURE_3D && d > 1) d /= 2; for (int f = 0; f < (tindex(target) == 3 ? 6 : 1); f++) { struct level *l = level_of(t, tindex(target) == 3 ? GL_TEXTURE_CUBE_MAP_POSITIVE_X + f : target, i, 1); if (l) { l->contents = 1; l->w = w; l->h = h; l->d = d; l->ifmt = t->fmt; } } } return; }
	struct level *l = level_of(t, target, level, 1); if (!l) return;
	level_drop(l); l->contents = 1; if (!l->w) { l->w = t->w >> level ? t->w >> level : 1; l->h = t->h >> level ? t->h >> level : 1; l->d = 1; l->ifmt = t->fmt; }
}
static void tex_drawn(uint32_t id)
{
	struct tex *t = id ? item(&texs, id, 0) : NULL; if (!t || t->drawn) return;
	t->drawn = 1; for (struct level *l = t->levels; l; l = l->next) { level_drop(l); l->contents = 1; }
}
static void tex_param(GLenum target, GLenum p, int v) { if (p == GL_GENERATE_MIPMAP) { struct tex *t = tex_at(target); if (t) t->gen_mips = v != 0; } }

/* What a format stores: parts and kind of number. Anything else is not kept. */
enum { P_L = 1, P_LA, P_RGB, P_RGBA, P_A, P_R, P_RG }; enum { T_8 = 1, T_16, T_16F, T_32F };
static int stores(uint32_t f, int *type)
{
	*type = T_8;
	switch (f) {
	case 1: case GL_LUMINANCE: case GL_LUMINANCE8: case GL_SLUMINANCE: case GL_SLUMINANCE8: return P_L; case 2: case GL_LUMINANCE_ALPHA: case GL_LUMINANCE8_ALPHA8: case GL_SLUMINANCE_ALPHA: case GL_SLUMINANCE8_ALPHA8: return P_LA;
	case 3: case GL_RGB: case GL_RGB8: case GL_SRGB: case GL_SRGB8: return P_RGB; case 4: case GL_RGBA: case GL_RGBA8: case GL_SRGB_ALPHA: case GL_SRGB8_ALPHA8: return P_RGBA;
	case GL_ALPHA: case GL_ALPHA8: return P_A; case GL_RED: case GL_R8: return P_R; case GL_RG: case GL_RG8: return P_RG;
	}
	*type = T_16;
	switch (f) { case GL_LUMINANCE16: return P_L; case GL_LUMINANCE16_ALPHA16: return P_LA; case GL_RGB16: return P_RGB; case GL_RGBA16: return P_RGBA; case GL_ALPHA16: return P_A; case GL_R16: return P_R; case GL_RG16: return P_RG; }
	*type = T_16F;
	switch (f) { case GL_LUMINANCE16F_ARB: return P_L; case GL_LUMINANCE_ALPHA16F_ARB: return P_LA; case GL_RGB16F_ARB: return P_RGB; case GL_RGBA16F_ARB: return P_RGBA; case GL_ALPHA16F_ARB: return P_A; case GL_R16F: return P_R; case GL_RG16F: return P_RG; }
	*type = T_32F;
	switch (f) { case GL_LUMINANCE32F_ARB: return P_L; case GL_LUMINANCE_ALPHA32F_ARB: return P_LA; case GL_RGB32F_ARB: return P_RGB; case GL_RGBA32F_ARB: return P_RGBA; case GL_ALPHA32F_ARB: return P_A; case GL_R32F: return P_R; case GL_RG32F: return P_RG; }
	return 0;
}
static int is_packed8(GLenum type) { return type == GL_UNSIGNED_INT_8_8_8_8_REV || type == GL_UNSIGNED_INT_8_8_8_8; }
/* 1: a level of format ifmt holds these pixels without a loss, so the bytes themselves are the answer. */
static int exact(uint32_t ifmt, GLenum fmt, GLenum type)
{
	int st, p = stores(ifmt, &st), four = fmt == GL_RGBA || fmt == GL_BGRA, three = fmt == GL_RGB || fmt == GL_BGR;
	if (!p || st != (type == GL_UNSIGNED_BYTE || (four && is_packed8(type)) ? T_8 : type == GL_UNSIGNED_SHORT ? T_16 : type == GL_HALF_FLOAT ? T_16F : type == GL_FLOAT ? T_32F : 0)) return 0;
	return four || three ? p == P_RGB || p == P_RGBA : fmt == (GLenum)(p == P_L ? GL_LUMINANCE : p == P_LA ? GL_LUMINANCE_ALPHA : p == P_A ? GL_ALPHA : p == P_R ? GL_RED : p == P_RG ? GL_RG : 0);
}
static void level_new(struct tex *t, GLenum target, int level, uint32_t ifmt, int w, int h, int d)
{
	struct level *l = level_of(t, target, level, 1); if (!l) return;
	level_drop(l); l->ifmt = ifmt; l->w = w; l->h = h; l->d = d; l->contents = t->drawn;
}
/* p: the first pixel; row, image: steps in bytes between rows and slices */
static void level_put(struct tex *t, GLenum target, int level, int x, int y, int z, int w, int h, int d, GLenum fmt, GLenum type, uint32_t bpp, const uint8_t *p, uint32_t row, uint32_t image)
{
	struct level *l = level_of(t, target, level, 1); if (!l) return;
	int all = !x && !y && !z && w == l->w && h == l->h && d == l->d, had = l->contents; l->contents = 1;
	if (t->gen_mips && level == 0) level_other(target, -1);
	if (t->drawn || !exact(l->ifmt, fmt, type) || x < 0 || y < 0 || z < 0 || x + w > l->w || y + h > l->h || z + d > l->d) { level_drop(l); return; }
	if (l->px && (l->fmt != fmt || l->type != type)) { level_drop(l); if (!all) return; }
	if (!l->px && ((had && !all) || !level_keep(l, fmt, type, (uint32_t)l->w * l->h * l->d * bpp, !all))) return;
	uint32_t to = l->w * bpp, n = w * bpp; uint8_t *q = l->px + ((size_t)(z * l->h + y) * l->w + x) * bpp;
	for (int k = 0; k < d; k++, p += image, q += (size_t)to * l->h) { if (n == to && row == n) memcpy(q, p, (size_t)n * h); else for (int r = 0; r < h; r++) memcpy(q + (size_t)r * to, p + (size_t)r * row, n); }
}
/* Place of red, green, blue, alpha in a pixel of bytes; 0 if it is not one. */
static int places(GLenum fmt, GLenum type, uint8_t at[4])
{
	int bgr = fmt == GL_BGRA || fmt == GL_BGR, n = fmt == GL_RGBA || fmt == GL_BGRA ? 4 : fmt == GL_RGB || fmt == GL_BGR ? 3 : 0;
	if (!n || (type != GL_UNSIGNED_BYTE && !(n == 4 && is_packed8(type)))) return 0;
	at[0] = bgr ? 2 : 0; at[1] = 1; at[2] = bgr ? 0 : 2; at[3] = 3;
	if (type == GL_UNSIGNED_INT_8_8_8_8) for (int i = 0; i < 4; i++) at[i] = 3 - at[i];
	return n;
}
/* The answer from our copy; 0: only the player can tell. */
static int level_get(const struct level *l, GLenum fmt, GLenum type, uint8_t *p, struct layout to)
{
	uint32_t bpp = pixel_bytes(l->fmt, l->type), from = l->w * bpp; int st, parts = stores(l->ifmt, &st); const uint8_t *q = l->px; uint8_t a[4], b[4]; int n = places(l->fmt, l->type, a), m = places(fmt, type, b), same = l->fmt == fmt && l->type == type;
	int solid = parts == P_RGB && (fmt == GL_RGBA || fmt == GL_BGRA);           /* a format without alpha reads as one, whatever was uploaded */
	if (!same && (!n || !m)) return 0;
	p += to.skip;
	for (int k = 0; k < l->d; k++, p += to.image) for (int r = 0; r < l->h; r++, q += from) {
		uint8_t *o = p + (size_t)r * to.row;
		if (same) memcpy(o, q, from); else for (int i = 0; i < l->w; i++) { uint8_t *x = o + i * m; const uint8_t *y = q + i * n; x[b[0]] = y[a[0]]; x[b[1]] = y[a[1]]; x[b[2]] = y[a[2]]; if (m == 4) x[b[3]] = n == 4 ? y[a[3]] : 255; }
		if (!solid) continue;
		if (m) for (int i = 0; i < l->w; i++) o[i * 4 + b[3]] = 255;
		else for (int i = 0; i < l->w; i++) { if (type == GL_FLOAT) { float one = 1; memcpy(o + i * 16 + 12, &one, 4); } else { uint16_t one = type == GL_HALF_FLOAT ? 0x3C00 : 0xffff; memcpy(o + i * 8 + 6, &one, 2); } }
	}
	return 1;
}

/* Sends rows as TEX_SUB records of at most 1 MiB or one row. */
static void send_pixels(GLenum target, int level, int x, int y, int z, int w, int h, int d, GLenum fmt, GLenum type, const uint8_t *p)
{
	uint32_t bpp = pixel_bytes(fmt, type);
	if (!bpp) { wge_log("pixels: format %#x type %#x", fmt, type); fail(GL_INVALID_ENUM); return; }
	struct layout l = layout(S.unpack, w, h, bpp);
	uint32_t row = w * bpp, most = CHUNK / row; if (!most) most = 1;
	p += l.skip;
	struct tex *t = tex_at(target); if (t) level_put(t, target, level, x, y, z, w, h, d, fmt, type, bpp, p, l.row, l.image);
	for (int k = 0; k < d; k++, p += l.image) for (int r = 0; r < h; ) {
		uint32_t n = (uint32_t)(h - r) > most ? most : (uint32_t)(h - r), *o = rec_long(OP_TEX_SUB, 12 + WORDS(n * row));
		o[2] = target; o[3] = level; o[4] = x; o[5] = y + r; o[6] = z + k; o[7] = w; o[8] = n; o[9] = 1; o[10] = fmt; o[11] = type;
		if (l.row == row) copy_in(o + 12, p + (size_t)r * row, n * row);
		else { o[11 + WORDS(n * row)] = 0; for (uint32_t i = 0; i < n; i++) memcpy((uint8_t *)(o + 12) + i * row, p + (size_t)(r + i) * l.row, row); }
		r += n;
	}
}
static void tex_image(GLenum target, int level, int ifmt, int w, int h, int d, GLenum fmt, GLenum type, const void *data)
{
	struct tex *t = tex_at(target);
	if (level == 0 && t) { t->w = w; t->h = h; t->d = d; t->fmt = ifmt; }
	if (t) level_new(t, target, level, ifmt, w, h, d);
	int has = (data || S.unpack_buffer) && w > 0 && h > 0 && d > 0;
	uint32_t *o = rec(OP_TEX_IMAGE, 10);
	o[1] = target; o[2] = level; o[3] = ifmt; o[4] = w; o[5] = h; o[6] = d; o[7] = fmt; o[8] = type; o[9] = has;
	if (has) send_pixels(target, level, 0, 0, 0, w, h, d, fmt, type, from_unpack(data));
}
API void glTexImage1D(GLenum t, GLint l, GLint i, GLsizei w, GLint b, GLenum f, GLenum y, const void *p) { (void)b; tex_image(t, l, i, w, 1, 1, f, y, p); }
API void glTexImage2D(GLenum t, GLint l, GLint i, GLsizei w, GLsizei h, GLint b, GLenum f, GLenum y, const void *p) { (void)b; tex_image(t, l, i, w, h, 1, f, y, p); }
API void glTexImage3D(GLenum t, GLint l, GLint i, GLsizei w, GLsizei h, GLsizei d, GLint b, GLenum f, GLenum y, const void *p) { (void)b; tex_image(t, l, i, w, h, d, f, y, p); }
API void glTexSubImage1D(GLenum t, GLint l, GLint x, GLsizei w, GLenum f, GLenum y, const void *p) { if (w > 0) send_pixels(t, l, x, 0, 0, w, 1, 1, f, y, from_unpack(p)); }
API void glTexSubImage2D(GLenum t, GLint l, GLint x, GLint yo, GLsizei w, GLsizei h, GLenum f, GLenum y, const void *p) { if (w > 0 && h > 0) send_pixels(t, l, x, yo, 0, w, h, 1, f, y, from_unpack(p)); }
API void glTexSubImage3D(GLenum t, GLint l, GLint x, GLint yo, GLint z, GLsizei w, GLsizei h, GLsizei d, GLenum f, GLenum y, const void *p) { if (w > 0 && h > 0 && d > 0) send_pixels(t, l, x, yo, z, w, h, d, f, y, from_unpack(p)); }
ALIAS(glTexImage3DEXT, glTexImage3D) ALIAS(glTexSubImage2DEXT, glTexSubImage2D) ALIAS(glTexSubImage3DEXT, glTexSubImage3D)
static void tex_storage(GLenum t, int levels, GLenum ifmt, int w, int h, int d)
{
	GLenum fmt = GL_RGBA, type = GL_UNSIGNED_BYTE;
	if (ifmt >= GL_DEPTH_COMPONENT16 && ifmt <= GL_DEPTH_COMPONENT32) { fmt = GL_DEPTH_COMPONENT; type = GL_UNSIGNED_INT; }
	else if (ifmt == GL_DEPTH24_STENCIL8) { fmt = GL_DEPTH_STENCIL; type = GL_UNSIGNED_INT_24_8; }
	for (int l = 0; l < levels; l++) {
		if (t == GL_TEXTURE_CUBE_MAP) for (int f = 0; f < 6; f++) tex_image(GL_TEXTURE_CUBE_MAP_POSITIVE_X + f, l, ifmt, w, h, 1, fmt, type, NULL);
		else tex_image(t, l, ifmt, w, h, d, fmt, type, NULL);
		w = w > 1 ? w / 2 : 1; h = h > 1 ? h / 2 : 1; if (t == GL_TEXTURE_3D) d = d > 1 ? d / 2 : 1;
	}
	uint32_t *o = rec(OP_F_TexParameteri, 4); o[1] = t; o[2] = GL_TEXTURE_MAX_LEVEL; o[3] = levels - 1;
}
API void glTexStorage2D(GLenum t, GLsizei n, GLenum f, GLsizei w, GLsizei h) { tex_storage(t, n, f, w, h, 1); }
API void glTexStorage3D(GLenum t, GLsizei n, GLenum f, GLsizei w, GLsizei h, GLsizei d) { tex_storage(t, n, f, w, h, d); }

static void compressed(uint32_t op, GLenum target, int level, GLenum fmt, int x, int y, int z, int w, int h, int d, GLsizei size, const void *data)
{
	int has = (data || S.unpack_buffer) && size > 0; struct tex *t = tex_at(target);
	const uint8_t *p = has ? from_unpack(data) : NULL;
	if (t && op == OP_TEX_CIMAGE) level_new(t, target, level, fmt, w, h, d);
	struct level *l = has ? level_of(t, target, level, 1) : NULL;
	if (l) { l->contents = 1; if (op != OP_TEX_CIMAGE) level_drop(l); else if (!t->drawn && level_keep(l, fmt, 0, size, 0)) memcpy(l->px, p, size); }
	uint32_t *o = rec_long(op, 13 + (has ? WORDS(size) : 0));
	o[2] = target; o[3] = level; o[4] = fmt; o[5] = x; o[6] = y; o[7] = z; o[8] = w; o[9] = h; o[10] = d; o[11] = size; o[12] = has;
	if (has) copy_in(o + 13, p, size);
}
API void glCompressedTexImage2D(GLenum t, GLint l, GLenum f, GLsizei w, GLsizei h, GLint b, GLsizei n, const void *p)
{
	(void)b; struct tex *x = tex_at(t);
	if (l == 0 && x) { x->w = w; x->h = h; x->d = 1; x->fmt = f; }
	compressed(OP_TEX_CIMAGE, t, l, f, 0, 0, 0, w, h, 1, n, p);
}
API void glCompressedTexImage3D(GLenum t, GLint l, GLenum f, GLsizei w, GLsizei h, GLsizei d, GLint b, GLsizei n, const void *p)
{
	(void)b; struct tex *x = tex_at(t);
	if (l == 0 && x) { x->w = w; x->h = h; x->d = d; x->fmt = f; }
	compressed(OP_TEX_CIMAGE, t, l, f, 0, 0, 0, w, h, d, n, p);
}
API void glCompressedTexSubImage2D(GLenum t, GLint l, GLint x, GLint y, GLsizei w, GLsizei h, GLenum f, GLsizei n, const void *p) { compressed(OP_TEX_CSUB, t, l, f, x, y, 0, w, h, 1, n, p); }
API void glCompressedTexSubImage3D(GLenum t, GLint l, GLint x, GLint y, GLint z, GLsizei w, GLsizei h, GLsizei d, GLenum f, GLsizei n, const void *p) { compressed(OP_TEX_CSUB, t, l, f, x, y, z, w, h, d, n, p); }
ALIAS(glCompressedTexImage2DARB, glCompressedTexImage2D) ALIAS(glCompressedTexSubImage2DARB, glCompressedTexSubImage2D) ALIAS(glCompressedTexImage3DARB, glCompressedTexImage3D)

static void tex_param_v(GLenum target, GLenum pname, const float *f)
{
	int n = pname == GL_TEXTURE_BORDER_COLOR || pname == GL_TEXTURE_SWIZZLE_RGBA ? 4 : 1;
	if (n == 1) { glTexParameterf(target, pname, f[0]); return; }
	uint32_t *w = rec(OP_TEX_PARAM_V, 7); w[1] = target; w[2] = pname; memcpy(w + 3, f, 16);
}
API void glTexParameterfv(GLenum t, GLenum p, const GLfloat *f) { tex_param_v(t, p, f); }
API void glTexParameteriv(GLenum t, GLenum p, const GLint *v)
{
	if (p != GL_TEXTURE_BORDER_COLOR && p != GL_TEXTURE_SWIZZLE_RGBA) { glTexParameteri(t, p, v[0]); return; }
	float f[4]; for (int i = 0; i < 4; i++) f[i] = p == GL_TEXTURE_SWIZZLE_RGBA ? (float)v[i] : (float)((v[i] + 0.5) / 2147483647.5);
	tex_param_v(t, p, f);
}
API void glTexEnvfv(GLenum t, GLenum p, const GLfloat *f)
{
	if (p != GL_TEXTURE_ENV_COLOR) { glTexEnvf(t, p, f[0]); return; }
	uint32_t *w = rec(OP_TEX_PARAM_V, 7); w[1] = t; w[2] = p; memcpy(w + 3, f, 16);
}
API void glTexEnviv(GLenum t, GLenum p, const GLint *v) { if (p != GL_TEXTURE_ENV_COLOR) glTexEnvi(t, p, v[0]); }

API void glGetTexLevelParameteriv(GLenum target, GLint level, GLenum pname, GLint *p)
{
	struct tex *t = item(&texs, S.tex[S.active][tindex(target)], 0);
	int w = t ? t->w >> level : 0, h = t ? t->h >> level : 0, d = t ? t->d >> level : 0;
	if (t && t->w && !w) w = 1;
	if (t && t->h && !h) h = 1;
	if (t && t->d && !d) d = 1;
	uint32_t f = t ? t->fmt : 0;
	int c = f >= 0x83F0 && f <= 0x83F3, s = f >= 0x8C4C && f <= 0x8C4F;
	switch (pname) {
	case GL_TEXTURE_WIDTH: *p = w; break; case GL_TEXTURE_HEIGHT: *p = h; break; case GL_TEXTURE_DEPTH: *p = d; break;
	case GL_TEXTURE_INTERNAL_FORMAT: *p = f ? f : 1; break;
	case GL_TEXTURE_COMPRESSED: *p = c || s; break;
	case GL_TEXTURE_COMPRESSED_IMAGE_SIZE: *p = ((w + 3) / 4) * ((h + 3) / 4) * (f == 0x83F0 || f == 0x83F1 || f == 0x8C4C || f == 0x8C4D ? 8 : 16); break;
	case GL_TEXTURE_RED_SIZE: case GL_TEXTURE_GREEN_SIZE: case GL_TEXTURE_BLUE_SIZE: case GL_TEXTURE_ALPHA_SIZE: *p = f ? 8 : 0; break;
	case GL_TEXTURE_DEPTH_SIZE: *p = f == GL_DEPTH24_STENCIL8 || (f >= GL_DEPTH_COMPONENT16 && f <= GL_DEPTH_COMPONENT32) ? 24 : 0; break;
	default: *p = 0;
	}
}
API void glGetTexLevelParameterfv(GLenum target, GLint level, GLenum pname, GLfloat *p) { GLint v = 0; glGetTexLevelParameteriv(target, level, pname, &v); *p = v; }

/* Where an answer goes: the program's memory or a buffer. */
static uint8_t *to_pack(void *data)
{
	if (!S.pack_buffer) return data;
	struct buf *b = item(&bufs, S.pack_buffer, 1); b->defined = 1; return shadow(S.pack_buffer, b, 0) + (uintptr_t)data;
}
/* Reading back: questions, one for each piece that fits into the answer area. The answer has the pixels as they were asked for, rows without gaps. */
static void read_back(uint32_t op, uint32_t a0, uint32_t a1, int x, int y, int w, int h, GLenum fmt, GLenum type, uint8_t *p, struct layout l)
{
	uint32_t row = w * l.bpp, most = R.dead ? (uint32_t)h : R.h[H_ANSWER_SIZE] / row, got;
	if (!most) return;
	for (int r = 0; r < h; ) {
		uint32_t n = (uint32_t)(h - r) > most ? most : (uint32_t)(h - r), *o = rec(op, 10);
		o[1] = ++R.question; o[2] = a0; o[3] = a1; o[4] = x; o[5] = y + r; o[6] = w; o[7] = n; o[8] = fmt; o[9] = type;
		const uint8_t *a = (const uint8_t *)ring_answer(&got);
		if (got >= n * row) for (uint32_t i = 0; i < n; i++) memcpy(p + (size_t)(r + i) * l.row, a + i * row, row);
		r += n;
	}
}
API void glReadPixels(GLint x, GLint y, GLsizei w, GLsizei h, GLenum f, GLenum t, void *p)
{
	uint32_t bpp = pixel_bytes(f, t); if (!bpp) { fail(GL_INVALID_ENUM); return; } if (w <= 0 || h <= 0) return;
	struct layout l = layout(S.pack, w, h, bpp); rec(OP_FLUSH, 1); read_back(OP_READ_PIXELS, 0, 0, x, y, w, h, f, t, to_pack(p) + l.skip, l);
}
API void glGetTexImage(GLenum target, GLint level, GLenum fmt, GLenum type, void *p)
{
	uint32_t bpp = pixel_bytes(fmt, type); if (!bpp) { fail(GL_INVALID_ENUM); return; }
	struct level *v = level_of(item(&texs, S.tex[S.active][tindex(target)], 0), target, level, 0);
	if (!v || !v->contents || !v->w || !v->h) return;            /* nothing was ever written there: nothing worth a question */
	struct layout l = layout(S.pack, v->w, v->h, bpp); uint8_t *q = to_pack(p);
	if (v->px && v->type && level_get(v, fmt, type, q, l)) return;
	wge_log("GetTexImage: format %#x type %#x of %#x asks the player", fmt, type, v->ifmt);
	rec(OP_FLUSH, 1); q += l.skip;
	for (int z = 0; z < v->d; z++, q += l.image) read_back(OP_TEX_GET, target, level, z, 0, v->w, v->h, fmt, type, q, l);
}
API void glGetCompressedTexImage(GLenum target, GLint level, void *p)
{
	struct level *v = level_of(item(&texs, S.tex[S.active][tindex(target)], 0), target, level, 0);
	if (v && v->px && !v->type) memcpy(to_pack(p), v->px, v->bytes); else wge_log("GetCompressedTexImage: these blocks are not here any more");
}

/* Render buffers, frame buffers, samplers: names only; what they are is the player's business. */
#define NAMES(What, table, kind) \
	API void glGen##What(GLsizei n, GLuint *ids) { gen(&table, n, ids); } \
	API void glDelete##What(GLsizei n, const GLuint *ids) { send_delete(kind, n, ids); for (int i = 0; i < n; i++) if (ids[i]) forget(&table, ids[i]); }
NAMES(Renderbuffers, rbs, K_RENDERBUFFER) NAMES(Framebuffers, fbs, K_FRAMEBUFFER) NAMES(Samplers, samplers, K_SAMPLER)
API GLboolean glIsRenderbuffer(GLuint id) { return id && item(&rbs, id, 0) != NULL; }
API GLboolean glIsFramebuffer(GLuint id) { return id && item(&fbs, id, 0) != NULL; }
API GLboolean glIsSampler(GLuint id) { return id && item(&samplers, id, 0) != NULL; }
API void glSamplerParameterfv(GLuint s, GLenum p, const GLfloat *v) { if (p != GL_TEXTURE_BORDER_COLOR) glSamplerParameterf(s, p, v[0]); }
API void glSamplerParameteriv(GLuint s, GLenum p, const GLint *v) { if (p != GL_TEXTURE_BORDER_COLOR) glSamplerParameteri(s, p, v[0]); }
API void glBindMultiTextureEXT(GLenum unit, GLenum target, GLuint id) { uint32_t was = S.active; glActiveTexture(unit); glBindTexture(target, id); glActiveTexture(GL_TEXTURE0 + was); }
ALIAS(glGenRenderbuffersEXT, glGenRenderbuffers) ALIAS(glDeleteRenderbuffersEXT, glDeleteRenderbuffers) ALIAS(glIsRenderbufferEXT, glIsRenderbuffer)
ALIAS(glGenFramebuffersEXT, glGenFramebuffers) ALIAS(glDeleteFramebuffersEXT, glDeleteFramebuffers) ALIAS(glIsFramebufferEXT, glIsFramebuffer)
API void glBindFramebuffer(GLenum target, GLuint id)
{
	if (target != GL_READ_FRAMEBUFFER) S.draw_fb = id;
	if (target != GL_DRAW_FRAMEBUFFER) S.read_fb = id;
	uint32_t *w = rec(OP_FB_BIND, 3); w[1] = target; w[2] = id;
}
ALIAS(glBindFramebufferEXT, glBindFramebuffer)
API GLenum glCheckFramebufferStatus(GLenum target)
{
	if (!(target == GL_READ_FRAMEBUFFER ? S.read_fb : S.draw_fb)) return GL_FRAMEBUFFER_COMPLETE;
	if (R.guess) return GL_FRAMEBUFFER_COMPLETE;
	uint32_t *w = rec(OP_FB_STATUS, 3); w[1] = ++R.question; w[2] = target;
	uint32_t n; const uint32_t *a = ring_answer(&n);
	return n ? a[0] : GL_FRAMEBUFFER_COMPLETE;
}
ALIAS(glCheckFramebufferStatusEXT, glCheckFramebufferStatus)
API void glDrawBuffers(GLsizei n, const GLenum *b)
{
	if (n < 0 || n > 8) { fail(GL_INVALID_VALUE); return; }
	uint32_t *w = rec(OP_DRAW_BUFFERS, 1 + n);
	for (int i = 0; i < 8; i++) S.draw_buffer[i] = i < n ? b[i] : GL_NONE;
	memcpy(w + 1, b, n * 4);
}
API void glDrawBuffer(GLenum b) { glDrawBuffers(1, &b); }
ALIAS(glDrawBuffersARB, glDrawBuffers)
static void clear_buffer(GLenum buffer, int i, uint32_t type, const void *v, int n)
{
	uint32_t *w = rec(OP_CLEAR_BUFFER, 8); w[1] = buffer; w[2] = i; w[3] = type; w[4] = w[5] = w[6] = w[7] = 0; memcpy(w + 4, v, n * 4);
}
API void glClearBufferfv(GLenum b, GLint i, const GLfloat *v) { clear_buffer(b, i, 0, v, b == GL_COLOR ? 4 : 1); }
API void glClearBufferiv(GLenum b, GLint i, const GLint *v) { clear_buffer(b, i, 1, v, b == GL_COLOR ? 4 : 1); }
API void glClearBufferuiv(GLenum b, GLint i, const GLuint *v) { clear_buffer(b, i, 2, v, 4); }
API void glClearBufferfi(GLenum b, GLint i, GLfloat d, GLint s) { uint32_t v[2]; memcpy(v, &d, 4); v[1] = s; clear_buffer(b, i, 3, v, 2); }
API void glGetRenderbufferParameteriv(GLenum t, GLenum p, GLint *v) { (void)t; (void)p; *v = 0; }
API void glGetFramebufferAttachmentParameteriv(GLenum t, GLenum a, GLenum p, GLint *v)
{
	(void)t; (void)a;
	*v = p == GL_FRAMEBUFFER_ATTACHMENT_COLOR_ENCODING ? GL_LINEAR : 0;
}
ALIAS(glGetRenderbufferParameterivEXT, glGetRenderbufferParameteriv) ALIAS(glGetFramebufferAttachmentParameterivEXT, glGetFramebufferAttachmentParameteriv)
