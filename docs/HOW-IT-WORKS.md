# How it works

## The idea

A PC game is machine code for x86 processors. To run it on a phone or a tablet, something has to turn that code into code for the device's own
processor, while the game runs. On iOS an app may not do that itself: an app from the App Store gets no memory that is both writable and executable.

A web page can. Every modern browser has a compiler for WebAssembly, and it is the browser that makes the machine code, not the app. An app may show
web pages through the system's web view, and the system's web view has the same compiler.

So this emulator never makes machine code. It turns x86 code into **WebAssembly modules** and hands them to the browser.

```
 x86 program ──> compiler (WebAssembly, in the page) ──> WebAssembly module ──> the browser's own compiler ──> machine code
                                                                 │
        system calls ──> a Linux kernel written in JavaScript <──┤
        OpenGL calls ──> a player that draws them with WebGL 2 <─┘
```

Everything runs in the page. No server takes part, except for handing out files.

## The parts

| Folder | What it is |
|---|---|
| `engine/compiler` | The compiler: x86 (32 and 64 bit) to WebAssembly, written in Rust without any library, itself compiled to WebAssembly |
| `engine/helpers` | A small interpreter and the instructions that are too rare or too odd to compile in place, written in C |
| `engine/engine.mjs` | Puts compiled regions into a table, finds them again, throws them away |
| `kernel/` | The Linux kernel's side in JavaScript: files, memory, processes, threads, signals, futexes, pipes, sockets inside the emulator |
| `player/` | Draws the program's OpenGL calls with WebGL 2; mouse, keyboard, touch, sound |
| `guest/` | The two libraries that the program finds in place of its own: OpenGL and SDL2's drivers |
| `web/`, `host/` | The pages; Workers for the guest's threads; a host for Node to run programs without a page |

## Interpreter first, compiler second

Most code of a big program runs only a few times. Compiling it costs more than it gives. So an address is interpreted first and counted; when it has
been reached often enough (`warm` in a program's file; we use 100 for big programs), it is compiled.

## A region at a time

The compiler starts at one address and follows the jumps from there: a function, with its loops inside, and with copies of very short functions that it
calls. That is one WebAssembly function. Because the whole region is known,

- the guest's registers live in WebAssembly locals, and are written back only where the region is left or where a fault could show them;
- the processor's flags are worked out only where some later instruction reads them;
- checks of the same address are joined;
- jumps become WebAssembly's own blocks and loops, so the browser's compiler can do its work on real loops.

A region calls another one in its own module directly, others through a table (`call_indirect`), without going back to JavaScript. The guest's return
address is still on the guest's stack, and it is compared after the call, so programs that change their return addresses keep working.

Up to 32 regions share one module. That is not for speed: a browser needs far more memory for a module than for a function in it. In Firefox a big
game ran out of code space with one module for each region, and runs with them grouped.

## Memory

The guest's memory is one shared WebAssembly memory of up to 4 GB; a guest address is an offset in it. A table with one byte for each 4 KB page says
what may be read and written. The compiled code looks there before it touches memory, so a wrong access becomes a signal, as on a PC.

A browser keeps the machine code of what a Worker compiled until that Worker ends, also when nothing points to it any more, and it has only so much
room for all of it. So when there is much code, a guest thread **moves into a fresh Worker** (`host/relay.mjs`): the thread's state lies in shared memory,
the fresh Worker compiles what the thread used lately while the old one still runs, takes over between two system calls, and the old one ends.

The guest's memory is given its full size at the start where the browser allows it. In WebKit a page can crash when a Worker ends at the moment at which
another one makes a shared memory larger; memory that never grows avoids it. Where the full size is refused, memory grows and no Worker is ended.

## Kept translations

Compiling a big program takes many seconds, and it would be the same work at each start. So a Worker (`web/keeper.mjs`) writes the modules into the
page's private folder on the device (OPFS), in small portions while the program runs, and the next start takes them from there. An entry says which bytes
of the guest it was made from, with a sum over them; it is used only when the same bytes lie at the same address again, else it is ignored and made anew.
Half-written and damaged entries are found by their own sums. What was learned about the program (which calls take arguments off the stack, which
instructions need the careful form) is kept too, and so is the list of what the last run used, so that a thread can take the next modules while it waits
for something else. Another version of the compiler starts with an empty store; they take at most 256 MB, and a page without OPFS plays without all this.

## Threads

Each guest thread is a Worker with its own instances of the compiled code; the memory is shared. `LOCK` instructions, `XCHG` and the fences are
atomic WebAssembly instructions. Ordinary loads and stores are ordinary ones: that is faster, and it is weaker than what a PC promises (see
[LIMITS.md](LIMITS.md)).

## Signals and faults

A fault inside compiled code stops at the exact instruction, with the registers of that moment, and the kernel builds the same signal frame that
Linux builds. The guest tests cover programs that catch their own faults.

## Code that changes

Pages with compiled code are watched. When the program writes there, the regions made from these bytes leave the table in every thread
([LIMITS.md](LIMITS.md) names one gap).

## Pictures

The program loads a `libGL.so.1` that does not draw. It writes the OpenGL calls into a ring in shared memory; a Worker of the page reads them and
draws with WebGL 2, translating the shaders on the way. The program waits only where it asks for an answer.

## No tail calls between modules

WebAssembly's tail calls would make jumps between regions cheaper. On older versions of iOS and iPadOS a tail call into a function of another module
can crash the page ([WebKit bug 325447](https://bugs.webkit.org/show_bug.cgi?id=325447), fixed in WebKit on 2 November 2026). So no compiled region
makes such a call. `engine/check.mjs` can prove that for each module, and the tests do.
