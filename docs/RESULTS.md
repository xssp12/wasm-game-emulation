# Results

Measured on 30 and 31 December 2026, on **one desktop PC**, and one row on one phone. Nothing here was repeated by anybody else yet.

The PC: an Intel Core processor of the 12th generation, Linux 7.3, an NVIDIA graphics card. The emulator and the browsers were held on the processor's
eight **small** cores, and other programs were running on the rest. Chromium 159, Firefox 162, WebKitGTK, Node 26.7. "Without a window" means the
browser's headless mode.

## Does it calculate right?

Each row compares with the same PC's own processor and kernel. "The same" means: every line of text the same, and the same exit code.

| What | How much | Result |
|---|---|---|
| Small programs in `tests/guest`: instructions, signals, files, sockets, threads, code that changes itself | 120 programs, three times | 107, 107 and 108 the same; the others differ, see below |
| Random blocks of instructions, 64 and 32 bit: all registers, defined flags and memory after each block | three times 48,000 blocks, half of them compiled at once and half interpreted | no difference |
| One program with four threads that change shared memory with `LOCK` instructions and unmap memory meanwhile | three times 160 runs | no difference |
| Doom's own recorded demo, a checksum of each picture | 7,156 pictures, nine times | all as in the run of the emulator that was compared with the processor (next row) |
| The same demo against the processor's own pictures | 7,156 pictures | 7,123 equal; 32 where two runs on the processor differ from each other too, because Doom draws there from memory that it has not set; 1 where Doom shows a byte of an address, and addresses are different here |

The 13 programs that differ, and why (`procdev_system` is the same when the processor's clock happens to stand where it stood):

| Program | Reason |
|---|---|
| `afx2` | PF after BSF, BSR, BZHI, BLSR, BEXTR and ANDN, which Intel leaves undefined |
| `capx` | a desktop session can hand down a capability; in the emulator there is none |
| `fxsx` | an MMX value in an x87 register comes back rounded to double precision |
| `gather32` | does not build with every gcc |
| `inetctl` | default values of socket options that a computer can set for itself |
| `mxcsrx` | the exception bits of MXCSR are not kept |
| `procdev_system` | the clock speed in /proc/cpuinfo changes on a real computer |
| `procx` | the first program has no parent in /proc |
| `spawn32` | starts /bin/true, which is not in the emulator |
| `unixwait` | sending no bytes on a stream that is closed for writing returns 0 instead of raising SIGPIPE |
| `x87state` | x87 calculates in double precision |
| `x87trans` | sine, logarithm and so on of x87 are calculated in double precision |
| `xinuse` | XSAVE tells by the value which parts are in use |

## Speed of plain calculations

`python3 tests/speed.py`: six small calculations, compiled by `gcc -O2`, on a small core and under Node. Each side ran seven times, the fastest run
counts, and the time to start is taken off. All results were the same as the processor's.

| Calculation | Processor, seconds | Emulator, seconds | Times slower | All pairs of runs |
|---|---|---|---|---|
| Integers in a loop | 1.52 | 1.47 | 1.0 | 1.0 to 1.1 |
| Copying memory | 1.87 | 3.04 | 1.6 | 1.5 to 3.8 |
| Following pointers through memory | 1.99 | 2.16 | 1.1 | 1.1 to 2.0 |
| Sorting | 1.29 | 2.25 | 1.7 | 1.7 to 2.1 |
| Many small function calls | 1.18 | 13.62 | 11.6 | 10.7 to 18.6 |
| SSE arithmetic | 3.23 | 4.19 | 1.3 | 1.2 to 2.1 |

Other programs used the memory at the same time. That changes the second and the third row most: on a quieter hour of the same day, with a slightly
older state of the code, they were 2.6 and 0.8.

## The two demos

`tests/page.sh`, 60 seconds each, without a window, WebGL drawn by the processor and not by the graphics card, on the eight small cores while other
programs were running. "Pictures" is the mean of the last 30 seconds; three runs of each.

| Demo | Browser | Pictures a second, run 1 / 2 / 3 | Slowest second | First picture after |
|---|---|---|---|---|
| Doom, 64 bit (its engine makes about 35 a second) | Chromium | 35.6 / 35.5 / 35.4 | 32 | 1.9 to 2.3 s |
| | Firefox | 36.4 / 36.3 / 36.2 | 32 | 2.3 to 2.6 s |
| Room, 32 bit, OpenGL | Chromium | 43.7 / 42.7 / 42.7 | 40 | 5 s |
| | Firefox | 60.0 / 59.9 / 60.0 | 58 | 5 s |

In the room most of the time is probably the drawing by the processor: the two browsers draw with different programs.

In WebKitGTK, the relative of Safari on Linux, each demo ran once for half a minute: Doom with 35 to 37 pictures a second, the room with 60 to 62.

## A commercial game

A commercial 3D game from 2007 (32-bit Linux version, the author's own copy, unchanged files). Nothing of it is in this folder, and the emulator does
not know its name.

- **Desktop PC**, Chromium with the graphics card, 1280 x 720, one run of seven minutes with an earlier state of this code; the player stood still in one
  of the first rooms: 60 pictures a second in the best minute, 57.6 on average over five minutes, up to 1.5 GB of memory in the page's process. Eight
  seconds of the five minutes were below 30.
- **A recent iPhone**, Safari 27, 1280 x 720, one run on one phone, played by hand: 26 pictures a second on average over 334 seconds of play, the middle
  one 25, the best 20 seconds 47; 47 of these seconds were below 10, and 16 of them had no picture at all. It could be played 45 seconds after Start.

## What we did not measure

Other phones and tablets under the same rules; battery and heat; other games than these; how often a run fails, except where a row says so.

## Measure it again

```
python3 tests/run.py                          # the first table's first row
bash engine/test/random.sh 64 SEED 3000 CLASS   # and 32; WARM=0 or 60000
python3 tests/speed.py
tests/page.sh chromium doom 60
```
