/* A small playable program for SDL2 and OpenGL 2.1: walk with W A S D and the mouse through a hall with two linked doorways;
 * one looks and walks through them into the other place (a view inside of a view, made with the stencil buffer).
 * Space jumps, the left button throws a ball, F1 prints pictures a second, Escape ends. ROOM_SCRIPT=1 walks by itself (for tests). */
#include <SDL.h>
#define GL_GLEXT_PROTOTYPES
#include <SDL_opengl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct { float x, y, z; } v3;
typedef struct { float m[16]; } mat;
static v3 V(float x, float y, float z) { v3 r = { x, y, z }; return r; }
static v3 add(v3 a, v3 b) { return V(a.x + b.x, a.y + b.y, a.z + b.z); }
static v3 mulf(v3 a, float f) { return V(a.x * f, a.y * f, a.z * f); }
static mat mul(mat a, mat b) { mat r; int c, l, k; for (c = 0; c < 4; c++) for (l = 0; l < 4; l++) { float s = 0; for (k = 0; k < 4; k++) s += a.m[k * 4 + l] * b.m[c * 4 + k]; r.m[c * 4 + l] = s; } return r; }
static mat ident(void) { mat r = { { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 } }; return r; }
static mat move(v3 p) { mat r = ident(); r.m[12] = p.x; r.m[13] = p.y; r.m[14] = p.z; return r; }
static mat rotx(float a) { mat r = ident(); r.m[5] = r.m[10] = cosf(a); r.m[6] = sinf(a); r.m[9] = -r.m[6]; return r; }
static mat roty(float a) { mat r = ident(); r.m[0] = r.m[10] = cosf(a); r.m[8] = sinf(a); r.m[2] = -r.m[8]; return r; }
static mat persp(float fy, float as) { const float n = .05f, f = 200, t = 1 / tanf(fy / 2); mat r = { { t / as, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0 } }; return r; }
static v3 apply(mat m, v3 p, float w) { return V(m.m[0] * p.x + m.m[4] * p.y + m.m[8] * p.z + m.m[12] * w, m.m[1] * p.x + m.m[5] * p.y + m.m[9] * p.z + m.m[13] * w, m.m[2] * p.x + m.m[6] * p.y + m.m[10] * p.z + m.m[14] * w); }

typedef struct { float p[3], n[3], t[2]; unsigned char c[4]; } vert;
static vert vb[20000]; static int nv;
static GLuint prog, flat, buf, tex, balls; static GLint u_mvp, u_eye, u_clip, u_model, f_mvp, f_col;
static void quad(v3 a, v3 b, v3 c, v3 d, v3 n, float tu, float tv, unsigned col)
{
	const v3 p[6] = { a, b, c, a, c, d }; const float t[6][2] = { { 0, 0 }, { tu, 0 }, { tu, tv }, { 0, 0 }, { tu, tv }, { 0, tv } }; int i;
	for (i = 0; i < 6; i++) { vert *q = &vb[nv++]; q->p[0] = p[i].x; q->p[1] = p[i].y; q->p[2] = p[i].z; q->n[0] = n.x; q->n[1] = n.y; q->n[2] = n.z; q->t[0] = t[i][0]; q->t[1] = t[i][1]; memcpy(q->c, &col, 4); }
}
static void box(v3 a, v3 b, unsigned col)
{
	const float X = b.x - a.x, Y = b.y - a.y, Z = b.z - a.z;
	quad(V(a.x, a.y, b.z), V(b.x, a.y, b.z), V(b.x, b.y, b.z), V(a.x, b.y, b.z), V(0, 0, 1), X, Y, col); quad(V(b.x, a.y, a.z), V(a.x, a.y, a.z), V(a.x, b.y, a.z), V(b.x, b.y, a.z), V(0, 0, -1), X, Y, col);
	quad(V(b.x, a.y, b.z), V(b.x, a.y, a.z), V(b.x, b.y, a.z), V(b.x, b.y, b.z), V(1, 0, 0), Z, Y, col); quad(V(a.x, a.y, a.z), V(a.x, a.y, b.z), V(a.x, b.y, b.z), V(a.x, b.y, a.z), V(-1, 0, 0), Z, Y, col);
	quad(V(a.x, b.y, b.z), V(b.x, b.y, b.z), V(b.x, b.y, a.z), V(a.x, b.y, a.z), V(0, 1, 0), X, Z, col); quad(V(a.x, a.y, a.z), V(b.x, a.y, a.z), V(b.x, a.y, b.z), V(a.x, a.y, b.z), V(0, -1, 0), X, Z, col);
}
static GLuint shader(GLenum t, const char *s) { GLuint x = glCreateShader(t); GLint ok; glShaderSource(x, 1, &s, NULL); glCompileShader(x); glGetShaderiv(x, GL_COMPILE_STATUS, &ok); if (!ok) { char l[2000]; glGetShaderInfoLog(x, sizeof l, NULL, l); fprintf(stderr, "%s\n", l); exit(1); } return x; }
static GLuint link2(const char *v, const char *f) { GLuint p = glCreateProgram(); glAttachShader(p, shader(GL_VERTEX_SHADER, v)); glAttachShader(p, shader(GL_FRAGMENT_SHADER, f)); glBindAttribLocation(p, 0, "pos"); glBindAttribLocation(p, 1, "nrm"); glBindAttribLocation(p, 2, "uv"); glBindAttribLocation(p, 3, "col"); glLinkProgram(p); return p; }
/* Two doorways in the plane z = const, 1.6 wide and 2.6 high. Through door 0 one comes out of door 1 and the other way round. */
static const struct { v3 p; float yaw; } door[2] = { { { -6, 0, -9.98f }, 0 }, { { 9.98f, 0, 4 }, -(float)M_PI / 2 } };
static mat door_to(int i) { return mul(move(door[i].p), roty(door[i].yaw)); }
static mat door_from(int i) { return mul(roty(-door[i].yaw), move(mulf(door[i].p, -1))); }
static mat through(int i) { return mul(door_to(1 - i), mul(roty((float)M_PI), door_from(i))); }
#define NB 24
static struct { v3 p, v; } ball[NB]; static int nball;
static int level, balls_at, door_at;

static void scene(mat vp, v3 eye, const float *clip)
{
	int i; const mat id = ident();
	glUseProgram(prog); glUniform4fv(u_clip, 1, clip); glUniform3f(u_eye, eye.x, eye.y, eye.z);
	glUniformMatrix4fv(u_model, 1, GL_FALSE, id.m); glUniformMatrix4fv(u_mvp, 1, GL_FALSE, vp.m); glDrawArrays(GL_TRIANGLES, 0, level);
	for (i = 0; i < NB && i < nball; i++) { mat m = move(ball[i].p), k = mul(vp, m); glUniformMatrix4fv(u_model, 1, GL_FALSE, m.m); glUniformMatrix4fv(u_mvp, 1, GL_FALSE, k.m); glDrawArrays(GL_TRIANGLES, balls_at, door_at - balls_at); }
}
static void view(mat proj, mat cam, v3 eye, int depth, int from, const float *clip)
{
	int i;
	mat vp = mul(proj, cam);
	glStencilFunc(GL_EQUAL, depth, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP);
	scene(vp, eye, clip);
	for (i = 0; i < 2; i++) {
		mat d = mul(vp, door_to(i)), t; v3 e2, n; float pl[4]; const float rim[2][4] = { { 1, .5f, 0, 1 }, { .1f, .5f, 1, 1 } };
		if (i == from) continue;
		glUseProgram(flat); glUniformMatrix4fv(f_mvp, 1, GL_FALSE, d.m); glUniform4fv(f_col, 1, rim[i]);
		if (depth == 3) { glDrawArrays(GL_TRIANGLES, door_at, 6); continue; }
		/* Mark the doorway, empty the depth inside, draw the other side, close it again with its own depth. */
		glColorMask(0, 0, 0, 0); glStencilOp(GL_KEEP, GL_KEEP, GL_INCR); glDrawArrays(GL_TRIANGLES, door_at, 6);
		glStencilFunc(GL_EQUAL, depth + 1, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP); glDepthRange(1, 1); glDepthFunc(GL_ALWAYS); glDrawArrays(GL_TRIANGLES, door_at, 6);
		glDepthRange(0, 1); glDepthFunc(GL_LEQUAL); glColorMask(1, 1, 1, 1);
		t = through(1 - i); e2 = apply(through(i), eye, 1); n = apply(door_to(1 - i), V(0, 0, 1), 0); pl[0] = n.x; pl[1] = n.y; pl[2] = n.z; pl[3] = -(n.x * door[1 - i].p.x + n.y * door[1 - i].p.y + n.z * door[1 - i].p.z) + .01f;
		view(proj, mul(cam, t), e2, depth + 1, 1 - i, pl);
		glUseProgram(flat); glUniformMatrix4fv(f_mvp, 1, GL_FALSE, d.m); glUniform4fv(f_col, 1, rim[i]);
		glStencilFunc(GL_LEQUAL, depth + 1, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_REPLACE); glColorMask(0, 0, 0, 0); glDepthFunc(GL_ALWAYS); glStencilFunc(GL_LEQUAL, depth, 255);
		glStencilFunc(GL_EQUAL, depth + 1, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_DECR); glDrawArrays(GL_TRIANGLES, door_at, 6);
		glDepthFunc(GL_LEQUAL); glColorMask(1, 1, 1, 1); glStencilFunc(GL_EQUAL, depth, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP);
		/* A thin frame around it */
		glDrawArrays(GL_TRIANGLES, door_at + 6, 24);
	}
}
/* Sound: each bounce of a ball is a short knock; ROOM_TONE plays a plain tone instead, to listen for gaps. */
static SDL_AudioSpec heard; static float knock[8]; static int knocks; static double phase, tick[8]; static int tone;
static void play(void *x, Uint8 *out, int n)
{
	(void)x; Sint16 *o = (Sint16 *)out;
	for (int i = 0; i < n / 4; i++) {
		float v = 0; if (tone) { v = .5f * (float)sin(phase); phase += 2 * M_PI * 440 / heard.freq; if (phase > 2 * M_PI) phase -= 2 * M_PI; }
		else for (int k = 0; k < 8; k++) if (knock[k] > .002f) { v += knock[k] * (float)sin(tick[k]); tick[k] += 2 * M_PI * (180 + 40 * k) / heard.freq; knock[k] *= 1 - 24.f / heard.freq; }
		v = v > 1 ? 1 : v < -1 ? -1 : v; o[i * 2] = o[i * 2 + 1] = (Sint16)(v * 32000);
	}
}
static void bounce(float v) { if (v > .5f) { int k = knocks++ & 7; tick[k] = 0; knock[k] = v > 8 ? .4f : v / 20; } }
int main(int argc, char **argv)
{
	static const char *vs = "#version 120\nattribute vec3 pos, nrm; attribute vec2 uv; attribute vec4 col; uniform mat4 mvp, model; uniform vec4 clip; varying vec3 w, n; varying vec2 t; varying vec4 c; varying float k;\n"
		"void main() { w = (model * vec4(pos, 1)).xyz; n = nrm; t = uv; c = col; k = dot(vec4(w, 1), clip); gl_Position = mvp * vec4(pos, 1); }";
	static const char *fs = "#version 120\nuniform sampler2D s; uniform vec3 eye; varying vec3 w, n; varying vec2 t; varying vec4 c; varying float k;\n"
		"void main() { if (k < 0) discard; vec3 l = vec3(0, 6.5, 0) - w; float d = max(dot(normalize(l), n), 0) * 40 / (12 + dot(l, l)); vec3 h = normalize(normalize(l) + normalize(eye - w)); gl_FragColor = vec4(texture2D(s, t).rgb * c.rgb * (0.25 + d) + pow(max(dot(h, n), 0), 40) * 0.3, 1); }";
	int W = 1280, H = 720, run = 1, i, k, x, y, script = getenv("ROOM_SCRIPT") != NULL, tell = getenv("ROOM_TELL") != NULL, frames = getenv("ROOM_FRAMES") ? atoi(getenv("ROOM_FRAMES")) : 0, shown = 0, total = 0;
	SDL_Window *win; Uint32 last, second; v3 pos = { 0, 0, 5 }; float yaw = 0, pitch = 0, vy = 0; static unsigned px[128 * 128];
	(void)argc; (void)argv;
	if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_TIMER) < 0) { fprintf(stderr, "SDL: %s\n", SDL_GetError()); return 1; }
	SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 24); SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 8); SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);
	win = SDL_CreateWindow("room", 0, 0, W, H, SDL_WINDOW_OPENGL); if (!win || !SDL_GL_CreateContext(win)) { fprintf(stderr, "SDL: %s\n", SDL_GetError()); return 1; }
	printf("driver %s, %s, %s\n", SDL_GetCurrentVideoDriver(), glGetString(GL_RENDERER), glGetString(GL_VERSION)); fflush(stdout);
	tone = getenv("ROOM_TONE") != NULL;
	if (SDL_InitSubSystem(SDL_INIT_AUDIO) == 0) { SDL_AudioSpec w = { .freq = 44100, .format = AUDIO_S16SYS, .channels = 2, .samples = 1024, .callback = play }; if (SDL_OpenAudio(&w, &heard) == 0) { printf("sound: %s, %d a second\n", SDL_GetCurrentAudioDriver(), heard.freq); fflush(stdout); SDL_PauseAudio(0); } }
	SDL_GL_SetSwapInterval(getenv("ROOM_FREE") ? 0 : 1);
	prog = link2(vs, fs); flat = link2("attribute vec3 pos; uniform mat4 mvp; void main() { gl_Position = mvp * vec4(pos, 1); }", "uniform vec4 c; void main() { gl_FragColor = c; }");
	u_mvp = glGetUniformLocation(prog, "mvp"); u_model = glGetUniformLocation(prog, "model"); u_clip = glGetUniformLocation(prog, "clip"); u_eye = glGetUniformLocation(prog, "eye"); f_mvp = glGetUniformLocation(flat, "mvp"); f_col = glGetUniformLocation(flat, "c");
	/* The hall, turned inside out: walls look inwards */
	quad(V(-10, 0, 10), V(10, 0, 10), V(10, 0, -10), V(-10, 0, -10), V(0, 1, 0), 10, 10, 0xffb0c0d0); quad(V(-10, 7, -10), V(10, 7, -10), V(10, 7, 10), V(-10, 7, 10), V(0, -1, 0), 10, 10, 0xff808080);
	quad(V(-10, 0, -10), V(10, 0, -10), V(10, 7, -10), V(-10, 7, -10), V(0, 0, 1), 10, 4, 0xff7090ff); quad(V(10, 0, 10), V(-10, 0, 10), V(-10, 7, 10), V(10, 7, 10), V(0, 0, -1), 10, 4, 0xff70ff90);
	quad(V(-10, 0, 10), V(-10, 0, -10), V(-10, 7, -10), V(-10, 7, 10), V(1, 0, 0), 10, 4, 0xffff9070); quad(V(10, 0, -10), V(10, 0, 10), V(10, 7, 10), V(10, 7, -10), V(-1, 0, 0), 10, 4, 0xff70ffff);
	for (i = 0; i < 9; i++) { float a = i * .7f, r = 3 + i * .55f; box(V(sinf(a) * r - .4f, 0, cosf(a) * r - .4f), V(sinf(a) * r + .4f, .5f + i * .25f, cosf(a) * r + .4f), 0xff000000u | (unsigned)(60 + i * 20) << 16 | (unsigned)(220 - i * 15) << 8 | (unsigned)(90 + i * 40) % 256); }
	level = balls_at = nv;
	for (i = 0; i < 8; i++) for (k = 0; k < 12; k++) { const float r = .25f; v3 q[4]; int j; for (j = 0; j < 4; j++) { float a = (i + (j == 1 || j == 2)) * (float)M_PI / 8, b = (k + (j >= 2)) * (float)M_PI / 6; q[j] = V(sinf(a) * sinf(b) * r, -cosf(a) * r, sinf(a) * cosf(b) * r); } x = nv; quad(q[0], q[3], q[2], q[1], V(0, 0, 0), .2f, .2f, 0xff40a0ff); for (; x < nv; x++) for (j = 0; j < 3; j++) vb[x].n[j] = vb[x].p[j] / r; }
	door_at = nv;
	quad(V(-.8f, 0, 0), V(.8f, 0, 0), V(.8f, 2.6f, 0), V(-.8f, 2.6f, 0), V(0, 0, 1), 1, 1, ~0u);
	quad(V(-.9f, 0, .01f), V(-.8f, 0, .01f), V(-.8f, 2.7f, .01f), V(-.9f, 2.7f, .01f), V(0, 0, 1), 1, 1, ~0u); quad(V(.8f, 0, .01f), V(.9f, 0, .01f), V(.9f, 2.7f, .01f), V(.8f, 2.7f, .01f), V(0, 0, 1), 1, 1, ~0u);
	quad(V(-.9f, 2.6f, .01f), V(.9f, 2.6f, .01f), V(.9f, 2.7f, .01f), V(-.9f, 2.7f, .01f), V(0, 0, 1), 1, 1, ~0u); quad(V(-.9f, -.05f, .01f), V(.9f, -.05f, .01f), V(.9f, 0, .01f), V(-.9f, 0, .01f), V(0, 0, 1), 1, 1, ~0u);
	(void)balls;
	glGenBuffers(1, &buf); glBindBuffer(GL_ARRAY_BUFFER, buf); glBufferData(GL_ARRAY_BUFFER, nv * sizeof *vb, vb, GL_STATIC_DRAW);
	for (y = 0; y < 128; y++) for (x = 0; x < 128; x++) { int g = 150 + ((x * 7 + y * 13) % 23) + (x % 64 < 2 || y % 64 < 2 ? -80 : 0) + (((x / 64) ^ (y / 64)) & 1 ? 40 : 0); px[y * 128 + x] = 0xff000000u | g << 16 | g << 8 | g; }
	glGenTextures(1, &tex); glBindTexture(GL_TEXTURE_2D, tex); glTexParameteri(GL_TEXTURE_2D, GL_GENERATE_MIPMAP, GL_TRUE); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 128, 128, 0, GL_BGRA, GL_UNSIGNED_BYTE, px); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR);
	for (i = 0; i < 4; i++) glEnableVertexAttribArray(i);
	glVertexAttribPointer(0, 3, GL_FLOAT, 0, sizeof(vert), (void *)0); glVertexAttribPointer(1, 3, GL_FLOAT, 0, sizeof(vert), (void *)12); glVertexAttribPointer(2, 2, GL_FLOAT, 0, sizeof(vert), (void *)24); glVertexAttribPointer(3, 4, GL_UNSIGNED_BYTE, 1, sizeof(vert), (void *)32);
	glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LEQUAL); glEnable(GL_STENCIL_TEST); glEnable(GL_CULL_FACE);
	if (!script) SDL_SetRelativeMouseMode(SDL_TRUE);
	last = second = SDL_GetTicks();
	while (run) {
		SDL_Event e; Uint32 now = SDL_GetTicks(); float dt = script ? 1 / 60.f : SDL_min(now - last, 50u) / 1000.f; const Uint8 *key; v3 dir = { 0, 0, 0 }, next, eye; mat cam; static const float none[4] = { 0, 0, 0, 1 }; last = now;
		while (SDL_PollEvent(&e)) switch (e.type) {
			case SDL_QUIT: run = 0; break;
			case SDL_MOUSEMOTION: yaw -= e.motion.xrel * .003f; pitch -= e.motion.yrel * .003f; if (pitch > 1.5f) pitch = 1.5f; if (pitch < -1.5f) pitch = -1.5f; break;
			case SDL_MOUSEBUTTONDOWN: { v3 f = apply(mul(roty(yaw), rotx(pitch)), V(0, 0, -1), 0); i = nball++ % NB; ball[i].p = add(pos, add(V(0, 1.5f, 0), f)); ball[i].v = mulf(f, 9); printf("ball %d\n", nball); fflush(stdout); break; }
			case SDL_KEYDOWN: if (e.key.repeat) break; if (e.key.keysym.scancode == SDL_SCANCODE_ESCAPE) run = 0; if (e.key.keysym.scancode == SDL_SCANCODE_SPACE && pos.y <= 0) vy = 4.5f; break;
		}
		key = SDL_GetKeyboardState(NULL);
		if (key[SDL_SCANCODE_W] || script) dir.z -= 1; if (key[SDL_SCANCODE_S]) dir.z += 1; if (key[SDL_SCANCODE_A]) dir.x -= 1; if (key[SDL_SCANCODE_D]) dir.x += 1;
		if (script) { yaw = total * .01f; if (total % 40 == 0) { v3 f = apply(roty(yaw), V(0, 0, -1), 0); i = nball++ % NB; ball[i].p = add(pos, V(0, 1.5f, 0)); ball[i].v = mulf(f, 6); } }
		dir = apply(roty(yaw), dir, 0); next = add(pos, mulf(dir, 4 * dt)); vy -= 12 * dt; next.y += vy * dt; if (next.y < 0) { next.y = 0; vy = 0; }
		for (i = 0; i < 2; i++) { v3 a = apply(door_from(i), pos, 1), b = apply(door_from(i), next, 1); if (a.z > 0 && b.z <= .02f && fabsf(b.x) < .8f) { mat t = through(i); next = add(apply(t, next, 1), mulf(apply(door_to(1 - i), V(0, 0, 1), 0), .05f)); yaw += door[1 - i].yaw - door[i].yaw + (float)M_PI; printf("through door %d\n", i); fflush(stdout); break; } }
		if (i == 2) { if (next.x > 9.6f && !(fabsf(next.z - 4) < .8f)) next.x = 9.6f; if (next.x < -9.6f) next.x = -9.6f; if (next.z > 9.6f) next.z = 9.6f; if (next.z < -9.6f && !(fabsf(next.x + 6) < .8f)) next.z = -9.6f; }
		pos = next;
		if (tell && total % 15 == 0) { printf("at %.2f %.2f %.2f look %.3f %.3f\n", pos.x, pos.y, pos.z, yaw, pitch); fflush(stdout); }
		for (i = 0; i < NB && i < nball; i++) { v3 *p = &ball[i].p, *v = &ball[i].v; v->y -= 9 * dt; *p = add(*p, mulf(*v, dt)); if (p->y < .25f) { p->y = .25f; bounce(-v->y); v->y *= -.7f; } if (fabsf(p->x) > 9.7f) { p->x = p->x > 0 ? 9.7f : -9.7f; v->x *= -.8f; } if (fabsf(p->z) > 9.7f) { p->z = p->z > 0 ? 9.7f : -9.7f; v->z *= -.8f; } }
		eye = add(pos, V(0, 1.6f, 0)); cam = mul(rotx(-pitch), mul(roty(-yaw), move(mulf(eye, -1))));
		glViewport(0, 0, W, H); glClearColor(0, 0, 0, 1); glStencilMask(255); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT);
		view(persp(1.2f, (float)W / H), cam, eye, 0, -1, none);
		total++; shown++;
		if (frames && total == frames && getenv("ROOM_OUT")) { unsigned char *p = malloc(W * H * 4); FILE *o = fopen(getenv("ROOM_OUT"), "wb"); glReadPixels(0, 0, W, H, GL_RGBA, GL_UNSIGNED_BYTE, p); fprintf(o, "P7\nWIDTH %d\nHEIGHT %d\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n", W, H); for (y = H - 1; y >= 0; y--) fwrite(p + y * W * 4, 4, W, o); fclose(o); }
		SDL_GL_SwapWindow(win);
		if (now - second >= 1000) { printf("%d pictures a second, at %.2f %.2f %.2f, yaw %.2f\n", shown, pos.x, pos.y, pos.z, yaw); fflush(stdout); shown = 0; second = now; }
		if (frames && total >= frames) run = 0;
	}
	SDL_Quit(); return 0;
}
