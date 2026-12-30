// Puts a kernel together for a host (a page's Worker, or Node). No `node:` module, no file read, no start of anything: what the host has to
// supply comes in as arguments: the descriptor object, the files of the kernel's file tree, entropy, the port that starts Workers, the layout.
//   createChainKernel  - a HostKernel on the given descriptor with its flag port, memory port, event and failure collectors and a captured console
//   wireChainFacade    - connects it to the threads' side: one memory contract per address space, looked up by the space's id. The lookup exists
//                        from `kernel.newSpace` on, so the first change of a space (loading its image) finds it before any process owns the space.
import {HostKernel} from './host-kernel.mjs';
import {canonicalFlagPortV1} from '../services/mm/canonical-flag-bytes.mjs';
import {FailureObserver} from '../services/mm/failure-observer.mjs';
import {consumeDescriptor} from '../abi/translator-descriptor.mjs';
import {initialX87Cells, placeInitialX87, InitialX87Error} from '../abi/initial-x87-state.mjs';
import {installLinuxSignalFrame} from '../services/signals/frame-linux.mjs';
import {placeInitialSelectors} from '../thread/segment-instructions.mjs';   // s29

export class ChainAssemblyError extends Error {
  constructor(code, message, detail = {}) { super(message); this.name = 'ChainAssemblyError'; this.code = code; this.scope = 'HOST_WIRE_ONLY'; Object.assign(this, detail); }
}
const need = (ok, code, message) => { if (!ok) throw new ChainAssemblyError(code, message); };

// the events and the lifecycle failures go to a FailureObserver (installed here, before the kernel exists; the caller closes it at the end of the run): `events` and `failures` are its arrays, so every reader of them is unchanged.
// -> {kernel, events, failures, console, observer}. `ports`: {workers, entropy} from the host (the Worker spawn port is the entry's). `files`: [{path, type, mode, data} | {path, type: 'symlink', target}].
// WebKit (seen in 2.54) crashes when one Worker grows a shared memory while another Worker ends: it walks through the instances of all Workers. Guest threads end,
// and move into fresh Workers, all the time. So there the memory has its full size from the beginning and never grows; only what is touched costs memory.
// `full`: {test, refused(message)}: when the browser does not give that much the memory grows after all, and whoever ends Workers has to know (kernel-worker.mjs).
function guestMemory(initial, maximum, full) {
  if (full) try { if (full.test) throw new Error('refused for a test'); return new WebAssembly.Memory({initial: maximum, maximum, shared: true}); } catch (e) { full.refused?.(String(e?.message ?? e)); }
  return new WebAssembly.Memory({initial, maximum, shared: true});
}
export function createChainKernel({descriptor, ports, kernelOptions = {}, files = [], uid = 1000, gid = 1000, flagPort = canonicalFlagPortV1, signalModel = undefined}) {
  need(descriptor && typeof descriptor === 'object', 'ASSEMBLY_DESCRIPTOR', 'a descriptor object is required');
  need(typeof ports?.workers?.spawn === 'function' && typeof ports?.entropy?.fill === 'function', 'ASSEMBLY_PORTS', 'the host ports workers.spawn and entropy.fill are required');
  // the chain-mode descriptor names the fcw and ftw cells (checked before anything is installed); every FRESH thread block gets Linux's initial x87 control state (abi/initial-x87-state.mjs)
  const consumed = consumeDescriptor(descriptor);
  if (typeof consumed === 'object') {
    let cells = null;
    try { cells = initialX87Cells(consumed); } catch (error) { if (!(error instanceof InitialX87Error)) throw error; need(false, 'ASSEMBLY_X87', error.message); }
    need(cells !== null, 'ASSEMBLY_X87', 'the chain-mode descriptor must name the fcw and ftw cells of the CPU state (the initial x87 control state has nowhere to go)');
  }
  const observer = new FailureObserver(), events = observer.events, failures = observer.failureReports, console_ = [];
  observer.install();
  const kernel = new HostKernel({descriptor, flagPort, uid, gid, arenaBytes: 0, ...kernelOptions, ports: {   // this kernel has no scratch arena (scaffolding of the adapter world only)
    memory: {create: (initial, maximum) => guestMemory(initial, maximum, kernelOptions.fullMemory), grow: (memory, pages) => memory.grow(pages)},
    poisonTimers: null, translator: {mapMeta: () => 0, mapCode: () => 0, unmapCode: () => 0, notifyWrite() {}, patchCode() {}, dropSpace() {}},
    events: {emit: observer.emit}, lifecycle: {failure: observer.failure},
    console: {write: (fd, bytes) => { console_.push({fd, bytes: Uint8Array.from(bytes)}); return 0; }},
    workers: ports.workers, entropy: ports.entropy, ...(ports.files ? {files: ports.files} : {})}});
  installLinuxSignalFrame(kernel, signalModel);                          // Linux's rt_sigframe for the registered CPU model (no XSAVE); the stored sigaltstack flags the frame reports
  if (files.length) kernel.tree.seed(files);
  const createThread = kernel.createThread;
  kernel.createThread = function(...args) {                  // every thread passes here (a new process, fork, exec's replacement, clone); only a fresh block (no existing block) is placed, a fork child keeps its parent's
    const task = createThread.apply(this, args);
    if (task !== null && typeof task === 'object' && !(args[2] ?? 0)) {
      placeInitialX87(task.kmem, task.cpu.base, this.descriptor);
      placeInitialSelectors(task.cpu, args[0]?.space?.mode32 === true);   // Linux's selectors for the image's class (a clone copies its parent's after this)
    }
    return task;
  };
  return {kernel, events, failures, console: console_, observer};
}

// -> {facade, entryFacade, mode}. `entryOptions`: the options of enterChainMode (kind, now, onFailure, ackDeadlineMs, receiptBound for a native kind, ...); `facade` and `broker` are not accepted there.
export async function wireChainFacade(kernel, {ChainFacade, layout, services, hash, enterChainMode, facadeOptions = {}, entryOptions = {}, wrapFacade = null}) {
  need(typeof ChainFacade === 'function' && layout && services && typeof hash === 'function', 'ASSEMBLY_FACADE', 'the facade class, the layout, the services and the hash function are required');
  need(typeof enterChainMode === 'function', 'ASSEMBLY_FACADE', 'enterChainMode is required (the host side passes it in)');
  need(entryOptions.facade === undefined && entryOptions.broker === undefined, 'ASSEMBLY_FACADE', 'the facade and the broker are the assembly\'s own');
  need(facadeOptions.spaceMemory === undefined && facadeOptions.memory === undefined, 'ASSEMBLY_FACADE', 'the per-space memory resolver is the assembly\'s own (facade v5b: no single memory)');
  let mode = null;
  const spaceOf = id => {
    const space = mode?.spaceOf(id) ?? null;
    return space && Number.isSafeInteger(space.spaceBlock) ? space : null;      // a space whose block is not placed yet is not resolvable (the facade refuses it, typed)
  };
  const facade = new ChainFacade({layout, services, hash, ...facadeOptions,
    modeFor: id => (mode?.spaceOf(id)?.mode32 === true ? 32 : 64),                 // the space's mode
    translatedFor: id => !!mode?.spaceOf(id)?.va,                                 // a space with addresses above 4 GiB
    boxOf: (id, va) => mode?.spaceOf(id)?.va?.codeSource(va)?.box ?? null,        // where an address of it lies in the WebAssembly memory
    spaceMemory: id => { const space = spaceOf(id); return space ? {memory: space.memory, block: space.spaceBlock} : null; },
    readLive: (id, lo, hi) => {
      const space = spaceOf(id);
      if (!space) throw new ChainAssemblyError('ASSEMBLY_NO_SPACE', 'no live space ' + id);
      return new Uint8Array(space.memory.buffer).slice(lo, hi);
    }});
  await facade.start();
  const entryFacade = wrapFacade ? wrapFacade(facade) : facade;
  try { mode = enterChainMode(kernel, {...entryOptions, facade: entryFacade}); } catch (error) { await facade.close(); throw error; }
  return {facade, entryFacade, mode};
}
