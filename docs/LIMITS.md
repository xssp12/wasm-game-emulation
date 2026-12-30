# Limits

This is research and a prototype. What is known to be missing or wrong stands here; what nobody has looked at does not.

## What kind of programs

- **Linux programs**, 64 and 32 bit (`x86-64`, `i386`), with their own libraries. No Windows programs, no 16-bit code, no other systems.
- Graphics: OpenGL through `libGL.so.1` (what games up to about OpenGL 3 use; see the list in the player), or the frame buffer `/dev/fb0`. No Vulkan.
- Windows, mouse, keyboard and sound: through SDL2, whose drivers are here. No X11 and no Wayland server.
- No network to the outside. Sockets work between programs inside the emulator.
- One emulated computer in a page; what a program writes is gone after a reload, except for the folders that a program's file names as `keep`.

## The processor

- **Memory order.** On a PC, other processor cores see ordinary stores in the order in which the program made them. Here ordinary loads and stores are
  plain WebAssembly ones, which do not promise that. `LOCK` instructions, `XCHG` and the fences are atomic. A program that hands data from one thread to
  another with ordinary stores alone can go wrong. We chose speed.
- Addresses are below 4 GB. A 64-bit program that insists on a higher address does not get it.
- x87 calculates in double precision (53 bits), not in 80 bits.
- The exception bits of MXCSR and of the x87 status word are not kept (only "invalid" and the condition bits are).
- `FMA` with a rounding direction other than "to nearest" is rounded once only for single precision.
- A locked instruction whose address crosses a boundary of 8 bytes is atomic only towards other such ones.
- Instructions: up to AVX2, FMA, BMI1 and BMI2. No AVX-512, no AES, no SHA. `CPUID` says so, so programs ask before they use them.
- `XSAVE` tells which parts are in use by their value, not by whether they were touched.
- Flags that a function hands to another one **through a pointer** (the callee reads the carry that its caller set, say) can be missing the first time.
  That is noticed, said once in the console, counted (`lostFlags`), and from then on all flags are handed over. No compiler that we know makes such code;
  hand-written assembly may. `PUSHF`, the carry that `INC` and `DEC` keep, and a shift by 0 pass such missing flags on without a word (counted: `passed`).
  The frame of a signal shows 0 for flags that were not handed over.
- If one thread writes code at the very moment at which another thread compiles it, the other one can get a mix of old and new bytes.

## The kernel

- `madvise` knows `MADV_DONTNEED`. All other advice is accepted and ignored.
- A mapped file is read as a whole at once. A program that maps the same big file ten times holds it ten times.
- The CPU time of a thread counts its sleeping too.
- A file read while another process writes it through a mapping can give old bytes for a moment.
- `int 0x80` from 64-bit code is not there. Robust mutexes are not cleaned up when a thread dies.
- There are no FIFOs with a name (`mkfifo`).
- **What is written into a file is not seen in a shared mapping of it.** A program that maps a file with `MAP_SHARED` and changes the same file with `write`
  or `pwrite` reads the old bytes in the mapping, without a word. The other way round (a store into the mapping, then `read`) works. Some databases do this.
- A folder that the user may not search answers "no such file" to `open` and `stat`, where Linux says "permission denied".
- Missing system calls answer `ENOSYS`. `/proc` has what programs commonly read, not more.

## Speed

- It is slower than the same program on the same PC, by factors that depend on the program: see [RESULTS.md](RESULTS.md).
- Starting takes time: a big game compiles thousands of regions before its first scene. The second start is shorter, because translations are kept.
- Much code that is reached for the first time makes a stutter. It is gone when the same place is played again.
- When a thread has compiled much, it moves into a fresh Worker (see [HOW-IT-WORKS.md](HOW-IT-WORKS.md)). On a PC that is not noticed; in our one run on
  a phone the picture nearly stood still for about 15 seconds around the one such move.
- **Memory.** The large game that [RESULTS.md](RESULTS.md) mentions needs about 1.4 GB in Chromium and up to 2.6 GB in WebKit and Firefox on a PC, much
  more than on the PC itself. In WebKitGTK the browser engine's own heap grows by about 22 KB with each compiled region, and a big game has more than 10,000.
- Kept translations and files take room on the device (at most 1.6 GB of files and 256 MB of translations); the start page says how much and has a button
  that deletes them. The browser may delete them by itself.

## Browsers

- The page needs shared memory (two headers from its server), WebAssembly with SIMD and threads, and WebGL 2. It says in words what is missing.
- **Firefox can stand still at the start for ever** when the computer is busy: 7 of 38 first starts of the large game did (Firefox 162, many other
  programs running). A Worker asks there for another Worker, and the browser never answers. Reload the page.
- In WebKit a page can crash when a Worker ends while another one makes a shared memory larger. We avoid it: the guest's memory has its full size from the
  start, and where the browser refuses that, no Worker is ended while the program runs.
- A page may use only so much memory on a phone; the browser ends it without asking. A big game with more than 1 GB is close to that.
- Kept translations were tested in Chromium and Firefox. In Safari nobody has checked them yet.
- Some browsers give a Worker no WebGL 2 (WebKitGTK, for one). The pictures are drawn in the page itself then.
- When the page is in the background, the browser may stop it.

## The demos

- Of the 7,156 pictures of Doom's first demo, 32 can differ from one run to the next **on a PC too** (1 to 27, 878, 1047, 1402, 5393, 5858): the program
  shows memory there that it has not filled. All others are compared with what the same program draws on a PC's own processor.
