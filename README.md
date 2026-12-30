# PC games in WebAssembly

This is an emulator that lives in a web page. It takes an ordinary Linux program for x86 processors, 32 or 64 bit, and compiles its machine code to
**WebAssembly while the program runs**. The browser's own compiler does the rest.

Why that matters: an app from Apple's App Store may not make machine code itself, and an emulator without that is very slow. But an app may show web
pages, and the system's web view compiles WebAssembly. So compiled PC games can run there **without a JIT of one's own**. What Apple says about such an
app is open: [docs/APP-STORE.md](docs/APP-STORE.md).

This is **research and a prototype**, not a product. It is published so that others can see how it is done, try it, and do better.

![The two demos](docs/demos.png)

A short film of both: [docs/demos.webm](docs/demos.webm). Picture and film are from real runs in Chromium on a desktop PC.

## What it can do

- Run Linux programs with their own libraries: files, processes, threads, signals, sockets between programs inside of it.
- Draw OpenGL (up to about version 3) with the browser's WebGL 2, with mouse, keyboard, touch and sound through SDL2.
- Run in Chromium, Firefox and Safari. It keeps files and compiled code on the device, so that a second start is shorter.

| Program | Measured | Result |
|---|---|---|
| Doom, 64 bit, draws with the processor | Chromium and Firefox on a desktop PC's small cores | 35 to 36 pictures a second; its engine makes about 35 |
| The room, 32 bit, SDL2 and OpenGL | the same, WebGL drawn by the processor | 43 (Chromium) and 60 (Firefox) pictures a second |
| Six small calculations | against the same PC's processor | 1.0 to 1.7 times as long; 12 times where a program makes hardly anything but small function calls |
| 120 small test programs | against Linux on the same PC | 107 the same, 13 different, each with its reason |

A commercial 3D game from 2007 (32-bit Linux version, the author's own copy, unchanged files) ran in Chromium on that PC with 57.6 pictures a second on
average over five minutes. On a recent iPhone, in Safari 27 at 1280 x 720, one run on one phone, played by hand: 26 a second on average over 334 seconds,
in the best 20 seconds 47; but 47 of the seconds were below 10, and 16 of those had no picture at all. Nothing of the game is in this folder.

All rows, with what was measured on which machine and how often: [docs/RESULTS.md](docs/RESULTS.md).

## Start

You need a PC with Linux, Node 26 (older ones were not tried) and the tools that stand at the top of [build.sh](build.sh). Then:

```
rustup target add wasm32-unknown-unknown
sh build.sh
node host/serve.mjs
```

Open <http://127.0.0.1:8080/> and choose a demo. `build.sh` fetches three things: SDL2, a Doom engine and Freedoom's free game data. Their addresses and
checksums are in [inputs.txt](inputs.txt), their licences in [THIRD-PARTY.md](THIRD-PARTY.md). Nothing of them is in this folder.

- **Doom** (64 bit) draws its pictures itself, with the processor.
- **A room with two linked doorways** (32 bit) uses SDL2 and OpenGL 2.1. You can look and walk through the doorways.

Neither program knows anything about WebAssembly: they are what `gcc` makes for a PC. A program without a window runs in the terminal:
`node host/node.mjs PROGRAM [ARGUMENTS]` (linked statically).

### A program of your own

```
node host/serve-game.mjs FOLDER LAUNCH.json
```

hands a folder with a Linux game of yours to the page, on your own computer, read only. The top of [host/serve-game.mjs](host/serve-game.mjs) describes
`LAUNCH.json`. Expect that most programs need work. The page sends nothing anywhere by itself; with `?report=1` in its address it tells that server on your
computer how fast it runs.

## How it works, in ten sentences

1. The program's code is first interpreted, and each address is counted.
2. An address that is reached often is compiled: the compiler follows the jumps from there and takes the whole function with its loops.
3. The result is a WebAssembly module, and the browser turns it into machine code for the device's processor.
4. The guest's registers become local variables of WebAssembly, and its flags are worked out only where somebody reads them.
5. The guest's memory is one shared WebAssembly memory, with a table that says which page may be read and written.
6. Each thread of the program is a Worker of the page.
7. System calls go to a small Linux kernel, written in JavaScript, which runs in a Worker of its own.
8. OpenGL calls are written into a ring in shared memory, and the page draws them with WebGL 2.
9. When the program changes its own code, the regions made from it are thrown away and made again.
10. Compiled modules are kept on the device, with a sum over the bytes they were made from, and used again only when these are the same.

More: [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## What it cannot do

- No Windows programs, no Vulkan, no network to the outside.
- It is slower than the same program on the same PC. Code that is reached for the first time makes a stutter.
- Big programs need much memory, and on a phone the browser ends a page that needs too much.
- Ordinary memory accesses do not keep the strict order of a PC between threads. Some programs with threads may go wrong because of it.
- Firefox can stand still at the start of a big program when the computer is busy. Reload the page then.

[docs/LIMITS.md](docs/LIMITS.md) lists all that is known to be missing or wrong. [docs/ROADMAP.md](docs/ROADMAP.md) says what we would do next.

## Tests

```
python3 tests/run.py                        # small programs: the same text as on this computer's processor and kernel?
bash engine/test/random.sh 64 1 3000 3      # 3000 random blocks of instructions, compared with this computer's processor
python3 tests/speed.py                      # small calculations: how many times slower than this computer?
node tests/host/kept.mjs && node tests/host/store.mjs && node tests/host/damage.mjs   # kept translations: damage, limits, two pages at once
tests/page.sh chromium doom 60              # a demo in a browser without a window: pictures in each second
```

## Licence

[MIT](LICENSE), except for three files in `guest/sdl2` under SDL2's zlib licence and the graphics of Freedoom in the picture and the film: see
[THIRD-PARTY.md](THIRD-PARTY.md). The Doom engine that the build script fetches is under the GPL-2.0; it is a program that runs on the emulator and no
part of it.
