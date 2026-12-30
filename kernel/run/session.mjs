// One run of the emulator: a kernel, the first program, and a Worker for every guest thread. No node: or browser API here; the host passes
//   spawn(spec, {onEvent, onError, onExit}) -> {}   starts a Worker that makes a GuestThread of the spec (thread.mjs)
//   now() -> milliseconds, later(fn) -> runs fn in the next turn of the event loop
import {HostKernel} from '../entry/host-kernel.mjs';
import {createChainKernel} from '../entry/chain-assembly.mjs';
import {installChainDispatch} from '../entry/chain-dispatch.mjs';
import {QuiesceService} from '../services/mm/quiesce-service.mjs';
import {threadBlockControls} from '../services/mm/chain-control-placement.mjs';
import {chainRegionsV2} from '../abi/chain-descriptor.mjs';
import {classifyGuestMemoryRangeV1} from '../services/mm/guest-memory-fault.mjs';
import {CTL, STATE} from '../wire/chain-control.mjs';
import {H} from '../wire/layout.mjs';
import {isSegmentInstruction, runSegmentInstruction} from '../thread/segment-instructions.mjs';
import {illegalInstructionFault} from '../thread/illegal-instructions.mjs';
import {trapInstruction, trapFault} from '../thread/trap-instructions.mjs';
import {engineFlagPort} from './flags.mjs';
import {installFrame32} from './frame32.mjs';
import {Pages, CodeChanges, PAGE} from '../../engine/pages.mjs';
import {Looker} from '../../engine/look.mjs';
import {guestRowsV1} from '../entry/guest-rows.mjs';

const REPLY = 3204, GO = 1, STOP = 2, DIVIDE_ERROR = rip => ({signal: 8, code: 1, addressLow: rip % 4294967296 >>> 0, addressHigh: Math.floor(rip / 4294967296), vector: 0, error: 0});

/// What the kernel does for running threads: which space has which page table, who has to be told when code changes, how everybody is stopped.
class Spaces {
  constructor(kernel, layout, now, onFailure) {
    this.kernel = kernel; this.layout = layout; this.byId = new Map(); this.controls = new WeakMap(); this.states = new WeakMap(); this.onFailure = onFailure;
    this.place = threadBlockControls(chainRegionsV2(kernel.descriptor));
    const self = this;
    const newSpace = kernel.newSpace;
    kernel.newSpace = function(...args) { const space = newSpace.apply(this, args); if (typeof space !== 'number') self.byId.set(space.id, space); return space; };
    kernel.codeCoherence.install({now, onFailure, broker: {
      retire: (id, kind, from, to) => { if (kind !== 'metadata') self.codeChanged(id, from, to); return {status: 0, epoch: 0, ack: null}; },
      register: () => ({status: 0, epoch: 0, ack: null}), dropSpace: id => { self.byId.delete(id); }}});
    installChainDispatch(kernel, {quiesce: new QuiesceService({now}), epoch: () => 0, onFailure});
    const createThread = kernel.createThread;
    kernel.createThread = function(...args) { const task = createThread.apply(this, args); if (typeof task !== 'number') self.#adopt(task); return task; };
    const workers = kernel.taskService.workers, gone = workers.gone;
    workers.gone = function(index, serial, generation) {
      const lease = this.leases[index], task = lease && lease.serial === serial && lease.generation === generation ? lease.task : null, result = gone.call(this, index, serial, generation);
      if (result && task) self.#release(task);
      return result;
    };
  }
  #adopt(task) {
    const space = task.process.space, image = task.process.image, chain = this.kernel.chain; let state = this.states.get(space);
    if (!state) {
      state = {images: new Map(), pages: new Pages(space.memory, space.spaceBlock + this.layout.pages), changes: new CodeChanges(space.memory, space.spaceBlock + this.layout.changes, this.layout.control)};
      this.states.set(space, state); chain.attachSpace(space, image, {pages: state.pages});
    } else if (!chain.spaceState(space).images.has(image)) chain.attachImage(space, image, {pages: state.pages});
    state.images.set(image, (state.images.get(image) ?? 0) + 1);
    const control = this.place(task, space);
    chain.registerThread(task, control); this.controls.set(task, {control, space, image});
  }
  #release(task) {
    const home = this.controls.get(task); if (!home) return;
    home.control.publish(STATE.GONE); this.controls.delete(task); this.kernel.chain.unregisterThread(task);
    const images = this.states.get(home.space).images, left = images.get(home.image) - 1;
    if (left > 0) images.set(home.image, left); else { images.delete(home.image); this.kernel.chain.detachImage(home.space, home.image); }
  }
  controlOf(task) { return this.controls.get(task)?.control ?? null; }
  /// Bytes in [from, to) changed, or the mapping went away.
  codeChanged(id, from, to) {
    const space = this.byId.get(id), state = space && this.states.get(space); if (!state) return;
    let had = false; const a = Math.floor(from / 4096), b = Math.min(1048576, Math.ceil(to / 4096));
    for (let p = a; p < b; p++) if (state.pages.dropCode(p)) had = true;
    if (had) state.changes.add(a * 4096, b * 4096, -1, CTL.CODE);
  }
}

/// Files under /sys that every PC with Linux has and that programs look into: which processors there are, and how fast their clock runs. The rate is that of our
/// RDTSC, one tick a nanosecond: some libraries turn its ticks into time with it, and measure for seconds when the file is missing.
export const TICKS_KHZ = 1000000;
export function systemFiles(cpus, have = []) {
  const there = new Set(have.map(f => f.path)), out = [], cpu = '/sys/devices/system/cpu', all = cpus > 1 ? `0-${cpus - 1}` : '0', dir = path => { if (!there.has(path)) { there.add(path); out.push({path, type: 'dir', mode: 0o755}); } };
  const file = (path, data) => { if (!there.has(path)) out.push({path, type: 'file', mode: 0o444, data: data + '\n'}); };
  for (const p of ['/sys', '/sys/devices', '/sys/devices/system', cpu]) dir(p);
  for (const n of ['online', 'possible', 'present']) file(`${cpu}/${n}`, all);
  for (let n = 0; n < cpus; n++) {
    dir(`${cpu}/cpu${n}`); dir(`${cpu}/cpu${n}/cpufreq`);
    for (const f of ['cpuinfo_max_freq', 'cpuinfo_min_freq', 'scaling_cur_freq', 'scaling_max_freq', 'scaling_min_freq']) file(`${cpu}/cpu${n}/cpufreq/${f}`, TICKS_KHZ);
  }
  return out;
}
export async function runSession({descriptor, files = [], program, uid = 1000, gid = 1000, spawn, now, later, kernelOptions = {}, remote = null, onConsole = null, setup = null, fillRandom, timeoutMs = Infinity, onStarted = null}) {
  const failures = [], runners = new Set(), all = []; let finish; const finished = new Promise(resolve => { finish = resolve; });
  const fail = error => { failures.push(error); finish(); };
  let k, spaces;
  // remote: {readRange(name, offset, count, into) -> count, readWhole(name) -> bytes}: the files of the list that have a `remote` name and a size
  const ports = {...(remote ? {files: {...remote, onlyRemote: true}} : {}), entropy: {fill: fillRandom}, workers: {stop: () => 0, exitAdmission: null, updateExecMap: () => 0, spawn: spec => { later(() => startThread(spec)); return 0; }}};
  k = createChainKernel({descriptor, ports, uid, gid, files: [...systemFiles(kernelOptions.cpus ?? 4, files), ...files], flagPort: engineFlagPort, kernelOptions: {sharedSpace: false, nowMs: now, clockPage: true, clockKernelTime: true, ...kernelOptions}});
  const {kernel} = k; if (onConsole) kernel.ports.console = {write: (fd, bytes) => { onConsole(fd, bytes); return 0; }};
  const regions = chainRegionsV2(kernel.descriptor), layout = {pages: regions.accessTable.offset, changes: descriptor.process.offsets.invalidationLog, control: regions.control.offset};
  spaces = new Spaces(kernel, layout, now, fail);
  installFrame32(kernel.signals);
  setup?.(kernel);

  function startThread(spec) {
    const task = kernel.tasks.get(spec.tid);
    if (!task || task.dead) { kernel.workerGone(spec.cell, spec.serial, spec.generation); wake(); return; }
    const runner = {task, spec, stopped: false}; runners.add(runner); all.push(runner);
    const {descriptor: _, execMap: __, ...plain} = spec;
    runner.worker = spawn({...plain, cpuState: kernel.descriptor.cpuState, layout, clockPage: kernel.clockPage?.handle ?? null, timeOrigin: performance.timeOrigin}, {
      onEvent: event => { if (globalThis.process?.env?.EVENTS) console.error(JSON.stringify(event)); try { reply(task, event.number, serve(task, event)); } catch (error) { fail(error); reply(task, event.number, STOP); } },
      onError: error => { runner.error = error; fail(error); },
      onExit: stats => {
        if (!runners.delete(runner)) return;
        runner.stats = stats; kernel.workerGone(spec.cell, spec.serial, spec.generation); wake(); runner.task = null;
        if (runners.size === 0) later(() => { if (runners.size === 0 && (kernel.run.done || kernel.tasks.size === 0)) finish(); });
      }});
  }
  const reply = (task, number, what) => { const w = new Int32Array(task.process.space.memory.buffer.byteLength ? spaceOf(task).memory.buffer : 0), at = (task.cpu.base + REPLY) / 4; Atomics.store(w, at, number << 2 | what); Atomics.notify(w, at); };
  const spaceOf = task => spaces.controls.get(task)?.space ?? task.process.space;     // exec has already moved the process to its new space

  /// An event of a guest thread that sleeps until this has returned.
  function serve(task, event) {
    if (task.dead) return STOP;
    const {space, image} = task.process, memory = space.memory, bits = kernel.descriptor && task.cpu.view.getUint16(task.cpu.base + 962, true) === 0x23 ? 32 : 64;
    const rows = () => guestRowsV1(space, image), classify = (at, length, kind) => { const a = BigInt.asUintN(64, BigInt(at)), c = classifyGuestMemoryRangeV1(rows(), Number(a & 0xffffffffn), Number(a >> 32n), length, kind); return c.status === 0 ? null : c.fault; };
    const deliver = fault => { kernel.signals.deliverMemoryFaultV1(task, fault); return task.dead || kernel.run.done ? STOP : GO; };
    switch (event.kind) {
      case 'signal':
        kernel.signals.deliver(task, 0, 0, false, null, true);
        if (!task.dead) kernel.loop.owners[task.index].setHint(kernel.signals.hint(task));
        return task.dead || kernel.run.done ? STOP : GO;
      case 'stored': space.storeThrough?.(event.from, event.to - event.from); return GO;
      case 'read': case 'write': case 'execute': { const fault = classify(event.address, 1, event.kind); return fault ? deliver(fault) : GO; }
      case 'divide': return deliver(DIVIDE_ERROR(event.rip));
      case 'protection': return deliver({signal: 11, code: 128, addressLow: 0, addressHigh: 0, vector: 13, error: 0});
      case 'instruction': {
        let end = event.rip; while (end < event.rip + 15 && !classify(end, 1, 'execute')) end++;
        const bytes = new Uint8Array(memory.buffer).slice(event.rip, end);
        if (isSegmentInstruction(bytes, bits === 32)) {
          const guest = task.cpu.guest ?? task.cpu.mem;
          const outcome = runSegmentInstruction(task.cpu, bytes, {check: classify, read: (at, length) => new Uint8Array(memory.buffer).slice(Number(at), Number(at) + length),
            write: (at, data) => { const to = Number(at); if (guest.prepareWrite(to, data.length) < 0) throw new Error('a far call could not store'); new Uint8Array(memory.buffer).set(data, to); guest.written(to, data.length); }});
          return outcome.fault ? deliver(outcome.fault) : GO;
        }
        const trap = trapInstruction(bytes, bits === 32);
        if (trap) { const {next, record} = trapFault(trap, event.rip); if (next !== event.rip) task.cpu.setRip(next % 4294967296 >>> 0, Math.floor(next / 4294967296)); return deliver(record); }
        kernel.emit({type: 'illegal-instruction', tid: task.tid, rip: event.rip, bytes: [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')});
        return deliver(illegalInstructionFault(event.rip));
      }
    }
    throw new TypeError('unknown event ' + event.kind);
  }

  // The kernel's loop: one turn per ring of the doorbell, and one every few milliseconds for the timers.
  const words = kernel.view.words, wake = () => { Atomics.add(words, H.doorbell, 1); Atomics.notify(words, H.doorbell, Infinity); };
  let serving = true, waiting = null, turned = now(), before = -1; const looker = new Looker(0.03);
  const loop = (async () => {
    while (serving) {
      const seen = Atomics.load(words, H.doorbell);
      kernel.pump();
      if (kernel.signals.signalled?.size) {
        for (const {task} of runners) if (task && !task.dead && kernel.signals.hint(task)) spaces.controlOf(task)?.post(CTL.SIGNAL);
        for (const record of kernel.signals.signalled) if (!(record.pending[0] | record.pending[1]) || record.dead) kernel.signals.signalled.delete(record);
      }
      for (const runner of runners) if (!runner.stopped && (runner.task.dead || kernel.run.done)) { runner.stopped = true; spaces.controlOf(runner.task)?.post(CTL.STOP); }
      // The next call mostly comes within microseconds. So as long as calls come, this goes round without the browser's event loop, which gets its turn every millisecond.
      const rang = seen !== before; before = seen;
      if (now() - turned < 1 && (Atomics.load(words, H.doorbell) !== seen || rang && looker.changed(words, H.doorbell, seen))) continue;
      turned = now();
      if (Atomics.load(words, H.doorbell) !== seen) { await new Promise(later); turned = now(); continue; }
      const due = (kernel.loop?.timers?.nextDeadline?.() ?? Infinity) / 1e6 - kernel.loop.now() / 1e6, ms = Math.max(0, Math.min(2, due)), at = turned + ms;      // when the next sleeper wants to be woken
      if (ms === 0) { await new Promise(later); turned = now(); continue; }
      if (!waiting || waiting.at > at + 0.1) { const w = Atomics.waitAsync(words, H.doorbell, seen, ms); if (!w.async) { await new Promise(later); continue; } const mine = waiting = {at, over: w.value.then(() => { if (waiting === mine) waiting = null; })}; }
      await Promise.race([waiting.over, new Promise(resolve => setTimeout(resolve, 2))]); turned = now();
    }
  })().catch(fail);

  const started = kernel.startProcess(program), booted = typeof started === 'number' ? started : kernel.finishBoot();
  if (booted < 0) { serving = false; wake(); await loop; throw Object.assign(new Error('the program did not start: ' + booted), {errno: booted}); }
  onStarted?.({kernel, wake, spaces});
  let timer = null, timedOut = false; if (timeoutMs !== Infinity) timer = setTimeout(() => { timedOut = true; finish(); }, timeoutMs);
  await finished; clearTimeout(timer);
  serving = false; wake(); await loop;
  for (const runner of runners) runner.worker?.terminate?.();
  k.observer.close();
  return {status: k.events.filter(e => e.type === 'processExited').map(e => e.status), console: k.console, events: k.events, failures, timedOut, kernel, threads: all.map(r => r.stats ?? null)};
}
