# Work of others

## In this folder

No game, no game data and no library binary is in this folder. Three things by others are, or are under another licence than MIT:

- The picture `docs/demos.png` and the film `docs/demos.webm` show graphics of [Freedoom](https://freedoom.github.io/) 0.13.0 (BSD-3-Clause). Its notice
  stands in [docs/FREEDOOM-COPYING.adoc](docs/FREEDOOM-COPYING.adoc), unchanged. Only these two show it; Freedoom's data are not in this folder.
- `guest/sdl2/SDL_config.h` is a file of [SDL2](https://github.com/libsdl-org/SDL) 2.32.10 (zlib licence, Copyright (C) 1997-2025 Sam Lantinga):
  what SDL2's `configure` made from its template, changed at the end, where it switches on the two drivers below. The licence stands at its top.
- `guest/sdl2/video/SDL_wgevideo.c` and `guest/sdl2/audio/SDL_wgeaudio.c` were written for this project against SDL2's internal interface. They are
  under the zlib licence, like SDL2 itself, so that they can be used together with it.

SDL2's own source is fetched by the build script. The build works on a copy, in which four lines are added that name the two drivers.

## Fetched by the scripts, not part of this folder

| What | For | Licence | Where from |
|---|---|---|---|
| [SDL2](https://github.com/libsdl-org/SDL) 2.32.10 | the guest's `libSDL2-2.0.so.0` | zlib | the project's release archive |
| [doomgeneric](https://github.com/ozkl/doomgeneric), commit `e257a09527062bfb986b6e5e0780839b6cbd5b71` | the engine of the Doom demo | GPL-2.0 | GitHub |
| [Freedoom](https://freedoom.github.io/) 0.13.0, `freedoom1.wad` | the free game data for the demo | BSD-3-Clause | the project's release archive |

The Doom program that `games/doom/build.sh` makes contains doomgeneric's code and is therefore under the GPL-2.0. Whoever hands that program on has to
hand on its source too. It is a program that runs on the emulator; the emulator itself contains nothing of it and stays under the MIT licence.

The versions, addresses and checksums stand in `inputs.txt`.

## Used for building

Rust, clang and lld, gcc (for guest programs), Node. None of them ends up in the result, except for the compiler's own small runtime parts that Rust and
clang put into every program they build (Rust's `core` and `alloc`, MIT or Apache-2.0).

## Names

Doom is a trademark of its owner. x86, Linux, iPhone, iPad, Safari, Firefox and Chrome are names of their owners. This project has nothing to do with
any of them.
