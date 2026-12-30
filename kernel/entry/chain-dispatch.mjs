// How changes of the memory map wait for the other threads. ("Chain" in these files: compiled pieces that call one another without going back
// to JavaScript, so that a thread has to be asked to stop.) It joins the MmGate and the QUIESCE service to the kernel's dispatch.
// Opt-in: a HostKernel without `installChainDispatch` is untouched (no file of the kernel is edited; this module wraps `kernel.dispatch` on the instance,
// the way installCodeContentCheck wraps its hooks).
// A mapping call that can lower a guest right (munmap, mprotect, MAP_FIXED mmap, mremap, brk, shmdt) enters the space's MmGate as the WRITER BEFORE its
// handler runs (a synchronous wrapper cannot wait). Order of a decrease in this wiring:
//   gate (waits for the readers in flight; admits no new reader) -> QUIESCE every other thread of the space and wait for the acknowledgements ->
//   the handler: phase 1, data action, phase 2 (the updater inside the executable-map wrapper) -> release QUIESCE (atomic AND) -> release the gate -> reply.
// The quiesce wait is a HELD REQUEST: the request is parked (task.nonInterruptible set by the gate), the kernel actor keeps serving, and the reply is
// completed through `loop.wake` with the stored result after the handler ran ONCE. Nothing here blocks: the handler never runs before the acknowledgements.
// QUIESCE is posted BEFORE phase 1: every other thread is parked or outside compiled code before the table is lowered, so no store that passed
// its check can land after the data action.
// Every other memory-map operation, thread creation and exit parks in FIFO order behind a pending decrease (`admit`).
// The updater hooks are a contract guard: a mapping call that reaches phase 1 in a space with other live threads without the dispatch layer having entered
// the gate and completed the QUIESCE is refused (GATE_NOT_ENTERED, QUIESCE_NOT_HELD) after phase 2 restored f of the actual state: fail closed.
// `epoch(space)` gives the code epoch the acknowledgements of that space must carry.
// NOT here (stated, open): external teardown that is not a syscall of the space is refused by that guard when other threads are live, it is not yet
// taken over; the descriptor placement of the control block.
import {MmGate} from '../services/mm/mm-gate.mjs';
import {GuestAccessTable} from '../services/mm/guest-access-table.mjs';
import {createPermissionUpdater} from '../services/mm/permission-updater.mjs';
import {installPermissionUpdater} from '../services/mm/exec-publication.mjs';
import {PermissionUpdaterSet} from '../services/mm/permission-updater-set.mjs';
import {QuiesceError} from '../services/mm/quiesce-service.mjs';
import {ringDoorbell} from '../wire/ring.mjs';
import {CONTROL} from '../wire/control.mjs';
import {MAP} from '../abi/consts.mjs';
import {SYSCALLS} from '../abi/syscalls.mjs';

export class ChainDispatchError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'ChainDispatchError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
    Object.assign(this, detail);
  }
}
// The numbers come from the kernel's own table (abi/syscalls.mjs), looked up by name: one source of truth, and a missing name is a load-time error.
const numberOf = name => {
  const row = SYSCALLS.find(candidate => candidate.name === name);
  if (!row) throw new TypeError('syscall ' + name + ' is not in the kernel table');
  return row.nr;
};
export const SYS = Object.freeze(Object.fromEntries([['MMAP', 'mmap'], ['MPROTECT', 'mprotect'], ['MUNMAP', 'munmap'], ['BRK', 'brk'], ['MREMAP', 'mremap'],
  ['SHMAT', 'shmat'], ['SHMDT', 'shmdt'], ['CLONE', 'clone'], ['FORK', 'fork'], ['VFORK', 'vfork'], ['EXIT', 'exit'], ['EXIT_GROUP', 'exit_group'], ['CLONE3', 'clone3']]
  .map(([key, name]) => [key, numberOf(name)])));
const ADMIT = new Set([SYS.SHMAT, SYS.CLONE, SYS.FORK, SYS.VFORK, SYS.EXIT, SYS.EXIT_GROUP, SYS.CLONE3]);

// 'decrease' (the writer), 'admit' (waits behind a pending decrease, holds nothing) or null (not a memory-map call of the space).
export function classifyMapping(call, process, holdsShared = null) {   // holdsShared
  switch (call.number) {
    case SYS.MUNMAP: case SYS.MPROTECT: case SYS.MREMAP: case SYS.SHMDT: return 'decrease';
    case SYS.MMAP: return call.u32(3) & MAP.FIXED || process.space?.va || (call.u32(3) & 1) && !(call.u32(3) & 0x20) ? 'decrease' : 'admit';   // + a shared file mapping
    case SYS.FORK: case SYS.VFORK: case SYS.CLONE: case SYS.CLONE3:   // a new address space with this one's shared mappings
      if (call.number === SYS.CLONE && call.u32(0) & 0x100) return 'admit';
      return holdsShared?.(process) ? 'decrease' : 'admit';   // a translated space's mmap may move chunks
    case SYS.BRK: {
      const address = call.u32(0);
      return process.space?.va || address && process.brk !== undefined && address < process.brk ? 'decrease' : 'admit';   // as mmap
    }
    default: return ADMIT.has(call.number) ? 'admit' : null;
  }
}

let spaceOrder = 0;
export class ChainDispatch {
  #kernel; #quiesce; #epoch; #onFailure; #pages;
  #spaces = new WeakMap();       // AddressSpace -> state
  #controls = new Map();         // task -> ChainControl
  constructor(kernel, {quiesce, epoch = () => 0, onFailure = null, pages = 1048576} = {}) {
    if (kernel.chain) throw new TypeError('chain dispatch already installed');
    if (!quiesce || typeof quiesce.begin !== 'function') throw new TypeError('quiesce service required');
    this.#kernel = kernel; this.#quiesce = quiesce; this.#epoch = epoch; this.#onFailure = onFailure; this.#pages = pages;
    this.ready = [];             // continuations resumed by the gate or by a completed QUIESCE, run by the loop source in FIFO order
    this.waiting = new Set();    // decrease requests waiting for acknowledgements
    this.stats = {decreases: 0, admits: 0, parks: 0, quiesceWaits: 0, guardRefusals: 0, completions: 0, handlerErrors: 0, stalls: 0};
    this.original = kernel.dispatch;
  }
  install() {
    const kernel = this.#kernel, self = this;
    kernel.dispatch = function(call) {return self.#dispatch(this, call);};
    kernel.loop.addSource({pump: () => this.#pump()});
    kernel.chain = this;
    if (kernel.coherence) kernel.coherence.dispatchInstalled = true;   // transitions need a gate from now on
    if (kernel.coherence) kernel.coherence.chain = this;   // the coherence service's jobs
    return this;
  }
  uninstall() {this.#kernel.dispatch = this.original; this.#kernel.chain = null;}
  // a kernel invariant defect met inside a mapping call (the table writer's I7) ends the run visibly; the other handler errors propagate as before.
  #invariant(error) {
    if (error?.failurePhase === 'KERNEL_INVARIANT') this.#onFailure?.(error);
  }
  #admitted(kernel, call) {
    try {
      return this.original.call(kernel, call);
    } catch (error) {
      this.#invariant(error);
      throw error;
    }
  }
  #fail(error) {
    this.stats.guardRefusals++;
    this.#onFailure?.(error);
    throw error;
  }
  liveTasks(space) {return [...this.#kernel.tasks.values()].filter(task => !task.dead && task.process.space === space);}
  #othersOf(space, task) {
    return this.liveTasks(space).filter(other => other !== task).map(other => {
      const control = this.#controls.get(other);
      if (!control) this.#fail(new ChainDispatchError('THREAD_UNREGISTERED', 'a live thread of the space has no control block', {tid: other.tid}));
      return {id: other.tid, control};
    });
  }
  registerThread(task, control) {
    if (this.#controls.has(task)) throw new ChainDispatchError('THREAD_REGISTERED', 'thread already registered');
    this.#controls.set(task, control);
  }
  unregisterThread(task) {this.#controls.delete(task);}
  spaceState(space) {return this.#spaces.get(space);}
  gateFor(space) {return this.#spaces.get(space)?.gate;}

  // a kernel job holding the decrease gates of several spaces at once. Gates are entered in
  // space order, so two jobs never wait on each other in a cycle, and a single-space decrease never waits for a second gate. Every live thread of each
  // space is quiesced, `action(heldSpaces)` runs, and the gates are released in reverse order. The job starts from the ready queue, never
  // inside the caller's handler. It is abandoned (no action) when a live thread has no control block yet.
  runGated(spaces, action) {
    const states = [...new Set(spaces)].map(space => this.#spaces.get(space)).filter(Boolean).sort((a, b) => a.order - b.order);
    const job = {requests: [], at: 0, waits: 0};
    this.stats.jobs = (this.stats.jobs ?? 0) + 1;
    const release = () => {
      for (let k = job.requests.length - 1; k >= 0; k--) {
        const [state, request] = job.requests[k];
        if (request.quiesce) {this.#quiesce.release(request.quiesce); request.quiesce = null;}
        this.waiting.delete(request);
        if (state.active === request) state.active = null;
        state.gate.releaseDecrease(request);
      }
    };
    const finish = () => {
      try {action(new Set(states.map(state => state.space)));}
      catch (error) {this.stats.handlerErrors++; this.#invariant(error); this.#onFailure?.(error);}
      finally {release();}
    };
    const quiesceAll = () => {
      for (const [state] of job.requests) {
        if (this.liveTasks(state.space).some(task => !this.#controls.has(task))) {this.stats.jobsAbandoned = (this.stats.jobsAbandoned ?? 0) + 1; release(); return;}
      }
      for (const [state, request] of job.requests) {
        state.active = request;
        const others = this.liveTasks(state.space).map(task => ({id: task.tid, control: this.#controls.get(task)}));
        if (!others.length) continue;
        request.quiesce = this.#quiesce.begin(others, this.#epoch(state.space));
        if (!this.#quiesce.poll(request.quiesce).done) {
          job.waits++; this.stats.quiesceWaits++; this.waiting.add(request);
          request.go = () => {if (--job.waits === 0) finish();};
        }
      }
      if (job.waits === 0) finish();
    };
    const next = () => {
      while (job.at < states.length) {
        const state = states[job.at++], request = {task: null, index: -1, kind: 'cohere-job'};
        job.requests.push([state, request]);
        if (state.gate.enterDecrease(request) === 'parked') {this.stats.parks++; request.go = next; return;}
      }
      quiesceAll();
    };
    this.ready.push({go: next}); ringDoorbell(this.#kernel.view.words);
  }
  // The updater hooks are the contract guard (see the header); they do not wait.
  #hooks(state) {
    const quiesce = this.#quiesce;
    return {
      beforePhase1: () => {
        state.counters.before++;
        if (this.liveTasks(state.space).length <= 1) return undefined;
        const active = state.active;
        if (!active || !active.quiesce || state.gate.state !== 'DECREASE_PENDING') this.#fail(new ChainDispatchError('GATE_NOT_ENTERED', 'a decrease reached phase 1 without the gate and the QUIESCE'));
        if (!quiesce.poll(active.quiesce).done) this.#fail(new ChainDispatchError('QUIESCE_INCOMPLETE', 'phase 1 before every acknowledgement'));
        return undefined;
      },
      afterPhase1: () => {
        state.counters.after1++;
        if (state.active?.quiesce) {
          try {quiesce.assertHeld(state.active.quiesce);} catch (error) {this.#fail(error);}
        }
        return undefined;
      },
      afterPhase2: () => {state.counters.after2++; return undefined;}
    };
  }
  // A space starts with its first image; `attachImage` adds a further one. `state.image`,
  // `state.table` and `state.shared` name the FIRST image still attached (the single-image shape); `state.images` holds every attached image.
  attachSpace(space, image, options = {}) {
    if (this.#spaces.has(space)) throw new TypeError('space already attached');
    const state = {space, images: new Map(), active: null, counters: {before: 0, after1: 0, after2: 0}, updater: new PermissionUpdaterSet()};
    state.order = ++spaceOrder;   // the order jobs enter gates in
    for (const key of ['image', 'table', 'shared']) Object.defineProperty(state, key, {get: () => state.images.values().next().value?.[key]});
    state.gate = new MmGate({resume: request => {this.ready.push(request); ringDoorbell(this.#kernel.view.words);}});
    installPermissionUpdater(space, state.updater);
    this.#spaces.set(space, state);
    try {
      this.attachImage(space, image, options);
    } catch (error) {
      this.#spaces.delete(space);
      throw error;
    }
    return state;
  }
  // The table of one image is f(space, image); it is built from the space as it is now and kept by that image's own two-phase updater from here on.
  attachImage(space, image, {table = new GuestAccessTable({pages: this.#pages}), pages: shared = null} = {}) {
    const state = this.#spaces.get(space);
    if (!state) throw new TypeError('space not attached');
    if (state.images.has(image)) throw new TypeError('image already attached');
    const updater = createPermissionUpdater({table, published: shared, image, hooks: this.#hooks(state)});
    updater.sync(space);
    state.updater.add(image, updater);
    const entry = {image, table, shared, updater};
    state.images.set(image, entry);
    return entry;
  }
  // After the image's last Worker is gone nobody reads its table: the member leaves the space's updater set (no mapping call is in flight when a receipt is handled).
  detachImage(space, image) {
    const state = this.#spaces.get(space);
    if (!state || !state.images.has(image)) return false;
    state.updater.remove(image);
    return state.images.delete(image);
  }
  imageState(space, image) {return this.#spaces.get(space)?.images.get(image) ?? null;}

  // The loop's call object, set as HostKernel.resume() sets it (the arguments are still in the request cell: the Worker waits for the reply).
  #rebuild(request) {
    const kernel = this.#kernel, call = kernel.loop.call;
    call.index = request.index;
    call.base = kernel.loop.owners[request.index].base;
    call.number = kernel.view.words[call.base + 2] >>> 0;
    call.serial = request.serial;
    call.sequence = request.sequence;
    call.task = request.task;
    return call;
  }
  #settle(request, result) {
    this.stats.completions++;
    if (result !== CONTROL.PARKED) this.#kernel.loop.wake(request.index, request.serial, request.sequence, result);
  }
  // Runs the handler ONCE and releases what the request holds, also when the handler throws.
  #runHandler(state, request, call) {
    const va = request.exclusive ? state.space.va : null;                // chunk moves only inside a decrease
    try {
      state.active = request;
      if (va) va.mayMove = true;
      if (request.exclusive && this.#kernel.coherence) this.#kernel.coherence.gatedSpace = state.space;
      return this.original.call(this.#kernel, call);
    } catch (error) {
      this.stats.handlerErrors++;
      this.#invariant(error);
      throw error;
    } finally {
      if (va) va.mayMove = false;
      if (request.exclusive && this.#kernel.coherence) this.#kernel.coherence.gatedSpace = null;
      state.active = null;
      if (request.quiesce) {this.#quiesce.release(request.quiesce); request.quiesce = null; this.waiting.delete(request);}
      if (request.exclusive) state.gate.releaseDecrease(request);
    }
  }
  // The writer holds the gate: post QUIESCE to every other thread; the handler waits for the acknowledgements.
  #startDecrease(state, request, call) {
    try {
      const others = this.#othersOf(state.space, request.task);
      if (others.length) {
        request.quiesce = this.#quiesce.begin(others, this.#epoch(state.space));
        state.active = request;
        if (!this.#quiesce.poll(request.quiesce).done) {
          this.stats.quiesceWaits++;
          this.waiting.add(request);
          request.go = () => this.#settle(request, this.#runHandler(state, request, this.#rebuild(request)));
          return CONTROL.PARKED;
        }
      }
    } catch (error) {
      state.active = null;
      if (request.quiesce) {this.#quiesce.release(request.quiesce); request.quiesce = null;}
      this.waiting.delete(request);
      state.gate.releaseDecrease(request);
      throw error;
    }
    return this.#runHandler(state, request, call);
  }
  #dispatch(kernel, call) {
    const task = kernel.bySlot[call.index];
    if (!task || task.dead) return this.original.call(kernel, call);
    const state = this.spaceState(task.process.space);
    const kind = state ? classifyMapping(call, task.process, p => this.#kernel.coherence?.holdsShared?.(p) ?? false) : null;
    if (!kind) return this.original.call(kernel, call);
    const request = {task, index: call.index, serial: call.serial, sequence: call.sequence, number: call.number, kind};
    if (kind === 'admit') {
      this.stats.admits++;
      if (state.gate.admit(request) === 'run') return this.#admitted(kernel, call);
      this.stats.parks++;
      request.go = () => this.#settle(request, this.#admitted(kernel, this.#rebuild(request)));
      return CONTROL.PARKED;
    }
    this.stats.decreases++;
    request.exclusive = true;
    if (state.gate.enterDecrease(request) === 'parked') {
      this.stats.parks++;
      request.go = () => this.#settle(request, this.#startDecrease(state, request, this.#rebuild(request)));
      return CONTROL.PARKED;
    }
    return this.#startDecrease(state, request, call);
  }
  // The loop source: acknowledgements are polled, resumed requests run in FIFO order (never inside the gate's release).
  #pump() {
    // The acknowledgement deadline of the code-coherence choke point is enforced from this source, on the kernel's own turn.
    this.#kernel.codeCoherence?.poll?.();
    for (const request of [...this.waiting]) {
      const progress = this.#quiesce.poll(request.quiesce);
      if (progress.stalled) this.stats.stalls++;
      if (progress.done) {this.waiting.delete(request); this.ready.push(request);}
    }
    while (this.ready.length) {
      const request = this.ready.shift();
      if (request.go) request.go(); else request.resume?.();
    }
  }
}
export function installChainDispatch(kernel, options) {return new ChainDispatch(kernel, options).install();}
