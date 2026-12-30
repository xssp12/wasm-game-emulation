// MmGate, one per address space, kernel-actor state.
// A reader/writer gate with FIFO fairness. A slow path (classification to repair) and a bracket (copy, unit, compare) are READERS.
// A decrease is the WRITER: it waits, held, for the readers already in flight BEFORE phase 1 (two-sided: it does not only park newcomers),
// and while it waits or is pending it admits no new reader. Every other request on the space parks in FIFO order behind it: every memory-map
// operation that is not a decrease, thread-block creation and exit, every slow path and bracket. External teardown is exclusive too.
// Parked requests and the decrease's own held reply set `task.nonInterruptible`, exactly as the vfork parent does; the flag is restored to
// its earlier value when the hold ends, never blindly cleared. A parked slow path is a parked request, not a syscall: it is resumed through
// `resume(request)`, never by re-running a handler. Nothing here waits (no Atomics.wait, no timer): a wait is a parked request.
// NOT here: the control word, QUIESCE of other threads, the chain loop, the doorbell; the dispatch layer calls the gate BEFORE it
// calls a mapping method, because a synchronous wrapper cannot wait. The gate never waits for a service acknowledgement.
export class MmGateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MmGateError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
  }
}
const makeState = () => ({readers: new Set(), writer: null, queue: [], generation: 0});

export class MmGate {
  #s = makeState();
  #resume;
  constructor({resume = () => {}} = {}) {
    if (typeof resume !== 'function') throw new MmGateError('GATE_CONFIG', 'resume must be a function');
    this.#resume = resume;
  }
  get state() {return this.#s.writer ? (this.#s.writer.pending ? 'DECREASE_PENDING' : 'DECREASE_WAITING') : 'IDLE';}
  get idle() {return !this.#s.writer && !this.#s.queue.length;}
  get readers() {return this.#s.readers.size;}
  get queued() {return this.#s.queue.length;}
  get generation() {return this.#s.generation;}

  #hold(request) {
    if (!request || typeof request !== 'object') throw new MmGateError('GATE_REQUEST', 'request object required');
    if (request.held) throw new MmGateError('GATE_REQUEST', 'request is already held');
    request.held = true;
    request.priorNonInterruptible = request.task?.nonInterruptible;
    if (request.task) request.task.nonInterruptible = true;
  }
  #unhold(request) {
    if (!request.held) return;
    request.held = false;
    if (request.task) request.task.nonInterruptible = request.priorNonInterruptible ?? false;
  }
  #park(request) {
    this.#hold(request);
    this.#s.queue.push(request);
    return 'parked';
  }
  #blocked() {return !!this.#s.writer || this.#s.queue.length > 0;}

  // A slow path or a bracket: 'run' (a reader slot is held until leaveReader) or 'parked' (resume(request) comes later with the slot held).
  enterReader(request) {
    if (this.#blocked()) {request.reader = true; return this.#park(request);}
    this.#s.readers.add(request);
    return 'run';
  }
  leaveReader(request) {
    if (!this.#s.readers.delete(request)) throw new MmGateError('GATE_CONTRACT', 'leaveReader without a reader slot');
    this.#drain();
  }
  // A request that needs the gate only to find it idle (an increase, a thread-block create or exit, a fresh mmap): it holds nothing.
  admit(request) {
    return this.#blocked() ? this.#park(request) : 'run';
  }
  // The writer. 'run': phase 1 may start now. 'parked': waiting for readers in flight or for earlier requests; resume(request) means "start now".
  enterDecrease(request) {
    request.exclusive = true;
    this.#hold(request);
    if (this.#s.writer || this.#s.queue.length) {this.#s.queue.push(request); return 'parked';}
    this.#s.writer = {request, pending: this.#s.readers.size === 0};
    return this.#s.writer.pending ? 'run' : 'parked';
  }
  // After phase 2, the quiesce release and the reply. Wakes the queue in FIFO order.
  releaseDecrease(request) {
    const writer = this.#s.writer;
    if (!writer || writer.request !== request || !writer.pending) throw new MmGateError('GATE_CONTRACT', 'releaseDecrease by a request that is not the pending writer');
    this.#unhold(request);
    this.#s.writer = null;
    this.#s.generation++;
    this.#drain();
  }
  #drain() {
    const s = this.#s;
    for (;;) {
      if (s.writer) {
        if (!s.writer.pending && s.readers.size === 0) {s.writer.pending = true; this.#resume(s.writer.request);}
        return;
      }
      const head = s.queue[0];
      if (!head) return;
      s.queue.shift();
      if (head.exclusive) {
        s.writer = {request: head, pending: s.readers.size === 0};
        if (s.writer.pending) this.#resume(head);
        return;
      }
      if (head.reader) s.readers.add(head);
      this.#unhold(head);
      this.#resume(head);
    }
  }
}
