// the kernel actor's QUIESCE service. One handle per decrease.
// `begin` stores a request number and then QUIESCE (sequentially consistent) in the control block of EVERY thread it is given (the caller gives every
// other thread of the space), and only then reads each thread's state. A thread counts as acknowledged when
//   - it parked at a boundary and acknowledged THIS request with an epoch at least the epoch required (a stale request number or epoch never counts), or
//   - it is outside units (NEW, OUTSIDE, GONE) as read AFTER QUIESCE was stored for it: such a thread publishes RUN before it reads its control word, so
//     it parks at its first boundary after it resumes.
// The service never waits and never blocks the kernel actor: `poll` answers at once. A thread that has not acknowledged after the stall time is reported once
// per slice as a typed QUIESCE_STALL diagnostic through `onStall`; the service keeps waiting, kills nothing, and a timeout is never an acknowledgement.
// `release` clears QUIESCE with one atomic AND per thread and notifies it. Acknowledgements ring the kernel doorbell from the loop side
// (chain-loop.mjs); this module only reads them.
import {CTL, STATE} from '../../wire/chain-control.mjs';

export const QUIESCE_STALL_MS = 1000;
export const QUIESCE_SLICE_MS = 250;

export class QuiesceError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'QuiesceError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
    Object.assign(this, detail);
  }
}

export class QuiesceService {
  #now;
  #stallMs;
  #sliceMs;
  #onStall;
  #seq = 0;
  #active = new Set();
  stats = {begins: 0, releases: 0, polls: 0, stalls: 0, staleAcks: 0, threads: 0};
  constructor({now, stallMs = QUIESCE_STALL_MS, sliceMs = QUIESCE_SLICE_MS, onStall = null} = {}) {
    if (typeof now !== 'function') throw new QuiesceError('QUIESCE_CONFIG', 'a clock is required');
    if (!Number.isSafeInteger(stallMs) || stallMs < 1 || !Number.isSafeInteger(sliceMs) || sliceMs < 1) throw new QuiesceError('QUIESCE_CONFIG', 'stall and slice are positive integer milliseconds');
    this.#now = now;
    this.#stallMs = stallMs;
    this.#sliceMs = sliceMs;
    this.#onStall = onStall;
  }
  get sliceMs() {return this.#sliceMs;}
  get active() {return this.#active.size;}
  // threads: [{id, control: ChainControl}] (every other thread of the space); epoch: the code epoch the acknowledgements must carry.
  begin(threads, epoch) {
    if (!Array.isArray(threads)) throw new QuiesceError('QUIESCE_CONFIG', 'thread list required');
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw new QuiesceError('QUIESCE_CONFIG', 'epoch required');
    for (const other of this.#active) for (const row of threads) {
      if (other.threads.some(t => t.control === row.control)) throw new QuiesceError('QUIESCE_OVERLAP', 'a thread is already under a QUIESCE request', {id: row.id});
    }
    const handle = {seq: ++this.#seq, epoch, threads: threads.map(t => ({id: t.id, control: t.control, outside: false})), began: this.#now(), stalledSlices: 0, released: false};
    // The request number first, then the bit: a loop that sees QUIESCE sees (at least) this number.
    for (const row of handle.threads) {row.control.setQuiesceSeq(handle.seq); row.control.post(CTL.QUIESCE);}
    this.#active.add(handle);
    this.stats.begins++;
    this.stats.threads += handle.threads.length;
    return handle;
  }
  // The thread's state is read only after QUIESCE was stored for it (begin stored before any poll).
  // a thread seen OUTSIDE units after QUIESCE was stored for it publishes RUN before it reads its control word and parks at
  // its first boundary: the RUN it shows on its way back runs no unit, so that acknowledgement holds until the thread parks. Before this,
  // a later poll (the phase-1 guard) counted that transient RUN as unacknowledged and failed a correct decrease. An acknowledgement by PARKING
  // stays strictly checked: a parked thread that shows RUN while QUIESCE is held is still refused.
  #held(handle, row) {return this.#acknowledged(handle, row);}
  #acknowledged(handle, row) {
    const state = row.control.state();
    if (state === STATE.GONE || state === STATE.NEW || state === STATE.OUTSIDE) { row.outside = true; return true; }
    if (state === STATE.PARKED || state === STATE.RUN) {
      if (row.control.ackSeq() === handle.seq && row.control.ackEpoch() >= handle.epoch && state === STATE.PARKED) { row.outside = false; return true; }
      if (state === STATE.RUN && row.outside) return true;              // on its way back from outside units: it parks before any unit
      if (row.control.ackSeq() !== 0 && row.control.ackSeq() !== handle.seq) this.stats.staleAcks++;
    }
    return false;
  }
  poll(handle) {
    if (!this.#active.has(handle)) throw new QuiesceError('QUIESCE_HANDLE', 'handle is not active');
    this.stats.polls++;
    const pending = handle.threads.filter(row => !this.#held(handle, row)).map(row => row.id);
    const elapsed = this.#now() - handle.began;
    const slices = pending.length ? Math.floor(elapsed / this.#stallMs) : 0;
    let stalled = false;
    if (slices > handle.stalledSlices) {
      handle.stalledSlices = slices;
      stalled = true;
      this.stats.stalls++;
      this.#onStall?.(Object.freeze({code: 'QUIESCE_STALL', seq: handle.seq, pending: Object.freeze(pending.slice()), elapsedMs: elapsed}));
    }
    return Object.freeze({done: pending.length === 0, pending: Object.freeze(pending), stalled, elapsedMs: elapsed});
  }
  // Still held: every thread has QUIESCE posted and none is running a unit (the check inside the decrease's window).
  assertHeld(handle) {
    if (!this.#active.has(handle)) throw new QuiesceError('QUIESCE_NOT_HELD', 'the QUIESCE request is not active');
    for (const row of handle.threads) {
      if (!(row.control.read() & CTL.QUIESCE)) throw new QuiesceError('QUIESCE_NOT_HELD', 'QUIESCE was cleared under a decrease', {id: row.id});
      if (!this.#held(handle, row)) throw new QuiesceError('QUIESCE_NOT_HELD', 'a thread runs units under a decrease', {id: row.id});
    }
  }
  release(handle) {
    if (!this.#active.delete(handle)) throw new QuiesceError('QUIESCE_HANDLE', 'handle is not active');
    handle.released = true;
    for (const row of handle.threads) row.control.release(CTL.QUIESCE);
    this.stats.releases++;
  }
}
