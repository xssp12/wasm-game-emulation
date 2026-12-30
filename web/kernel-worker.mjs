// The kernel's Worker: fetches the engine and the program's files, runs the session, starts a Worker for each guest thread.
import {runSession} from '../kernel/run/session.mjs';
import {ConsoleDevices} from '../kernel/services/dev/console-devices.mjs';
import {GraphicsDevice} from '../kernel/services/dev/graphics-device.mjs';
import {library, reader, served} from './files.mjs';
import {forget, keep, stored} from './saves.mjs';
import {Relay, Room} from '../host/relay.mjs';
import {collect} from '../engine/collect.mjs';
import {FORMAT, W, keptBuffer} from '../engine/kept.mjs';
import {sum} from './store.mjs';
import {mark, marked} from './steps.mjs';
import {heard, step, watch} from './watch.mjs';
const channel = new MessageChannel(), queue = []; channel.port1.onmessage = () => queue.shift()?.();
const later = fn => { queue.push(fn); channel.port2.postMessage(0); };
let devices = null, keeper = null, tree = null, files = null;

async function get(url, seen) {
  const answer = await fetch(url); if (!answer.ok) throw new Error(url + ': ' + answer.status);
  const total = Number(answer.headers.get('Content-Length')) || 0, parts = []; let have = 0;
  for (const reader = answer.body.getReader(); ;) { const {done, value} = await reader.read(); if (done) break; parts.push(value); have += value.length; seen?.(have, total); }
  const all = new Uint8Array(have); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; } return all;
}
// A guest thread runs in a Worker of its own, started from here. Some embedded browsers do not run a Worker that a Worker started, and say
// nothing about it: when the first one does not answer, the page starts all of them and only hands their port over.
const THREAD = marked(new URL('../host/thread-worker.mjs', import.meta.url)), reason = e => String(e?.message || (e?.filename ? `${e.filename}:${e.lineno}` : '') || `the Worker ${THREAD.pathname} did not start`);
let nested = null, spare = null; const waiting = new Map();
const probe = () => nested ??= new Promise(answer => {
  let w; const no = () => { w?.terminate(); postMessage({op: 'text', text: 'Workers cannot start Workers here; the page starts them.\n'}); answer(false); }, late = setTimeout(no, 4000);
  try { w = new Worker(THREAD, {type: 'module'}); } catch { clearTimeout(late); no(); return; }
  w.onmessage = () => { clearTimeout(late); spare = w; answer(true); }; w.onerror = e => { e.preventDefault?.(); clearTimeout(late); no(); };
});
let keys = 0, room = null;
const start = tid => (first, hear) => {
  mark('thread ' + tid + ': its Worker is started');
  const one = {early: [], postMessage(m) { one.to ? one.to.postMessage(m) : one.early.push(m); }, terminate() { one.ended = true; one.end?.(); }}, fail = text => { hear({op: 'error', message: text}); hear({op: 'exit', stats: null}); };
  probe().then(ok => {
    if (one.ended) return;
    if (ok && !forced) { const w = one.to = spare ?? new Worker(THREAD, {type: 'module'}); spare = null; one.end = () => w.terminate(); w.onmessage = e => hear(e.data); w.onerror = e => fail(reason(e)); w.postMessage(first); }
    else { const key = ++keys, {port1, port2} = new MessageChannel(); one.to = port1; one.end = () => { waiting.delete(key); postMessage({op: 'end thread', key}); }; port1.onmessage = e => hear(e.data); waiting.set(key, fail); postMessage({op: 'thread', key, tid, first: {...first, port: port2}}, [port2]); }
    for (const m of one.early) one.to.postMessage(m);
  });
  return one;
};
let shared = null;      // the program's memory
const spawn = (spec, {onEvent, onError, onExit}) => (shared = spec.mem, new Relay({spec, first: {spec, modules: engine, options}, room, onEvent, onExit, start: start(spec.tid), tell: text => step(`thread ${spec.tid} ${text}`),
  onError: m => onError(Object.assign(new Error(m.message), {stack: m.stack})), onStats: stats => postMessage({op: 'numbers', tid: spec.tid, stats, files: globalThis.fileCounts})}));
let options = {}, forced = false, code = null;
/// The Worker that keeps translations on this device up to `limit` bytes (keeper.mjs). Null: it does not come up, or there is nothing to keep them in; then everything is translated anew.
async function translations(limit, version) {
  let w; const shared = keptBuffer(), ready = await new Promise(ok => {
    setTimeout(ok, 6000, null); try { w = new Worker(new URL('./keeper.mjs', import.meta.url), {type: 'module'}); } catch { ok(null); return; }
    w.onerror = e => { e.preventDefault?.(); ok(null); }; w.onmessage = ({data}) => ok(data); w.postMessage({op: 'start', shared, limit, version});
  });
  postMessage({store: false, why: 'its Worker does not answer', ...ready, op: 'code'}); if (!ready?.store) { w?.terminate(); return null; }
  code = new Int32Array(shared, 0, 64); return shared;
}
const writeDown = () => { if (code) { Atomics.store(code, W.FLUSH, 1); Atomics.add(code, W.BELL, 1); Atomics.notify(code, W.BELL); } };
// Message and place; Safari's `stack` leaves the message out
const told = e => { const m = String(e?.message || e || 'an error without a text'), s = String(e?.stack ?? ''); return s.includes(m) ? s : s ? m + '\n' + s : m; };
let engine;
/// The browser does not give the guest's memory its full size, so it has to grow; then no Worker may end while the program runs (chain-assembly.mjs says why). When a
/// Worker really ends is not in our hands, so none is ended at all: threads do not move, and the Workers of finished threads stay, asleep.
function refused(why) {
  if (options.stay) return; options.stay = true; options.moves = 0; room?.end(); room = null; step(`the memory grows (${why}): no Worker is ended, threads do not move`); postMessage({op: 'room', text: 'the memory grows, threads do not move'});
}
// store: up to so many bytes of the folder's files are kept on this device (0: none)
// room: megabytes of compiled code after which guest threads move into fresh Workers (0: never), see host/relay.mjs
// code: the same for translations of the program's code
async function begin({store = 0, code: keep2 = 0, room: most = 0, trims = true, handles = 0, check = false, warm = 0, names = false, fromPage = false, files = {}, folder = null, args, cwd = null, env = {}, screen = 'frame buffer', seeds: extra = [], reportMs = 0, full = false, keep: folders = [], name = 'program'}) {
  options = {check, warm, names, reportMs, moves: most, trims, handles}; if (handles) setInterval(() => { if (shared) collect(shared.buffer, handles); }, 5000); if (most) room = new Room({limit: most * 1e6, now: () => performance.now(), say: text => postMessage({op: 'room', text})}); forced = fromPage; mark('kernel: started'); probe();
  watch({seen: ms => { step(`the page's thread is back after ${Math.round(ms / 1000)} s`); }, more: () => `${files?.counts?.reads ?? 0} pieces of files read, ${room?.moves ?? 0} moves, ${((room?.made ?? 0) / 1e6).toFixed(0)} MB of modules.`}).then(text => { if (text) postMessage({op: 'last', text}); });
  const base = new URL('../engine/', import.meta.url), progress = {};
  const show = () => { const v = Object.values(progress), have = v.reduce((n, [h]) => n + h, 0), total = v.reduce((n, [, t]) => n + t, 0); postMessage({op: 'progress', text: `Loading ${(have / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`}); };
  const [descriptor, compiler, helpers, ...data] = await Promise.all([fetch(new URL('layout.json', import.meta.url)).then(r => r.json()), ...['compiler.wasm', 'helpers.wasm'].map(n => get(new URL(n, base))), ...Object.values(files).map(url => get(url, (have, total) => { progress[url] = [have, total]; show(); }))]);
  const early = keep2 && warm ? translations(keep2, [compiler, helpers].map(b => sum(b).join('.')).join(' ') + (names ? ' names' : '') + ' ' + FORMAT) : null;
  mark('kernel: engine fetched, now compiled'); engine = {compiler: await WebAssembly.compile(compiler), helpers: await WebAssembly.compile(helpers)}; mark('kernel: engine compiled');
  postMessage({op: 'loaded'});
  const seeds = [{path: '/tmp', type: 'dir', mode: 0o1777}, ...extra], piece = screen === 'opengl' ? await import('../player/shared.js') : null; Object.keys(files).forEach((path, n) => seeds.push({path, type: 'file', mode: 0o755, data: data[n]}));
  // folder: {list: address of a JSON list of entries {path, type, mode, size, remote}}: a big folder whose files are read when they are asked for
  let remote = null;
  if (folder) { mark('kernel: the list of files is fetched'); const list = await fetch(folder.list).then(r => r.json()); mark('kernel: ' + list.length + ' entries'); for (const e of list) seeds.push(e); const parts = list.filter(e => e.remote), tell = text => postMessage({op: 'progress', text});
    remote = await library(folder.list, parts.map(e => [e.remote, e.size, `${e.path}|${e.size}|${e.time ?? ''}`]), store, m => { if (m.op === 'text') tell(m.text); else postMessage({...m, op: 'store', kind: m.op}); });
    mark('kernel: files come ' + (remote ? 'through the librarian, ' + (remote.ready.store ? remote.ready.entries + ' pieces are kept here' : 'nothing is kept') : 'one after another')); if (remote) postMessage({...remote.ready, op: 'store', kind: 'ready'}); remote ??= reader(served(folder.list, tell), new Map(parts.map(e => [e.remote, e.size]))); files = remote; globalThis.fileCounts = remote.counts; let last = -1; setInterval(() => { const {bytes, reads} = remote.counts; if (reads !== last) postMessage({op: 'reading', bytes, reads}); last = reads; }, 300); }
  // folders of `keep`: what the program wrote there in an earlier run comes back, and what it writes now is stored in the browser
  const saved = d => postMessage({op: 'saved', ...d}), before = folders.length ? await stored(name).catch(e => { saved({error: String(e?.message ?? e)}); return null; }) : null; if (before) seeds.push(...before.entries);
  if (early) { options.kept = await early; mark('kernel: translations of earlier starts: ' + (code ? Atomics.load(code, W.ENTRIES) : 'none are kept')); }
  const text = new TextDecoder(); mark('kernel: the session begins');
  const r = await runSession({descriptor, files: seeds, program: {exec: args[0], argv: args, env: {PATH: '/bin', HOME: '/tmp', LC_ALL: 'C', ...env}, cwd: cwd ?? (args[0].replace(/\/[^/]*$/, '') || '/')}, spawn, remote, now: () => performance.now(), later, kernelOptions: {fullMemory: full && {test: full === 'refuse', refused}},
    fillRandom: a => { const own = new Uint8Array(a.byteLength); crypto.getRandomValues(own); new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(own); },
    onConsole: (fd, bytes) => postMessage({op: 'text', text: text.decode(bytes.slice())}),
    setup: kernel => { tree = kernel.tree; if (before) { for (const path of before.removed) kernel.tree.unlink(path); keeper = keep(kernel.tree, folders, name, saved); } if (piece) new GraphicsDevice(kernel, {init: (buffer, at) => piece.initShared(buffer, at), onMapped: ({memory, address}) => mark('kernel: the program has opened the graphics device') ?? postMessage({op: 'graphics', buffer: memory.buffer, address})}); else devices = new ConsoleDevices(kernel, {onMapped: (memory, address) => postMessage({op: 'picture', memory, address, width: devices.info.width, height: devices.info.height})}); }});
  await keeper?.end(); writeDown();
  postMessage({op: 'end', status: r.status.at(-1), error: r.failures.length ? String(r.failures[0]?.message || r.failures[0] || 'a failure without a text') : null, threads: r.threads});
}
onmessage = ({data}) => {
  if (data.op === 'start') begin(data).catch(e => postMessage({op: 'end', error: told(e)}));
  else if (data.op === 'beat') heard(data);
  else if (data.op === 'thread failed') waiting.get(data.key)?.(data.text);
  else if (data.op === 'key') devices?.key(data.code, data.value);
  else if (data.op === 'save') { keeper?.now(); files?.flush?.(); writeDown(); }
  else if (data.op === 'file') postMessage({op: 'file', path: data.path, data: tree?.read(data.path) ?? null});      // for tests: a file as the program has written it
  else if (data.op === 'stored') stored(data.name).then(({entries, removed}) => { if (entries.length + removed.length) postMessage({op: 'saved', kept: entries.length + removed.length}); }).catch(e => postMessage({op: 'saved', error: String(e?.message ?? e)}));
  else if (data.op === 'forget') forget(data.name);
};
