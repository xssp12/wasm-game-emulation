// The Worker that keeps translations on this device (engine/kept.mjs says what and how). It owns the file store and sleeps on a bell in shared memory.
//   order {op: 'start', shared, limit, version}; answer {op: 'ready', store, entries, bytes, damaged, ms}. Also for Node (host/disk-store.mjs imitates the browser's store).
import {Keeper, NOTE_MS, W} from '../engine/kept.mjs';
const node = typeof process !== 'undefined' && !!process.versions?.node, turn = () => new Promise(ok => setTimeout(ok, 0));
async function start({shared, limit, version, folder}, post) {
  const words = new Int32Array(shared, 0, 64), t0 = performance.now(); let store = null, add = null, why = '';
  try { if (node) (await import('../host/disk-store.mjs')).install(folder); const {Store, sum} = await import('./store.mjs'); add = sum; store = await Store.open('translations', {limit, version}); if (!store) why = 'another tab uses them, or this browser has no file store'; }
  catch (e) { why = String(e?.message ?? e); }
  if (!store) { Atomics.store(words, W.CLOSED, 1); post({op: 'ready', store: false, why, entries: 0, bytes: 0, damaged: 0}); return; }
  const keeper = new Keeper(shared, store, add); keeper.open();
  post({op: 'ready', store: true, entries: store.entries.size, bytes: store.bytes, damaged: store.damaged, ms: Math.round(performance.now() - t0)});
  for (let quiet = 0, turned = performance.now(); ;) {
    const seen = Atomics.load(words, W.BELL); let steps = 0; while (keeper.step()) if (++steps === 16) break;
    // Files are opened and deleted by the browser, which needs a turn of this Worker's event loop now and then; not after every answer: browsers make 4 ms of each.
    if (store.opening) await store.opening; else if (performance.now() - turned > 1000) { await turn(); turned = performance.now(); }
    if (Atomics.load(words, W.FLUSH)) keeper.flush();
    if (performance.now() - keeper.notedAt > NOTE_MS) keeper.note(performance.now());
    if (steps) { quiet = 0; continue; }
    if (Atomics.wait(words, W.BELL, seen, 500) === 'timed-out' && ++quiet >= 2) keeper.flush(performance.now());
  }
}
if (node) { const {parentPort, workerData} = await import('node:worker_threads'); start(workerData, m => parentPort.postMessage(m)); }
else onmessage = ({data}) => { if (data.op === 'start') start(data, m => postMessage(m)); };
