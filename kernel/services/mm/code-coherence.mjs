// the choke point on the code registry's port.
// The code registry reaches the translator service through exactly six port methods (mapCode, unmapCode, mapMeta, notifyWrite,
// patchCode, dropSpace). CodeCoherence is the registry's only port: host-kernel.mjs builds each registry on `portFor(space.id)`.
//  - Chain mode off (no broker installed, the default): `portFor` returns the real port object itself (or undefined, which gives the
//    registry its own default `{}` as before), so the kernel behaves exactly as before, including the hooks that suites assign onto
//    `registry.port`. A forwarding wrapper was tried first and lost three existing passes for exactly that reason.
//  - Chain mode on (`install`): no call reaches the real port from here. Each change of registered code becomes one call of the
//    broker, made synchronously inside the registry's own call, in the order the registry runs it:
//      retire(space, kind, lo, hi, view[, detail]) -> {status, epoch, ack}      (`detail` is optional, see below)
//      register(space, ranges, metadata)           -> {status, epoch, ack}      (fork: copyOwner replays the child's ranges)
//      dropSpace(space)                                                          (space teardown)
//    The unit of a retire is a registry range, not an event: a write that spans two ranges is two retires, each with the exact
//    sub-range and a detached copy of the post-write bytes. The view is read-only in effect: it is a copy that nothing else holds, so
//    whatever the broker does with it cannot change the registry or the guest memory.
//  - Mapping operations keep the order (the retire happens at the registry mutation; the exec-map commit follows in the
//    wrapper's finally); notified writes and DONTNEED keep commit-then-retire. This module only never defers or reorders a call.
//  - A broker that throws: `status` is always 0 and every misuse is a thrown error (`BROKER_CONTRACT`, `BROKER_REENTRANT`, a typed installer failure), so ANY exception
//    of a broker call, or an answer that breaks the contract, ends the run visibly: the failure goes through `onFailure` once (the first stays), every later port call but dropSpace
//    rethrows it, and the original exception continues to the caller. Nothing is swallowed and nothing is turned into a status.
//  - Acknowledgements: the broker's `ack` is tracked per space and never awaited; a rejection, or no settlement within the
//    deadline (polled with the injected clock), raises RETIRE_ACK_FAILED from the acknowledgement path through `onFailure`, and every
//    later port call but dropSpace rethrows it (the precedent is code-content-guard.mjs). A rejection that settles AFTER its space was dropped (or after the deadline
//    removed the entry) is a failure too, reason REJECTED_LATE (stats.lateRejected); a late resolution stays benign (stats.lateAcks).
// `detail`: the registry hands the port things that the five arguments cannot carry: the image hint of a code registration
// ({hint}) and the metadata kind and image geometry of a metadata map ({op, metaKind, imageBase, imageSize}). They travel as a sixth
// argument for kinds `code` and `metadata` only; absent otherwise.
import {ValidityTags} from './validity-tags.mjs';

export const RETIRE_ACK_DEADLINE_MS = 10000;
export const KIND = Object.freeze({CODE: 'code', UNMAP: 'unmap', WRITE: 'write', DONTNEED: 'dontneed', METADATA: 'metadata'});
const KINDS = new Set(Object.values(KIND));
const WITH_VIEW = new Set([KIND.CODE, KIND.WRITE, KIND.DONTNEED]);
export const PORT_METHODS = Object.freeze(['mapCode', 'unmapCode', 'mapMeta', 'notifyWrite', 'patchCode', 'dropSpace']);
const BROKER_METHODS = Object.freeze(['retire', 'register', 'dropSpace']);

// A broker or caller that breaks the contract: a host-wire error that ends the run, like CodePublicationError.
export class CodeCoherenceError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'CodeCoherenceError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
    Object.assign(this, detail);
  }
}

export class RetireAckFailedError extends CodeCoherenceError {
  constructor(entry, reason, cause) {
    super('RETIRE_ACK_FAILED', 'the service acknowledgement of a retire failed (' + reason + ')',
      {space: entry.space, kind: entry.kind, lo: entry.lo, hi: entry.hi, epoch: entry.epoch, reason});
    this.name = 'RetireAckFailedError';
    if (cause !== undefined) this.cause = cause;
  }
}

// The run-ending surface used by the code-content guard (code-content-guard.mjs:33-37): the failure event, the lifecycle port, no later normal exit.
export function endRunWithFailure(kernel, error) {
  const event = {code: 127, failurePhase: 'KERNEL_INVARIANT', failureCode: error.code, space: error.space, kind: error.kind,
    lo: error.lo, hi: error.hi, epoch: error.epoch, reason: error.reason};
  kernel.emit({type: 'failure', ...event});
  kernel.ports.lifecycle?.failure?.(event);
  kernel.run.done = true;
}

const violation = message => new CodeCoherenceError('CODE_COHERENCE_CONTRACT', message);
// The failure a broker exception becomes: the broker's own typed error when it already is a CodeCoherenceError, else an error that carries the broker's code (BROKER_CONTRACT,
// BROKER_REENTRANT, ...) or BROKER_EXCEPTION, the call it came from and the original as `cause`.
function brokerFailure(error, space, kind, lo, hi) {
  if (error instanceof CodeCoherenceError) return error;
  const code = typeof error?.code === 'string' ? error.code : 'BROKER_EXCEPTION';
  return new CodeCoherenceError(code, 'the broker threw during ' + kind + ': ' + String(error?.message ?? error), {space, kind, lo, hi, cause: error});
}
const detach = bytes => new Uint8Array(bytes);

class SpaceState {
  constructor(id) {
    this.id = id;
    this.port = null;
    this.epoch = 0;
    this.dropped = false;
    this.attached = false;
    this.context = null;
    this.scope = null;
    this.pending = null;
    this.acks = new Map();
    this.tags = null;
  }
}

export class CodeCoherence {
  #real;
  #onFailure;
  #broker = null;
  #now = null;
  #deadline = RETIRE_ACK_DEADLINE_MS;
  #spaces = new Map();
  #failure = null;
  #issued = false;
  #ackId = 0;
  stats = {retires: 0, registers: 0, drops: 0, byKind: {code: 0, unmap: 0, write: 0, dontneed: 0, metadata: 0},
    acksSettled: 0, acksRejected: 0, acksTimedOut: 0, lateAcks: 0, lateRejected: 0, afterDrop: 0, failures: 0};
  // real: () => the real translator port (read when a space is created, as host-kernel.mjs read ports.translator before).
  constructor({real = () => undefined, onFailure = null} = {}) {
    if (typeof real !== 'function') throw new TypeError('real port getter required');
    this.#real = real;
    this.#onFailure = onFailure;
  }
  get active() {return this.#broker !== null;}
  // the retire-acknowledgement deadline in force (the default until a broker is installed with another one), for the result document.
  get ackDeadlineMs() {return this.#deadline;}
  failure() {return this.#failure;}
  // Chain mode on. Only before the first port is issued: a registry built earlier would have registered code the broker never saw.
  install({broker, now, ackDeadlineMs = RETIRE_ACK_DEADLINE_MS, onFailure = this.#onFailure}) {
    if (this.#broker) throw new TypeError('code coherence broker already installed');
    if (this.#issued) throw new TypeError('code coherence broker must be installed before the first space');
    for (const name of BROKER_METHODS) if (typeof broker?.[name] !== 'function') throw new TypeError('broker.' + name + ' required');
    if (typeof now !== 'function') throw new TypeError('a clock is required');
    if (!Number.isSafeInteger(ackDeadlineMs) || ackDeadlineMs <= 0) throw new RangeError('acknowledgement deadline must be a positive integer of milliseconds');
    this.#broker = broker;
    this.#now = now;
    this.#deadline = ackDeadlineMs;
    this.#onFailure = onFailure;
    return this;
  }
  // The registry's port for one space (host-kernel.mjs: `port: this.codeCoherence.portFor(space.id)`).
  portFor(spaceId) {
    if (!Number.isSafeInteger(spaceId) || spaceId < 0) throw new TypeError('space id required');
    this.#issued = true;
    if (!this.#broker) return this.#real();
    let state = this.#spaces.get(spaceId);
    if (!state) this.#spaces.set(spaceId, state = new SpaceState(spaceId));
    return state.port ??= this.#brokerPort(state);
  }
  #brokerPort(state) {
    const id = state.id;
    const own = (name, space) => {
      if (space !== id) throw violation(name + ' for space ' + space + ' on the port of space ' + id);
    };
    return Object.freeze({
      mapCode: (space, start, length, hint, bytes) => {own('mapCode', space);return this.#mapCode(state, start, length, hint, bytes);},
      unmapCode: (space, start, length) => {own('unmapCode', space);return this.#unmapCode(state, start, length);},
      mapMeta: (space, kind, base, bytes, imageBase, imageSize) => {
        own('mapMeta', space);return this.#mapMeta(state, kind, base, bytes, imageBase, imageSize);
      },
      notifyWrite: (lo, hi) => {own('notifyWrite', id);this.#notifyWrite(state, lo, hi);},
      patchCode: (space, lo, bytes) => {own('patchCode', space);this.#patchCode(state, lo, bytes);},
      dropSpace: space => {own('dropSpace', space);this.#dropSpace(state);}
    });
  }
  // Installs the context markers the port cannot see: DONTNEED, the metadata unmap and the fork replay reach the port through the
  // same methods as their code counterparts. Chain mode off: nothing is wrapped.
  attach(space) {
    if (!this.#broker) return space;
    const registry = space.registry, state = this.#spaces.get(registry?.space);
    if (!state || registry.port !== state.port) throw new TypeError('the registry is not on a port issued by this code coherence');
    if (state.attached) throw new TypeError('space already attached');
    state.attached = true;
    const around = (target, name, enter) => {
      const original = target[name];
      target[name] = function(...args) {return enter(() => original.apply(this, args));};
    };
    around(space, 'advise', run => this.#withContext(state, KIND.DONTNEED, run));
    around(registry, 'retireMetadata', run => this.#withContext(state, KIND.METADATA, run));
    around(registry, 'copyOwner', run => this.#replay(state, run));
    return space;
  }
  #withContext(state, context, run) {
    const previous = state.context;
    state.context = context;
    try {return run();} finally {state.context = previous;}
  }
  #replay(state, run) {
    if (state.scope) throw violation('nested fork replay');
    const scope = {code: [], metadata: []};
    state.scope = scope;
    let result;
    try {result = run();} finally {state.scope = null;}
    // A replay that failed registered nothing; the caller drops the child space (host-kernel.mjs forkSpace).
    if (result !== 0) return result;
    this.#check();
    const answer = this.#viaBroker(state, 'register', 0, 0, () => this.#accept(state, 'register', this.#broker.register(state.id, scope.code, scope.metadata), 0, 0));
    this.stats.registers++;
    // The same mapping of a port status as the registry's own (code-registry.mjs:26-27): positive or not an integer is -5.
    return answer.status === 0 ? 0 : Number.isInteger(answer.status) && answer.status < 0 ? answer.status : -5;
  }
  #check() {if (this.#failure) throw this.#failure;}
  #mapCode(state, start, length, hint, bytes) {
    if (state.dropped) throw violation('mapCode after dropSpace');
    this.#check();
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) throw violation('mapCode bytes do not match the length');
    if (state.scope) {
      state.scope.code.push(Object.freeze({start, end: start + length, hint, view: detach(bytes)}));
      return 0;
    }
    return this.retireCode(state.id, KIND.CODE, start, start + length, bytes, Object.freeze({hint})).status;
  }
  #unmapCode(state, start, length) {
    if (state.dropped) {this.stats.afterDrop++;return 0;}
    this.#check();
    if (state.scope) throw violation('unmapCode inside a fork replay');
    const kind = state.context === KIND.METADATA ? KIND.METADATA : KIND.UNMAP;
    return this.retireCode(state.id, kind, start, start + length, null, kind === KIND.METADATA ? Object.freeze({op: 'unmap'}) : undefined).status;
  }
  #mapMeta(state, metaKind, base, bytes, imageBase, imageSize) {
    if (state.dropped) throw violation('mapMeta after dropSpace');
    this.#check();
    if (!(bytes instanceof Uint8Array)) throw violation('mapMeta bytes required');
    if (state.scope) {
      state.scope.metadata.push(Object.freeze({kind: metaKind, base, imageBase, imageSize, view: detach(bytes)}));
      return 0;
    }
    return this.retireCode(state.id, KIND.METADATA, base, base + bytes.length, bytes,
      Object.freeze({op: 'map', metaKind, imageBase, imageSize})).status;
  }
  // The registry calls notifyWrite(lo, hi) and then patchCode(space, lo, bytes) for one intersecting range; together they are one retire.
  #notifyWrite(state, lo, hi) {
    if (state.dropped) {this.stats.afterDrop++;return;}
    this.#check();
    if (state.pending) throw violation('notifyWrite while the previous write is not patched');
    state.pending = {lo, hi};
  }
  #patchCode(state, lo, bytes) {
    if (state.dropped) {this.stats.afterDrop++;return;}
    this.#check();
    const pending = state.pending;
    state.pending = null;
    if (!pending || pending.lo !== lo || !(bytes instanceof Uint8Array) || pending.hi !== lo + bytes.length) {
      throw violation('patchCode does not match the notified range');
    }
    const kind = state.context === KIND.DONTNEED ? KIND.DONTNEED : KIND.WRITE;
    const answer = this.retireCode(state.id, kind, lo, pending.hi, bytes);
    // The registry ignores the return value of a write's port calls and the bytes are already in its copy: a refusal cannot be reported as a status.
    if (answer.status !== 0) {
      throw new CodeCoherenceError('RETIRE_REFUSED', 'the broker refused a ' + kind + ' retire', {space: state.id, kind, lo, hi: pending.hi, status: answer.status});
    }
  }
  #dropSpace(state) {
    if (state.dropped) return;
    state.dropped = true;
    this.stats.drops++;
    try {
      this.#viaBroker(state, 'dropSpace', 0, 0, () => this.#broker.dropSpace(state.id));
    } finally {
      state.acks.clear();
      state.pending = null;
      state.scope = null;
      state.tags?.close();
    }
  }
  // The internal retire (AddressSpace.retire already exists, so the coherence call is not called retire in code or tests).
  retireCode(spaceId, kind, lo, hi, view = null, detail = undefined) {
    const state = this.#spaces.get(spaceId);
    if (!this.#broker || !state) throw new TypeError('no code coherence for space ' + spaceId);
    if (state.dropped) throw violation('retire after dropSpace');
    this.#check();
    if (!KINDS.has(kind)) throw new TypeError('unknown retire kind ' + kind);
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo < 0 || hi < lo) throw new RangeError('retire range');
    let carried;
    if (WITH_VIEW.has(kind)) {
      if (!(view instanceof Uint8Array) || view.length !== hi - lo) throw violation(kind + ' retire needs the bytes of exactly its range');
      carried = detach(view);
    } else if (kind === KIND.UNMAP) {
      if (view !== null && view !== undefined) throw violation('an unmap retire carries no bytes');
    } else if (view !== null && view !== undefined) {
      carried = detach(view);
    }
    const answer = this.#viaBroker(state, kind, lo, hi, () => this.#accept(state, kind, this.#broker.retire(state.id, kind, lo, hi, carried, detail), lo, hi));
    this.stats.retires++;
    this.stats.byKind[kind]++;
    return answer;
  }
  // One broker call and the check of its answer. An exception of either ends the run visibly and goes on to the caller unchanged.
  #viaBroker(state, kind, lo, hi, call) {
    try {
      return call();
    } catch (error) {
      this.#fail(brokerFailure(error, state.id, kind, lo, hi));
      throw error;
    }
  }
  // Validates a broker answer. status < 0 is a typed refusal: nothing else is read. status 0 needs a valid, non-decreasing epoch.
  // A status that is positive or not an integer is returned unchanged for the registry to map to -5.
  #accept(state, kind, result, lo, hi) {
    if (typeof result !== 'object' || result === null) throw violation('the broker answered ' + kind + ' with a non-object');
    const status = result.status === undefined ? 0 : result.status;
    if (typeof status !== 'number') throw violation('the broker status is not a number');
    if (status !== 0) return Object.freeze({status, epoch: state.epoch, ack: null});
    const epoch = result.epoch;
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw violation('the broker epoch is not a safe non-negative integer');
    if (epoch < state.epoch) throw violation('the broker epoch went backwards (' + epoch + ' after ' + state.epoch + ')');
    state.epoch = epoch;
    const ack = result.ack ?? null;
    if (ack !== null) {
      if (typeof ack.then !== 'function') throw violation('the broker acknowledgement is not thenable');
      this.#watch(state, {id: ++this.#ackId, space: state.id, kind, lo, hi, epoch, since: this.#now()}, ack);
    }
    return Object.freeze({status: 0, epoch, ack});
  }
  #watch(state, entry, ack) {
    state.acks.set(entry.id, entry);
    let done = false;
    const finish = (rejected, cause) => {
      if (done) return;
      done = true;
      if (!state.acks.delete(entry.id)) {
        // an acknowledgement that settles after its space was dropped (or after the deadline removed it) is late. A late resolution is benign; a late REJECTION is a failure
        // (the clean-end definition counts it): the service could not apply a retire, and nobody was left to wait for the answer.
        this.stats.lateAcks++;
        if (!rejected) return;
        this.stats.lateRejected++;
        this.#fail(new RetireAckFailedError(entry, 'REJECTED_LATE', cause));
        return;
      }
      if (!rejected) {this.stats.acksSettled++;return;}
      this.stats.acksRejected++;
      this.#fail(new RetireAckFailedError(entry, 'REJECTED', cause));
    };
    ack.then(() => finish(false), cause => finish(true, cause));
  }
  #fail(error) {
    if (this.#failure) return;
    this.#failure = error;
    this.stats.failures++;
    this.#onFailure?.(error);
  }
  // Deadline enforcement. The kernel loop calls this from a source on its own turn (driver mode); with the injected clock it is a plain
  // function of the clock. Raises at most one failure (the first stays).
  poll() {
    if (!this.#broker || this.#failure) return this.#failure !== null;
    const now = this.#now();
    for (const state of this.#spaces.values()) {
      for (const entry of state.acks.values()) {
        if (now - entry.since < this.#deadline) continue;
        state.acks.delete(entry.id);
        this.stats.acksTimedOut++;
        this.#fail(new RetireAckFailedError(entry, 'DEADLINE'));
        return true;
      }
    }
    return false;
  }
  // The earliest clock value at which poll() would raise, or null (for the loop's idle wait).
  nextDeadline() {
    let earliest = null;
    for (const state of this.#spaces.values()) {
      for (const entry of state.acks.values()) {
        const at = entry.since + this.#deadline;
        if (earliest === null || at < earliest) earliest = at;
      }
    }
    return earliest;
  }
  outstanding(spaceId) {return this.#spaces.get(spaceId)?.acks.size ?? 0;}
  epochOf(spaceId) {return this.#spaces.get(spaceId)?.epoch ?? 0;}
  // Validity tags of one space; dropped with the space.
  tagsFor(spaceId, options) {
    const state = this.#spaces.get(spaceId);
    if (!this.#broker || !state) throw new TypeError('no code coherence for space ' + spaceId);
    if (state.dropped) throw violation('validity tags of a dropped space');
    return state.tags ??= new ValidityTags(options);
  }
}
