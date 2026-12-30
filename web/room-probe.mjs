// Is there still room for machine code? A small function that nobody has seen before runs some milliseconds: about 3 when the browser compiles it,
// 50 times as long when its room is full and new code stays in the browser's interpreter. For ?steps=1 only.
const signed = n => { const b = []; for (;;) { const x = n & 127; n >>= 7; if (n === 0 && !(x & 64) || n === -1 && x & 64) { b.push(x); return b; } b.push(x | 128); } }, plain = n => { const b = []; do { const x = n & 127; n >>>= 7; b.push(n ? x | 128 : x); } while (n); return b; };
export function freshCode() {
  const c = [1, 1, 0x7f, 0x03, 0x40]; for (let n = 0; n < 40; n++) c.push(0x20, 1, 0x41, ...signed(Math.random() * 4294967296 | 0), [0x6a, 0x73, 0x6b, 0x77][n & 3], 0x21, 1);      // local 1 = local 1 (+ ^ - rotl) a number of its own
  c.push(0x20, 0, 0x41, 1, 0x6b, 0x22, 0, 0x0d, 0, 0x0b, 0x20, 1, 0x0b); const body = [1, ...plain(c.length), ...c], part = (id, b) => [id, ...plain(b.length), ...b];
  const {f} = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, ...part(1, [1, 0x60, 1, 0x7f, 1, 0x7f]), ...part(3, [1, 0]), ...part(7, [1, 1, 0x66, 0, 0]), ...part(10, body)]))).exports, t = performance.now();
  f(200000); return performance.now() - t;
}
