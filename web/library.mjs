// The librarian: a Worker that brings the program's files, piece by piece, from the server or from what is kept on this device (store.mjs). The
// kernel's Worker needs its answer at once and sleeps on a cell until the piece lies in one of the shared slots.
//   order {op: 'start', base, files: [[name, size, key]], slots: SharedArrayBuffer, limit}, then {op: 'want', file, piece}, {op: 'used', file, piece}
import {Store} from './store.mjs';
import {PIECE, SLOTS, EVENT, FAILED, SLOT, WORDS, STATE} from './files.mjs';
const WHOLE_AFTER = 4, AT_ONCE = 3, SHARE = 0.6;      // a big file that was asked for so often is brought as a whole, so many requests at once, until so much of the limit is used
let base, files, words, slots, store = null, clock = 0, urgent = 0, background = 0;
const scratch = new Uint8Array(PIECE), flying = new Map(), asked = new Map(), whole = new Map(), counts = {fetched: 0, fetchedBytes: 0, kept: 0, keptBytes: 0, stored: 0, again: 0};
const name = (file, piece) => files[file][2] + '|' + piece, length = (file, piece) => Math.min(PIECE, files[file][1] - piece * PIECE), later = ms => new Promise(ok => setTimeout(ok, ms));
const slot = n => SLOT + n * WORDS;
function place(file, piece, fill) {      // into the slot that was not used for the longest time
  let best = -1, age = Infinity;
  for (let n = 0; n < SLOTS; n++) { const at = slot(n), state = Atomics.load(words, at); if (state !== STATE.FREE && Atomics.load(words, at + 1) === file && Atomics.load(words, at + 2) === piece) return; const used = state === STATE.FREE ? -1 : Atomics.load(words, at + 4); if (state !== STATE.READING && used < age) { age = used; best = n; } }
  const at = slot(best), state = Atomics.load(words, at); if (best < 0 || Atomics.compareExchange(words, at, state, STATE.FILLING) !== state) { setTimeout(place, 1, file, piece, fill); return; }
  const to = slots.subarray(best * PIECE, best * PIECE + length(file, piece));
  if (!fill(to)) { Atomics.store(words, at + 1, -1); Atomics.store(words, at, STATE.FREE); return false; }
  Atomics.store(words, at + 1, file); Atomics.store(words, at + 2, piece); Atomics.store(words, at + 3, to.length); Atomics.store(words, at + 4, Atomics.add(words, EVENT + 1, 1)); Atomics.store(words, at, STATE.READY);
  Atomics.add(words, EVENT, 1); Atomics.notify(words, EVENT); return true;
}
function bring(file, piece) {      // from the server; two who want the same piece wait for the same request
  const key = name(file, piece); let f = flying.get(key); if (f) return f;
  const from = piece * PIECE, size = length(file, piece);
  f = (async () => {
    for (let n = 1; ; n++) {
      let why;
      try {
        const r = await fetch(new URL(files[file][0], base), {headers: {Range: `bytes=${from}-${from + size - 1}`}, cache: 'no-store'});
        if (r.status === 206 || r.status === 200 && from === 0) { const data = new Uint8Array(await r.arrayBuffer()).subarray(0, size); if (data.length === size) { counts.fetched++; counts.fetchedBytes += size; if (store?.write(key, data)) counts.stored++; return data; } why = 'too few bytes came'; }
        else why = `the server answered ${r.status}`;
      } catch { why = 'the server cannot be reached'; }
      if (n === 8) throw new Error(`a part of a file did not come after ${n} attempts: ${why}`);
      counts.again++; postMessage({op: 'text', text: `A part of a file did not come (${why}); attempt ${n + 1} of 8`}); await later(250 * n);
    }
  })().finally(() => { flying.delete(key); });
  flying.set(key, f); return f;
}
async function want(file, piece) {
  const key = name(file, piece); used(file, piece);
  if (store?.has(key) && place(file, piece, to => { const own = scratch.subarray(0, to.length); if (!store.read(key, own)) return false; to.set(own); return true; }) !== false) { counts.kept++; counts.keptBytes += length(file, piece); return; }
  urgent++; try { const data = await bring(file, piece); place(file, piece, to => { to.set(data); return true; }); }
  catch (e) { postMessage({op: 'failed', text: e.message}); Atomics.store(words, FAILED, 1); Atomics.add(words, EVENT, 1); Atomics.notify(words, EVENT); } finally { urgent--; behind(); }
}
/// Big files that are asked for again and again come as a whole, beside the program: from the place that was read last, then the rest.
function used(file, piece) { if (!store || files[file][1] <= PIECE) return; const n = (asked.get(file) ?? 0) + 1; asked.set(file, n); if (n >= WHOLE_AFTER) { whole.delete(file); whole.set(file, piece + 1); behind(); } }
function next() {
  for (const file of [...whole.keys()].reverse()) { const pieces = Math.ceil(files[file][1] / PIECE), from = whole.get(file); for (let n = 0; n < pieces; n++) { const piece = (from + n) % pieces, key = name(file, piece); if (!store.has(key) && !flying.has(key)) return [file, piece]; } whole.delete(file); }
  return null;
}
function behind() {
  while (store && !store.closed && store.bytes < store.limit * SHARE && background + urgent < AT_ONCE) { const n = next(); if (!n) return; background++; bring(...n).catch(() => {}).finally(() => { background--; behind(); }); }
}
onmessage = async ({data: m}) => {
  if (m.op === 'want') want(m.file, m.piece); else if (m.op === 'used') used(m.file, m.piece);
  else if (m.op === 'start') {
    ({base, files} = m); words = new Int32Array(m.slots, 0, SLOT + SLOTS * WORDS); slots = new Uint8Array(m.slots, m.slots.byteLength - SLOTS * PIECE);
    try { store = m.limit ? await Store.open('files', {limit: m.limit}) : null; } catch (e) { postMessage({op: 'note', text: 'Files are not kept: ' + e.message}); }
    postMessage({op: 'ready', store: !!store, bytes: store?.bytes ?? 0, entries: store?.entries.size ?? 0, damaged: store?.damaged ?? 0}); setInterval(() => { store?.flush(); postMessage({op: 'counts', counts: {...counts, bytes: store?.bytes ?? 0, damaged: store?.damaged ?? 0, closed: !!store?.closed}}); }, 2000);
  } else if (m.op === 'flush') store?.flush();
};
postMessage({op: 'here'});
