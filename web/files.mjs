// Big folders for a program: names and sizes are known at the start, contents are read in pieces when the program asks for them. The kernel's
// Worker needs its answer at once, so reading is synchronous, which browsers allow in a Worker.
//   served(base): from a web server that understands Range requests; the names are addresses relative to `base`
//   picked(files): from a folder that somebody chose in the page, a Map from name to File. Nothing of it leaves the device.
export const PIECE = 1 << 20;
// The slots shared with the librarian (library.mjs): u32 EVENT, a clock, FAILED; then for each slot: state, file, piece, bytes, last use; then the pieces
export const SLOTS = 32, EVENT = 0, FAILED = 2, SLOT = 8, WORDS = 8, STATE = Object.freeze({FREE: 0, FILLING: 1, READY: 2, READING: 3});
/// As `reader`, with a librarian: a Worker that fetches several pieces at once and keeps them on this device. files: [[name, size, key]].
/// null: Workers cannot start Workers here, or the librarian does not come up.
export async function library(base, files, limit, on) {
  let w; const slots = new SharedArrayBuffer(65536 + SLOTS * PIECE), words = new Int32Array(slots, 0, SLOT + SLOTS * WORDS), bytes = new Uint8Array(slots, 65536), number = new Map(files.map(([name], n) => [name, n])); let failure = '';
  const ready = await new Promise(ok => {
    const late = setTimeout(ok, 9000, null); try { w = new Worker(new URL('./library.mjs', import.meta.url), {type: 'module'}); } catch { clearTimeout(late); ok(null); return; }
    let here = setTimeout(ok, 4000, null); w.onerror = e => { e.preventDefault?.(); clearTimeout(late); clearTimeout(here); ok(null); };
    w.onmessage = ({data: m}) => { if (m.op === 'here') { clearTimeout(here); w.postMessage({op: 'start', base: String(base), files, slots, limit}); } else if (m.op === 'ready') { clearTimeout(late); ok(m); } else if (m.op === 'failed') failure = m.text; else on(m); };
  });
  if (!ready) { w?.terminate(); return null; }
  const counts = {reads: 0, bytes: 0, ms: 0, held: SLOTS * PIECE}; let last = -1, lastPiece = -1;
  const look = (file, piece) => { for (let at = SLOT; at < words.length; at += WORDS) if (words[at + 2] === piece && words[at + 1] === file && Atomics.compareExchange(words, at, STATE.READY, STATE.READING) === STATE.READY) { if (words[at + 1] === file && words[at + 2] === piece) return at; Atomics.store(words, at, STATE.READY); } return -1; };
  const take = (file, piece) => {
    let at = look(file, piece); const other = file !== last || piece !== lastPiece; last = file; lastPiece = piece;
    if (at >= 0) { if (other) w.postMessage({op: 'used', file, piece}); return at; }
    counts.reads++; counts.bytes += Math.min(PIECE, files[file][1] - piece * PIECE); const t = performance.now(); let asked = Atomics.load(words, EVENT); w.postMessage({op: 'want', file, piece});
    for (let turn = 1; ; turn++) {
      if ((at = look(file, piece)) >= 0) { counts.ms += performance.now() - t; return at; }
      if (Atomics.load(words, FAILED)) throw new Error(failure || 'a part of a file did not come');
      if (Atomics.wait(words, EVENT, asked, 3000) === 'timed-out' && turn < 200) w.postMessage({op: 'want', file, piece});      // it may have been pushed out before we looked
      asked = Atomics.load(words, EVENT);
    }
  };
  const remote = {counts, ready, flush() { w.postMessage({op: 'flush'}); },
    readRange(name, offset, count, into) {
      const file = number.get(name); let done = 0;
      while (done < count) {
        const place = offset + done, piece = Math.floor(place / PIECE), here = place % PIECE; if (place >= files[file][1]) break;
        const at = take(file, piece), n = Math.min(count - done, words[at + 3] - here), from = (at - SLOT) / WORDS * PIECE + here; into.set(bytes.subarray(from, from + n), done); done += n;
        words[at + 4] = Atomics.add(words, EVENT + 1, 1); Atomics.store(words, at, STATE.READY);
      }
      return done;
    },
    readWhole(name) { const all = new Uint8Array(files[number.get(name)][1]); this.readRange(name, 0, all.length, all); return all; }};
  return remote;
}
export function served(base, say = () => {}) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  return (name, from, to) => {
    for (let n = 1; ; n++) {
      const ask = new XMLHttpRequest(); let why;
      try {
        ask.open('GET', new URL(name, base), false); ask.responseType = 'arraybuffer'; ask.setRequestHeader('Range', `bytes=${from}-${to - 1}`); ask.send();
        if (ask.status === 206 || ask.status === 200 && from === 0) { const all = new Uint8Array(ask.response).subarray(0, to - from); if (all.length === to - from) return all; why = 'too few bytes came'; }
        else why = `the server answered ${ask.status}`;
      } catch { why = 'the server cannot be reached'; }
      if (n === 8) throw new Error(`a part of a file did not come after ${n} attempts: ${why}`);
      say(`A part of a file did not come (${why}); attempt ${n + 1} of 8`); Atomics.wait(pause, 0, 0, 250 * n);      // a phone's connection comes back after a moment
    }
  };
}
export function picked(files) { const reader = new FileReaderSync(); return (name, from, to) => new Uint8Array(reader.readAsArrayBuffer(files.get(name).slice(from, to))); }

/// The port the emulator's file tree reads through. `most`: how much of what was read lately is kept.
export function reader(read, sizes, most = 32 << 20) {
  const kept = new Map(), counts = {reads: 0, bytes: 0, ms: 0, held: 0}; let held = 0, last = 0;
  // Nobody has read for a while: the pieces go (the program has what it needed in its own memory)
  setInterval(() => { if (held > 0 && counts.reads === last) { kept.clear(); counts.held = held = 0; } last = counts.reads; }, 5000);
  const piece = (name, n) => {
    const key = n + ' ' + name; let p = kept.get(key);
    if (p) { kept.delete(key); kept.set(key, p); return p; }
    const from = n * PIECE, t = performance.now(); p = read(name, from, Math.min(from + PIECE, sizes.get(name))); counts.reads++; counts.bytes += p.length; counts.ms += performance.now() - t;
    kept.set(key, p); held += p.length; for (const [k, old] of kept) { if (held <= most) break; kept.delete(k); held -= old.length; } counts.held = held;
    return p;
  };
  return {counts,
    readRange(name, offset, count, into) {
      let done = 0;
      while (done < count) { const at = offset + done, p = piece(name, Math.floor(at / PIECE)), here = at % PIECE, n = Math.min(count - done, p.length - here); if (n <= 0) break; into.set(p.subarray(here, here + n), done); done += n; }
      return done;
    },
    readWhole(name) { const all = new Uint8Array(sizes.get(name)); this.readRange(name, 0, all.length, all); return all; }};
}
