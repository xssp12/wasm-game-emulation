// the M1 control block of ONE guest thread.
// Eight Int32 cells that the chain loop and the kernel share, placed by the descriptor step
// that pins the access table (that placement is NOT decided here; the caller passes the Int32Array view on a SharedArrayBuffer and a base).
//   (the loop's timed wait on cell 0 is injected into the loop, which receives the pacer's wait; this block has none.)
//   cell 0 control      bits SIGNAL, STOP, QUIESCE, CODE (chain-profile private). The kernel posts reasons; each bit is cleared by an atomic AND of its
//                       complement and nothing else: a plain store or a read followed by a write can erase a bit posted at the same time.
//   cell 1 quiesceSeq   written by the kernel BEFORE it posts QUIESCE: the request number the loop must acknowledge.
//   cell 2 ackSeq       written by the loop when it parks at QUIESCE (after ackEpoch).
//   cell 3 ackEpoch     the code epoch the loop had processed when it acknowledged (an acknowledgement from an older epoch is refused by the kernel).
//   cell 4 state        NEW, RUN, PARKED, OUTSIDE or GONE. The loop publishes RUN BEFORE it reads the control word.
//   cells 5 to 7        reserved, zero.
// The two atomic bit operations are those of services/mm/quiesce-word.mjs written out here: the wire layer may not import from services.

export const CTL = Object.freeze({SIGNAL: 1, STOP: 2, QUIESCE: 4, CODE: 8});
export const CTL_MASK = 15;
export const STATE = Object.freeze({NEW: 0, RUN: 1, PARKED: 2, OUTSIDE: 3, GONE: 4});
export const CONTROL_CELLS = 8;
const CELL = Object.freeze({control: 0, quiesceSeq: 1, ackSeq: 2, ackEpoch: 3, state: 4});

export class ChainControlError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChainControlError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
  }
}
const oneBit = bit => Number.isInteger(bit) && bit > 0 && bit <= CTL_MASK && (bit & (bit - 1)) === 0;

export class ChainControl {
  #words;
  #base;
  #ops;
  constructor(words, base = 0, ops = Atomics) {
    if (!(words instanceof Int32Array) || !(words.buffer instanceof SharedArrayBuffer)) throw new ChainControlError('CONTROL_CONFIG', 'an Int32Array on a SharedArrayBuffer is required');
    if (!Number.isSafeInteger(base) || base < 0 || base + CONTROL_CELLS > words.length) throw new ChainControlError('CONTROL_CONFIG', 'block outside the array');
    this.#words = words;
    this.#base = base;
    this.#ops = ops;
  }
  get words() {return this.#words;}
  get controlIndex() {return this.#base + CELL.control;}
  // ---- kernel side ----
  post(bit) {
    if (!oneBit(bit)) throw new ChainControlError('CONTROL_BIT', 'one control bit required');
    this.#ops.or(this.#words, this.#base + CELL.control, bit);
    return this.#ops.notify(this.#words, this.#base + CELL.control);
  }
  release(bit) {
    if (!oneBit(bit)) throw new ChainControlError('CONTROL_BIT', 'one control bit required');
    this.#ops.and(this.#words, this.#base + CELL.control, ~bit);
    return this.#ops.notify(this.#words, this.#base + CELL.control);
  }
  setQuiesceSeq(seq) {
    if (!Number.isSafeInteger(seq) || seq < 1 || seq > 0x7fffffff) throw new ChainControlError('CONTROL_SEQ', 'quiesce sequence is a positive int32');
    this.#ops.store(this.#words, this.#base + CELL.quiesceSeq, seq);
  }
  // ---- both sides ----
  read() {return this.#ops.load(this.#words, this.#base + CELL.control);}
  quiesceSeq() {return this.#ops.load(this.#words, this.#base + CELL.quiesceSeq);}
  ackSeq() {return this.#ops.load(this.#words, this.#base + CELL.ackSeq);}
  ackEpoch() {return this.#ops.load(this.#words, this.#base + CELL.ackEpoch);}
  state() {return this.#ops.load(this.#words, this.#base + CELL.state);}
  // ---- loop side ----
  publish(state) {
    if (!Object.values(STATE).includes(state)) throw new ChainControlError('CONTROL_STATE', 'unknown state ' + state);
    this.#ops.store(this.#words, this.#base + CELL.state, state);
  }
  // The epoch is stored first, the sequence second: a reader that sees the sequence also sees an epoch at least as new.
  acknowledge(seq, epoch) {
    this.#ops.store(this.#words, this.#base + CELL.ackEpoch, epoch | 0);
    this.#ops.store(this.#words, this.#base + CELL.ackSeq, seq | 0);
  }
  // The loop clears SIGNAL (and CODE) with an atomic AND of the complement; QUIESCE is the kernel's to release.
  clear(bit) {
    if (!oneBit(bit) || bit === CTL.QUIESCE) throw new ChainControlError('CONTROL_BIT', 'the loop clears SIGNAL, STOP or CODE only');
    this.#ops.and(this.#words, this.#base + CELL.control, ~bit);
  }
}
