/* SDL2 video driver for the graphics device of a web page: one screen, one visible window, OpenGL through our libGL.so.1, input from the shared piece.
 * zlib licence, like SDL2 itself. */
#include "../../SDL_internal.h"

#ifdef SDL_VIDEO_DRIVER_WGE

#include "SDL_video.h"
#include "SDL_loadso.h"
#include "SDL_hints.h"
#include "../SDL_sysvideo.h"
#include "../SDL_pixels_c.h"
#include "../../events/SDL_events_c.h"
#include "../../events/SDL_mouse_c.h"
#include "../../events/SDL_keyboard_c.h"
#include "../../events/SDL_touch_c.h"
#include "../../events/SDL_windowevents_c.h"

/* Words of the head page (docs/protocol.md) */
enum { H_INPUT = 5, H_INPUT_N = 6, H_IN_HEAD = 48, H_IN_TAIL = 49, H_WIDTH = 80, H_HEIGHT, H_LOCK, H_POINTER };

static struct {
    void *lib;
    int (*CreateContext)(void);
    void (*DeleteContext)(int);
    int (*MakeCurrent)(int);
    void (*SetSize)(int, int);
    void (*SwapInterval)(int);
    void (*Swap)(void);
    Uint32 *(*Shared)(void);
    void *(*GetProc)(const char *);
    Uint32 *head;
    SDL_Window *window;          /* the one that is shown and gets the input */
    int interval;
    SDL_bool relative, chasing, grabbed;  /* chasing: the program hides the pointer and puts it back again and again */
    int x, y;
} wge;

static Uint32 word_get(int i) { return (Uint32)SDL_AtomicGet((SDL_atomic_t *)&wge.head[i]); }
static void word_set(int i, Uint32 v) { SDL_AtomicSet((SDL_atomic_t *)&wge.head[i], (int)v); }

static int load(void)
{
    const char *name = SDL_getenv("SDL_VIDEO_GL_DRIVER");
    if (wge.lib) return 0;
    wge.lib = SDL_LoadObject(name ? name : "libGL.so.1");
    if (!wge.lib) return -1;
#define FN(f) if (!(*(void **)&wge.f = SDL_LoadFunction(wge.lib, "wge" #f))) { SDL_UnloadObject(wge.lib); wge.lib = NULL; return SDL_SetError("libGL.so.1 is not the one of this device"); }
    FN(CreateContext) FN(DeleteContext) FN(MakeCurrent) FN(SetSize) FN(SwapInterval) FN(Swap) FN(Shared) FN(GetProc)
    wge.head = wge.Shared();
    return wge.head ? 0 : SDL_SetError("no graphics device");
}

/* ---------------------------------------------------------------- windows */
static int CreateSDLWindow(_THIS, SDL_Window *w)
{
    wge.window = w;
    w->flags |= SDL_WINDOW_OPENGL;
    if (w->flags & SDL_WINDOW_FULLSCREEN) { SDL_DisplayMode m; SDL_GetDesktopDisplayMode(0, &m); (void)m; }
    wge.SetSize(w->w, w->h);
    SDL_SetMouseFocus(w);
    SDL_SetKeyboardFocus(w);
    return 0;
}
static void SetWindowSize(_THIS, SDL_Window *w)
{
    if (w == wge.window) wge.SetSize(w->w, w->h);
    SDL_SendWindowEvent(w, SDL_WINDOWEVENT_RESIZED, w->w, w->h);
}
static void ShowWindow(_THIS, SDL_Window *w)
{
    wge.window = w;
    wge.SetSize(w->w, w->h);
    SDL_SetMouseFocus(w);
    SDL_SetKeyboardFocus(w);
}
static void HideWindow(_THIS, SDL_Window *w) {}
static void SetWindowFullscreen(_THIS, SDL_Window *w, SDL_VideoDisplay *d, SDL_bool on)
{
    /* The page's canvas is the whole screen: a full window has the size of the chosen mode. */
    int nw = on ? d->current_mode.w : w->windowed.w, nh = on ? d->current_mode.h : w->windowed.h;
    if (nw > 0 && nh > 0) { wge.SetSize(nw, nh); SDL_SendWindowEvent(w, SDL_WINDOWEVENT_RESIZED, nw, nh); }
}
static void DestroyWindow(_THIS, SDL_Window *w) { if (wge.window == w) wge.window = NULL; }
static int SetDisplayMode(_THIS, SDL_VideoDisplay *d, SDL_DisplayMode *m) { return 0; }

/* ---------------------------------------------------------------- OpenGL */
static int GL_Load(_THIS, const char *path)
{
    if (load() < 0) return -1;
    SDL_strlcpy(_this->gl_config.driver_path, path ? path : "libGL.so.1", sizeof(_this->gl_config.driver_path));
    return 0;
}
static void GL_Unload(_THIS) {}
static void *GL_Proc(_THIS, const char *name) { return wge.GetProc(name); }
static SDL_GLContext GL_Create(_THIS, SDL_Window *w)
{
    int id = wge.CreateContext();
    if (!id) { SDL_SetError("no more contexts"); return NULL; }
    wge.MakeCurrent(id);
    return (SDL_GLContext)(size_t)id;
}
static int GL_Make(_THIS, SDL_Window *w, SDL_GLContext c) { return wge.MakeCurrent((int)(size_t)c) ? 0 : SDL_SetError("no such context"); }
static int GL_SetInterval(_THIS, int n) { wge.interval = n; wge.SwapInterval(n < 0 ? 1 : n); return 0; }
static int GL_GetInterval(_THIS) { return wge.interval; }
static int GL_Swap(_THIS, SDL_Window *w) { wge.Swap(); return 0; }
static void GL_Delete(_THIS, SDL_GLContext c) { wge.DeleteContext((int)(size_t)c); }

/* ---------------------------------------------------------------- pointer */
static void update_pointer(void)
{
    const SDL_Mouse *m = SDL_GetMouse();
    word_set(H_POINTER, m->cursor_shown && !m->relative_mode);
    word_set(H_LOCK, wge.relative || wge.chasing || (wge.grabbed && !m->cursor_shown));
}
/* A program that keeps the pointer in its window and hides it wants the movement, too. */
static SDL_bool wants_movement(void) { return wge.relative || (wge.grabbed && !wge.chasing && !SDL_GetMouse()->cursor_shown); }
static void SetGrab(_THIS, SDL_Window *w, SDL_bool on) { wge.grabbed = on; update_pointer(); }
static SDL_Cursor *CreateCursor(SDL_Surface *s, int x, int y) { return (SDL_Cursor *)SDL_calloc(1, sizeof(SDL_Cursor)); }
static SDL_Cursor *CreateSystemCursor(SDL_SystemCursor id) { return (SDL_Cursor *)SDL_calloc(1, sizeof(SDL_Cursor)); }
static void FreeCursor(SDL_Cursor *c) { SDL_free(c); }
static int ShowCursor(SDL_Cursor *c)
{
    if (c && SDL_GetMouse()->cursor_shown) wge.chasing = SDL_FALSE;
    update_pointer();
    return 0;
}
static int SetRelative(SDL_bool on) { wge.relative = on; update_pointer(); return 0; }
/* A page cannot move the pointer. A program that hides it and puts it back to the middle after each step wants the movement:
 * from then on the page locks the mouse and the position is ours. */
static void WarpMouse(SDL_Window *w, int x, int y)
{
    if (!SDL_GetMouse()->cursor_shown && !wge.relative) { wge.chasing = SDL_TRUE; update_pointer(); }
    wge.x = x; wge.y = y;
    SDL_SendMouseMotion(w, 0, 0, x, y);
}

/* ---------------------------------------------------------------- input */
static void PumpEvents(_THIS)
{
    Uint32 head, tail, n;
    SDL_Window *w = wge.window;
    if (!wge.head) return;
    head = word_get(H_IN_HEAD); tail = wge.head[H_IN_TAIL]; n = wge.head[H_INPUT_N];
    if (head == tail) return;
    for (; tail != head; tail++) {
        const int *e = (const int *)((const Uint8 *)wge.head + wge.head[H_INPUT]) + (tail & (n - 1)) * 8;
        const int a = e[2], b = e[3], c = e[4], d = e[5];
        switch (e[0]) {
        case 1:
            if (a > 0 && a < SDL_NUM_SCANCODES) SDL_SendKeyboardKey(b ? SDL_PRESSED : SDL_RELEASED, (SDL_Scancode)a);
            break;
        case 2:
            if (wants_movement()) SDL_SendMouseMotion(w, 0, 1, c, d);
            else if (wge.chasing) { wge.x += c; wge.y += d; SDL_SendMouseMotion(w, 0, 0, wge.x, wge.y); }
            else SDL_SendMouseMotion(w, 0, 0, a, b);
            break;
        case 3:
            if (a >= 1 && a <= 5) SDL_SendMouseButton(w, 0, b ? SDL_PRESSED : SDL_RELEASED, (Uint8)a);
            break;
        case 4:
            SDL_SendMouseWheel(w, 0, a / 120.0f, b / 120.0f, SDL_MOUSEWHEEL_NORMAL);
            break;
        case 5:
            if (w && (w->flags & SDL_WINDOW_RESIZABLE) && a > 0 && b > 0) { wge.SetSize(a, b); SDL_SendWindowEvent(w, SDL_WINDOWEVENT_RESIZED, a, b); }
            break;
        case 6:
            if (w) SDL_SetKeyboardFocus(a ? w : NULL);
            break;
        case 7:
            if (w) SDL_SendWindowEvent(w, SDL_WINDOWEVENT_CLOSE, 0, 0); else SDL_SendQuit();
            break;
        case 8: {
            char t[5];
            if (a < 32 || a == 127) break;
            *SDL_UCS4ToUTF8((Uint32)a, t) = 0;
            SDL_SendKeyboardText(t);
            break;
        }
        case 9: {
            const float x = c / 65536.0f, y = d / 65536.0f;
            SDL_AddTouch(1, SDL_TOUCH_DEVICE_DIRECT, "page");
            if (b == 2) SDL_SendTouchMotion(1, a, w, x, y, 1.0f); else SDL_SendTouch(1, a, w, b ? SDL_TRUE : SDL_FALSE, x, y, 1.0f);
            break;
        }
        }
    }
    word_set(H_IN_TAIL, head);
}

/* ---------------------------------------------------------------- start */
static int VideoInit(_THIS)
{
    static const int sizes[][2] = { { 1920, 1080 }, { 1600, 900 }, { 1366, 768 }, { 1280, 800 }, { 1280, 720 }, { 1024, 768 }, { 960, 540 }, { 800, 600 }, { 640, 480 }, { 640, 360 } };
    const char *want = SDL_getenv("WGE_SIZE");
    SDL_DisplayMode m;
    SDL_Mouse *mouse = SDL_GetMouse();
    int i;
    if (load() < 0) return -1;
    SDL_zero(m);
    m.format = SDL_PIXELFORMAT_RGB888; m.refresh_rate = 60; m.w = 1280; m.h = 720;
    if (want) SDL_sscanf(want, "%dx%d", &m.w, &m.h);
    if (SDL_AddBasicVideoDisplay(&m) < 0) return -1;
    SDL_AddDisplayMode(&_this->displays[0], &m);
    for (i = 0; i < (int)SDL_arraysize(sizes); i++) {
        m.w = sizes[i][0]; m.h = sizes[i][1];
        SDL_AddDisplayMode(&_this->displays[0], &m);
    }
    wge.interval = 1;
    mouse->CreateCursor = CreateCursor; mouse->CreateSystemCursor = CreateSystemCursor; mouse->ShowCursor = ShowCursor; mouse->FreeCursor = FreeCursor;
    mouse->SetRelativeMouseMode = SetRelative; mouse->WarpMouse = WarpMouse;
    SDL_SetDefaultCursor(CreateSystemCursor(SDL_SYSTEM_CURSOR_ARROW));
    /* What the page has collected before we listened is old. */
    word_set(H_IN_TAIL, word_get(H_IN_HEAD));
    return 0;
}
static void VideoQuit(_THIS) { if (wge.head) { word_set(H_LOCK, 0); word_set(H_POINTER, 1); } }
static void DeleteDevice(SDL_VideoDevice *d) { SDL_free(d); }

static SDL_VideoDevice *CreateDevice(void)
{
    SDL_VideoDevice *d;
    const char *driver = SDL_GetHint(SDL_HINT_VIDEODRIVER);
    /* Without being asked for, only where the device is there. */
    if (!driver && !SDL_getenv("WGE_RING") && !SDL_getenv("WGE_RECORD")) {
        SDL_RWops *f = SDL_RWFromFile("/dev/wge", "r+b");
        if (!f) return NULL;
        SDL_RWclose(f);
    }
    d = (SDL_VideoDevice *)SDL_calloc(1, sizeof(*d));
    if (!d) { SDL_OutOfMemory(); return NULL; }
    d->VideoInit = VideoInit; d->VideoQuit = VideoQuit; d->SetDisplayMode = SetDisplayMode; d->PumpEvents = PumpEvents; d->free = DeleteDevice;
    d->CreateSDLWindow = CreateSDLWindow; d->SetWindowSize = SetWindowSize; d->ShowWindow = ShowWindow; d->HideWindow = HideWindow; d->SetWindowFullscreen = SetWindowFullscreen; d->SetWindowMouseGrab = SetGrab; d->DestroyWindow = DestroyWindow;
    d->GL_LoadLibrary = GL_Load; d->GL_UnloadLibrary = GL_Unload; d->GL_GetProcAddress = GL_Proc; d->GL_CreateContext = GL_Create; d->GL_MakeCurrent = GL_Make;
    d->GL_SetSwapInterval = GL_SetInterval; d->GL_GetSwapInterval = GL_GetInterval; d->GL_SwapWindow = GL_Swap; d->GL_DeleteContext = GL_Delete;
    return d;
}
VideoBootStrap WGE_bootstrap = { "wge", "SDL web page graphics device", CreateDevice, NULL };

#endif /* SDL_VIDEO_DRIVER_WGE */
