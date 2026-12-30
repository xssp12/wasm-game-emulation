// Runs one Linux program on the emulator under Node: node.mjs [--files LIST.json] [--timeout SECONDS] PROGRAM [ARGS...]
// PROGRAM keeps its path; it and the files of LIST ({"guest path": "host path"}) are copied into the emulator's own file tree.
import fs from 'node:fs'; import path from 'node:path'; import {Worker, isMainThread} from 'node:worker_threads'; import {randomFillSync} from 'node:crypto';
import {Relay, Room} from './relay.mjs';
import {FORMAT, W, keptBuffer} from '../engine/kept.mjs';
import {sum} from '../web/store.mjs';
import {runSession} from '../kernel/run/session.mjs';
const here = import.meta.dirname, engine = here + '/../engine/';
export const DESCRIPTOR = JSON.parse(fs.readFileSync(here + '/../web/layout.json', 'utf8'));
export async function loadEngine() { const [compiler, helpers] = ['compiler.wasm', 'helpers.wasm'].map(n => new WebAssembly.Module(fs.readFileSync(engine + n))); return {compiler, helpers}; }
export function spawner(modules, options = {}, onStats = null) {
  const room = options.moves && !options.moveEvery ? new Room({limit: options.moves * 1e6, now: () => performance.now(), say: t => console.error(t)}) : null;
  return (spec, {onEvent, onError, onExit}) => {
    globalThis.onSpawn?.(spec);
    const relay = new Relay({spec, first: {spec, modules, options}, room, onEvent, onExit, onStats: s => onStats?.(spec.tid, s), onError: m => onError(Object.assign(new Error(m.message), {stack: m.stack})),
      start: (first, hear) => { const w = new Worker(new URL('./thread-worker.mjs', import.meta.url), {workerData: first}); w.on('message', hear); w.on('error', e => { hear({op: 'error', message: e.message, stack: e.stack}); hear({op: 'exit', stats: null}); }); return w; }});
    if (options.moveEvery) { const t = setInterval(() => relay.over ? clearInterval(t) : relay.ask(), options.moveEvery); t.unref(); }      // tests: every thread moves all the time
    return relay;
  };
}
/// The Worker that keeps translations from one start to the next, in this folder (web/keeper.mjs). Tests give 0 as the limit: nothing is kept.
export async function keeper(folder, options) {
  const shared = keptBuffer(), version = ['compiler.wasm', 'helpers.wasm'].map(n => sum(new Uint8Array(fs.readFileSync(engine + n))).join('.')).join(' ') + ' ' + !!options.names + ' ' + FORMAT, w = new Worker(new URL('../web/keeper.mjs', import.meta.url), {workerData: {shared, limit: Number(process.env.KEEP_LIMIT ?? 256e6), version, folder}});
  const ready = await new Promise((ok, no) => { w.once('message', ok); w.once('error', no); }); if (process.env.STATS || !ready.store) console.error('kept: ' + JSON.stringify(ready)); w.unref(); keeper.end = async () => { const words = new Int32Array(shared, 0, 64); Atomics.store(words, W.FLUSH, 1); for (let n = 0; n < 300 && (Atomics.load(words, W.PUT) !== Atomics.load(words, W.TAKEN) || Atomics.load(words, W.FLUSH)); n++) { Atomics.add(words, W.BELL, 1); Atomics.notify(words, W.BELL); await new Promise(ok => setTimeout(ok, 10)); } };
  return shared;
}
export async function run({program, files = [], modules, onConsole, timeoutMs, setup, kernelOptions = process.env.FULL ? {fullMemory: {}} : undefined, options, remote, onStats}) {
  options = {check: !!process.env.CHECK, names: !!process.env.NAMES, warm: Number(process.env.WARM ?? 0), ...(process.env.MOVE_EVERY ? {moves: 1, moveEvery: Number(process.env.MOVE_EVERY), watchMs: Number(process.env.WATCH ?? 5), trims: !!process.env.TRIM, handles: Number(process.env.HANDLES ?? 0)} : process.env.ROOM ? {moves: Number(process.env.ROOM), spread: !!process.env.SPREAD, trims: !!process.env.TRIM, handles: Number(process.env.HANDLES ?? 0)} : {}), ...options}; modules ??= await loadEngine();
  if (process.env.KEEP && options.warm) options.kept = await keeper(process.env.KEEP, options);
  return runSession({descriptor: DESCRIPTOR, files, program, spawn: spawner(modules, options, onStats), now: () => performance.now(), later: fn => setImmediate(fn), fillRandom: a => randomFillSync(a), onConsole, timeoutMs, setup, kernelOptions, remote});
}
const writeAll = (fd, b) => { for (let at = 0; at < b.length;) try { at += fs.writeSync(fd, b, at); } catch (e) { if (e.code !== 'EAGAIN') throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1); } };
export const file = (to, from, mode = 0o755) => ({path: to, type: 'file', mode, data: new Uint8Array(fs.readFileSync(from))});
if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2), files = [{path: '/tmp', type: 'dir', mode: 0o1777}]; let timeoutMs, env = {PATH: '/bin', HOME: '/', LC_ALL: 'C'};
  while (args[0]?.startsWith('--')) { const o = args.shift(), v = args.shift(); if (o === '--files') for (const [to, from] of Object.entries(JSON.parse(fs.readFileSync(v, 'utf8')))) files.push(file(to, from)); else if (o === '--timeout') timeoutMs = 1000 * v; else if (o === '--env') { const [a, ...b] = v.split('='); env[a] = b.join('='); } else throw new Error('unknown option ' + o); }
  const name = path.resolve(args[0]); if (fs.existsSync(args[0]) && !files.some(f => f.path === args[0])) files.push(file(name, args[0]));
  const started = performance.now();
  const r = await run({program: {exec: files.some(f => f.path === args[0]) ? args[0] : name, argv: args, env, cwd: '/'}, files, timeoutMs, onConsole: (fd, b) => writeAll(fd === 2 ? 2 : 1, b)});
  await keeper.end?.();
  if (process.env.STATS) console.error(JSON.stringify({seconds: +((performance.now() - started) / 1000).toFixed(2), status: r.status, timedOut: r.timedOut, failures: r.failures.map(e => String(e?.stack ?? e)), events: r.events.filter(e => !['processExited', 'drop'].includes(e.type)).slice(0, 10), alias: r.kernel.coherence?.aliasStats, threads: r.threads}, (k, v) => typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(1) : v));
  process.exit(r.failures.length ? 125 : r.timedOut ? 124 : (s => s & 127 ? s & 127 : s >> 8 & 255)(r.status.at(-1) ?? 0));
}
