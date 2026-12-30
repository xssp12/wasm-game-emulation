# The ring's protocol (version 1)

`guest/gl/wge.h` says how the shared piece is laid out. This file says what is inside. The lists of records are `guest/gl/gl.tbl` (plain calls: the arguments follow in order, one word each) and `guest/gl/ops.tbl`; `guest/gl/gen.py` makes the numbers for both sides, so guest and player must come from the same build.

## A record
Word 0: operation in bits 0..15, length in words in bits 16..31 (the head word counts). Length 0: word 1 holds the length. `PAD` fills the end of the ring, so no record wraps. The guest moves the head only after whole records. The player must not move past the head: if a length does not fit, it reports that and goes on at the head.

## Questions
`BUFFER_GET SHADER_INFO PROGRAM_INFO UNIFORM_BLOCK UNIFORM_GET ARB_INFO READ_PIXELS TEX_GET FB_STATUS` wait for an answer. Word 1 is the question's number. The player writes the answer into the answer area, its bytes into word 35, then the number into word 34. **Every question must be answered**, with 0 bytes if there is nothing to say: the guest waits without an end.
With `WGE_GUESS=1` the guest answers shader, program and frame buffer questions itself ("fine").

## Occlusion queries
Head word 12: place of the table in bytes, word 13: number of entries. Two words an entry: generation, result. The player writes the result first, then the generation. The guest looks there and asks nothing. WebGL only knows "something" or "nothing", so a count is 0 or a stand-in.

## Pictures
`SWAP` carries the picture's number; the player writes it into word 36 when it is shown. The guest runs at most `WGE_AHEAD` (2) pictures ahead. `RESIZE` gives the picture's size. `RESET` word 1: 1 = a new program, drop everything; 0 = another context.

## Input ring (8 words an entry: kind, time in ms, a, b, c, d)
1 key: HID code, down, repeat. 2 mouse: x, y, step x, step y. 3 button: number (1 left, 2 middle, 3 right), down, x, y. 4 wheel: x, y in 1/120. 5 size of the page. 6 focus. 7 close. 8 letter (Unicode). 9 touch: finger, state (0 up, 1 down, 2 moved), x and y in 1/65536 of the picture.
Words 82 and 83 are the program's: it wants the mouse for itself; the pointer is shown.

## Abilities (word 256 on, before word 11 becomes 1)
0 texture size, 1 3D size, 2 cube size, 3 units of the fragment shader, 4 of the vertex shader, 5 of both, 6 uniform vectors of the vertex shader, 7 of the fragment shader, 8 varyings, 9 attributes, 10 samples, 11 colour attachments, 12 draw buffers, 13 anisotropy, 14 flags (1 S3TC, 2 S3TC with sRGB, 4 float targets, 8 float filtering, 16 clip planes, 32 RGTC, 64 BPTC), 15 render buffer size, 16 uniform block size, 17 block bindings, 18 layers.

## The page's side
`player/page.js` does everything in one call: `attach(canvas, { buffer, offset })` for a guest in the same page. It starts the player in a worker, or in the page itself where a worker gets no WebGL 2, and connects mouse, keys, fingers and sound.

- **Sound:** an AudioWorklet reads the sound ring directly from the shared memory. SDL2's driver keeps about 50 ms in stock. A browser lets sound begin only after the first touch or key.
- **Fingers:** the controls appear when a program asks for the mouse to be held. Left half: a stick that presses W, A, S, D. Right half: looking around. Buttons: both mouse buttons, jump (space), use (E), menu (escape).
- **Colour targets** exist twice where a program needs it, once as sRGB and once as plain numbers, because WebGL cannot switch sRGB writing and reading off. The player copies between the two only when the use changes.
- **Clip planes** are carried into the eye's coordinates when they are given, and the fragment shader throws the outside away.

## Not there yet
Assembly shaders are taken but not translated (a draw with one is left out, and the log says so), level bias, copying or reading depth, glPushAttrib, counts of occlusion queries (only "something was seen"), the border colour of textures. Cube maps are always filtered across their edges.
