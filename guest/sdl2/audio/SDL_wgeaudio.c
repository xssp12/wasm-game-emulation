/* SDL2 sound driver: writes 16-bit samples into the shared piece, from where the page plays them. If nobody plays them, they are thrown away in time.
 * zlib licence, like SDL2 itself. */
#include "../../SDL_internal.h"

#ifdef SDL_AUDIO_DRIVER_WGE

#include "SDL_audio.h"
#include "SDL_loadso.h"
#include "SDL_timer.h"
#include "../SDL_sysaudio.h"
#include "../SDL_audio_c.h"

enum { H_SOUND = 7, H_SOUND_SIZE, H_SND_HEAD = 64, H_SND_TAIL, H_SND_RATE, H_SND_CH };
struct SDL_PrivateAudioData { Uint8 *mix; Uint32 seen, since, next; SDL_bool silent; };
static Uint32 *head;

static Uint32 word_get(int i) { return (Uint32)SDL_AtomicGet((SDL_atomic_t *)&head[i]); }
static void word_set(int i, Uint32 v) { SDL_AtomicSet((SDL_atomic_t *)&head[i], (int)v); }

static int OpenDevice(SDL_AudioDevice *_this, const char *name)
{
    struct SDL_PrivateAudioData *h = (struct SDL_PrivateAudioData *)SDL_calloc(1, sizeof(*h));
    if (!h) return SDL_OutOfMemory();
    _this->hidden = h;
    _this->spec.format = AUDIO_S16LSB;
    if (_this->spec.channels > 2) _this->spec.channels = 2;
    SDL_CalculateAudioSpec(&_this->spec);
    /* Two blocks have to fit into the ring. */
    while (_this->spec.size * 3 > head[H_SOUND_SIZE] && _this->spec.samples > 256) { _this->spec.samples /= 2; SDL_CalculateAudioSpec(&_this->spec); }
    h->mix = (Uint8 *)SDL_malloc(_this->spec.size);
    if (!h->mix) return SDL_OutOfMemory();
    SDL_memset(h->mix, _this->spec.silence, _this->spec.size);
    word_set(H_SND_CH, _this->spec.channels);
    word_set(H_SND_RATE, _this->spec.freq);
    h->seen = word_get(H_SND_TAIL); h->since = h->next = SDL_GetTicks();
    return 0;
}
static Uint32 block_ms(SDL_AudioDevice *_this) { return _this->spec.samples * 1000 / _this->spec.freq; }

static void WaitDevice(SDL_AudioDevice *_this)
{
    struct SDL_PrivateAudioData *h = _this->hidden;
    /* At least 50 ms ahead: the page plays without us, and a program may be late for once. */
    const Uint32 stock = SDL_min(SDL_max(_this->spec.size, (Uint32)_this->spec.freq * _this->spec.channels * 2 / 20), head[H_SOUND_SIZE] - _this->spec.size);
    for (;;) {
        const Uint32 tail = word_get(H_SND_TAIL), now = SDL_GetTicks();
        if (tail != h->seen) { h->seen = tail; h->since = now; h->silent = SDL_FALSE; }
        if (!h->silent && head[H_SND_HEAD] - tail <= stock) { h->next = now; return; }
        if (now - h->since > 250) h->silent = SDL_TRUE;
        if (h->silent) {        /* nobody listens: keep the pace of a real device */
            h->next += block_ms(_this);
            if ((Sint32)(h->next - now) > 0) SDL_Delay(h->next - now); else h->next = now;
            return;
        }
        SDL_Delay(2);
    }
}
static void PlayDevice(SDL_AudioDevice *_this)
{
    struct SDL_PrivateAudioData *h = _this->hidden;
    const Uint32 size = head[H_SOUND_SIZE], at = head[H_SND_HEAD], o = at & (size - 1), n = _this->spec.size, first = SDL_min(n, size - o);
    Uint8 *ring = (Uint8 *)head + head[H_SOUND];
    if (size - (at - word_get(H_SND_TAIL)) < n) return;
    SDL_memcpy(ring + o, h->mix, first);
    SDL_memcpy(ring, h->mix + first, n - first);
    word_set(H_SND_HEAD, at + n);
}
static Uint8 *GetDeviceBuf(SDL_AudioDevice *_this) { return _this->hidden->mix; }
static void CloseDevice(SDL_AudioDevice *_this) { word_set(H_SND_RATE, 0); SDL_free(_this->hidden->mix); SDL_free(_this->hidden); }

static SDL_bool Init(SDL_AudioDriverImpl *impl)
{
    void *lib = SDL_LoadObject("libGL.so.1");
    Uint32 *(*shared)(void) = lib ? (Uint32 *(*)(void))SDL_LoadFunction(lib, "wgeShared") : NULL;
    /* A record has no sound ring. */
    if (!shared || SDL_getenv("WGE_RECORD") || !(head = shared()) || !head[H_SOUND]) return SDL_FALSE;
    impl->OpenDevice = OpenDevice; impl->WaitDevice = WaitDevice; impl->PlayDevice = PlayDevice; impl->GetDeviceBuf = GetDeviceBuf; impl->CloseDevice = CloseDevice;
    impl->OnlyHasDefaultOutputDevice = SDL_TRUE;
    return SDL_TRUE;
}
AudioBootStrap WGEAUDIO_bootstrap = { "wge", "SDL web page sound device", Init, SDL_FALSE };

#endif
