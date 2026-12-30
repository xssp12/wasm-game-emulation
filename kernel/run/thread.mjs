// One guest thread, in its own Worker: it runs compiled code until something needs the outside. System calls go to the kernel over the shared
// wire (the Worker sleeps on it); faults, signals and the rare instructions the compiler leaves out go as an event, and the Worker sleeps until the
// kernel has answered. So this function does not return before the guest thread has ended.
import {Engine, STATUS, PAGE, CTX, Pages} from '../../engine/engine.mjs';
import {Kept} from '../../engine/kept.mjs';
import {changed} from '../../engine/look.mjs';
import {CodeChanges, PIECE} from '../../engine/pages.mjs';
import {collect} from '../../engine/collect.mjs';
import {engineFlagPort} from './flags.mjs';
import {ChainControl, CTL, STATE} from '../wire/chain-control.mjs';
import {RequestClient} from '../thread/request-client.mjs';
import {RequestLedger} from '../wire/ledger.mjs';
import {createControl, H} from '../wire/layout.mjs';
import {OUTCOME} from '../wire/cells.mjs';
import {PHASE} from '../wire/state.mjs';
import {UserMem} from '../core/user-mem.mjs';
import {CpuState} from '../core/cpu-state.mjs';
import {WorkerClock} from '../thread/wclock.mjs';
import {Calls32} from './calls32.mjs';
import {CALL32} from './frame32.mjs';
import {TLS_AT} from '../thread/segment-instructions.mjs';

const HAND = 3208, HAND_CALLS = 3212, HAND_TIME = 3216, WATCH_MS = 3000, TRIM_MS = 8000, COLLECT_MS = 5000, PATIENCE_MS = 60000;     // moving into a fresh Worker: ../../../../../host/relay.mjs
const EVENT = 3200, REPLY = 3204;          // in the CPU block's scratch area: the number of the event, and of the answered one
export const REPLIES = Object.freeze({GO: 1, STOP: 2});
const I386_ARGUMENTS = [3, 1, 2, 6, 7, 5], WAIT_MS = 1000;
const LOOK_MS = 0.02;
const LONG = new Set([7, 23, 35, 61, 202, 230, 232, 247, 270, 271, 281]);      // system calls that wait for something: poll, select, sleeps, wait, futex, epoll
const MONOTONIC = new Set([1, 4, 6, 7, 9]), REALTIME = new Set([0, 5, 8, 11]);

/// Sleeps until the kernel has answered. The cell is read BEFORE the question whether there is an answer: one that comes in between has changed
/// the cell, and the wait does not begin. (The other way round the thread slept through its answer, up to the time limit.)
/// Most answers come after a few microseconds; falling asleep and being woken costs some ten. So it looks first.
/// `idle`: something small and useful for the meantime; false when there is nothing.
export function answer(client, words, cell, idle = null, limit = WAIT_MS) {
  for (;;) {
    const seen = Atomics.load(words, cell), outcome = client.consume();
    if (outcome !== OUTCOME.BUSY && outcome !== OUTCOME.PARKED) return outcome;
    if (changed(words, cell, seen, LOOK_MS) || idle?.()) continue;
    Atomics.wait(words, cell, seen, limit);
  }
}

export class GuestThread {
  /// spec: what the kernel publishes for a new thread; modules: the engine's two; host: {post(message), now(), clockOffsetMs}
  constructor(spec, modules, host) {
    this.spec = spec; this.modules = modules; this.host = host; this.memory = spec.mem; this.tb = spec.tb;
    const layout = spec.layout;
    this.cpu = new CpuState({memory: new UserMem(this.memory), threadBlock: spec.tb, descriptor: {cpuState: spec.cpuState}, flags: engineFlagPort});
    this.base = this.cpu.base;
    this.wire = createControl(spec.control);
    this.client = new RequestClient({view: this.wire, index: spec.cell, generation: spec.generation, serial: spec.serial, ledger: new RequestLedger(spec.ledger)});
    this.control = new ChainControl(new Int32Array(this.memory.buffer, spec.tb + layout.control, 8));
    this.pages = new Pages(this.memory, spec.spaceBlock + layout.pages);
    this.changes = new CodeChanges(this.memory, spec.spaceBlock + layout.changes, layout.control); this.seen = 0;
    this.clock = spec.clockPage ? new WorkerClock({handle: spec.clockPage, now: host.now, offsetMs: host.clockOffsetMs}) : null;
    this.engines = {}; this.words = new Uint32Array(12); this.pair = [0, 0]; this.real = [0, 0]; this.ended = false; this.drops = new Map();
    this.stats = {syscalls: 0, local: 0, events: 0, drops: 0, stores: 0}; this.hand = {id: 0, from: 0, listed: false}; this.told = 0; this.adopted = false;
  }
  get bits() { return this.cpu.view.getUint16(this.base + 962, true) === 0x23 ? 32 : 64; }
  get engine() {
    const bits = this.bits;
    if (bits !== this.last) { this.last = bits; if (bits === 32) for (let r = 0; r < 8; r++) this.cpu.view.setUint32(this.base + CTX.GPR + 8 * r + 4, 0, true); }   // 32-bit code writes the low halves only
    return this.engines[bits] ??= this.#engine(bits, false);
  }
  #engine(bits, successor) {
    return new Engine({successor, onLost: () => this.changes.wake(this.tb, CTL.CODE), turn: this.host.moves ? e => this.#turn(e) : null, sweeps: !this.host.moves, handles: this.host.handles ?? 0, packMs: this.host.watchMs === undefined ? 250 : 0, modules: this.modules, memory: this.memory, cpu: this.base, pages: this.pages.at, bits, now: this.host.now, check: !!this.host.check, warm: this.host.warm ?? 0, names: !!this.host.names, kept: this.host.kept ? this.kept ??= new Kept(this.host.kept, this.spec.tid) : null,
      syscall: () => (bits === 32 ? this.#call32() : this.#call64())});
  }
  /// Runs the guest thread. Returns 'over', or 'moved' when a successor in another Worker has taken it.
  run() {
    const {control} = this; let moved = false;
    if (this.adopted) this.#codeChanged();
    else { this.seen = 0; this.changes.join(this.tb); }      // nothing is compiled yet; every change since then is read once
    try {
      while (!this.ended) {
        if (this.hand.id && this.#handOver()) { moved = true; return 'moved'; }
        control.publish(STATE.RUN);                    // before the control word is read: whoever wants everybody stopped now sees this thread
        const word = control.read();
        if (word) { this.#attend(word); continue; }
        const engine = this.engine, status = engine.run();
        if (this.ended) break;
        if (status !== STATUS.NONE) this.#stopped(engine, status);
      }
    } finally { if (!moved) { this.changes.leave(this.tb); control.publish(STATE.GONE); } }
    return 'over';
  }

  // ---- moving into a fresh Worker ----
  /// After a system call. True: the run is left, because the successor waits.
  #turn(engine) {
    const {hand, host} = this, w = new Int32Array(this.memory.buffer), at = (this.base + HAND) / 4;
    if (engine.stats.bytes - this.told > 1 << 19) { this.told = engine.stats.bytes; let all = 0; for (const b in this.engines) all += this.engines[b].stats.live; host.post({op: 'made', bytes: all}); }
    if (host.handles && (this.stats.syscalls & 63) === 0) { const now = host.now(); if (now - (this.collected ??= now + this.spec.tid % 10 * 500) > COLLECT_MS) { this.collected = now; engine.stats.collects++; collect(this.memory.buffer, host.handles); } }
    const cell = Atomics.load(w, at);
    if (!hand.id) {
      if (cell !== 1) return false;
      Atomics.store(w, at, 0); hand.id = 2 + Math.floor(Math.random() * 1e9); hand.from = host.now(); hand.listed = false;
      engine.watch(); if (!host.trims) host.post({op: 'successor', id: hand.id}); return false;
    }
    if (cell === hand.id) return true;
    const past = host.now() - hand.from;
    if (host.trims) {      // give back in place what was not called for a while
      if (past < (host.watchMs ?? TRIM_MS)) return false;
      const t = host.now(), before = engine.stats.live, regions = engine.used.size; hand.id = 0; engine.trim(); host.post({op: 'trimmed', regions, before, bytes: engine.stats.live, ms: host.now() - t}); return false;
    }
    if (!hand.listed && past > (host.watchMs ?? WATCH_MS)) { hand.listed = true; host.post({op: 'wanted', id: hand.id, bits: engine.bits, list: engine.usedList}); engine.used = null; }
    else if (past > PATIENCE_MS) { hand.id = 0; engine.used = null; }      // it did not come: this Worker goes on
    return false;
  }
  #handOver() {
    const w = new Int32Array(this.memory.buffer), at = (this.base + HAND) / 4, {hand} = this;
    if (Atomics.load(w, at) !== hand.id) return false;
    this.control.publish(STATE.OUTSIDE);               // as in a system call: nobody waits for this thread, and nothing of the guest runs
    w[(this.base + HAND_CALLS) / 4] = this.calls32?.scratch ?? 0; new DataView(this.memory.buffer).setFloat64(this.base + HAND_TIME, performance.timeOrigin + performance.now(), true);
    const mine = hand.id; hand.id = 0;
    if (Atomics.compareExchange(w, at, mine, -mine) !== mine) return false;      // it has just given up
    Atomics.notify(w, at); return true;
  }
  /// How often the same guest code was compiled into several regions (for measuring): [bytes of guest code in all regions, bytes of different code]
  spread() {
    const e = Object.values(this.engines)[0], seen = new Set(); let all = 0;
    for (const {ranges} of e.regions.values()) for (let n = 0; n < ranges.length; n += 2) { all += ranges[n + 1] - ranges[n]; for (let a = ranges[n]; a < ranges[n + 1]; a++) seen.add(a); }
    return [all, seen.size];
  }
  /// The successor's side: compile what the thread uses now, wait at the cell, take over. Returns the milliseconds in which nobody ran the thread, or null.
  succeed(id, bits, list) {
    this.seen = this.changes.count; const engine = this.engines[bits] = this.#engine(bits, true); engine.prepare(list);
    const w = new Int32Array(this.memory.buffer), at = (this.base + HAND) / 4;
    if (Atomics.compareExchange(w, at, 0, id) !== 0) return null;
    for (let v; (v = Atomics.load(w, at)) !== -id;) {
      if (v !== id) return null;
      if (Atomics.wait(w, at, id, PATIENCE_MS) === 'timed-out' && Atomics.compareExchange(w, at, id, 0) === id) return null;
    }
    const calls = w[(this.base + HAND_CALLS) / 4]; if (calls) (this.calls32 = new Calls32(this.#host32())).scratch = calls;
    const from = new DataView(this.memory.buffer).getFloat64(this.base + HAND_TIME, true); Atomics.store(w, at, 0); engine.adopt(); this.adopted = true;
    this.told = engine.stats.bytes; return performance.timeOrigin + performance.now() - from;
  }
  #attend(word) {
    const {control} = this;
    if (word & CTL.STOP) { this.ended = true; return; }
    if (word & CTL.QUIESCE) { this.#park(); return; }
    if (word & CTL.CODE) { control.clear(CTL.CODE); this.#codeChanged(); return; }
    if (word & CTL.SIGNAL) { control.clear(CTL.SIGNAL); this.#event({kind: 'signal'}); }
  }
  /// The kernel changes mappings: stand still until it is done. The number is read before the bit, so that only a request that is really
  /// posted gets an answer; a new request may follow the old one without this thread having run in between.
  #park() {
    const {control, wire} = this; let answered = 0;
    for (;;) {
      const number = control.quiesceSeq(), now = control.read();
      if (!(now & CTL.QUIESCE) || now & CTL.STOP) return;
      if (number === answered) { Atomics.wait(control.words, control.controlIndex, now, 5); continue; }
      control.acknowledge(number, 0x7fffffff); control.publish(STATE.PARKED); answered = number;   // in this order: PARKED with an old number would look like a thread that runs
      Atomics.add(wire.words, H.doorbell, 1); Atomics.notify(wire.words, H.doorbell, Infinity);
    }
  }
  #codeChanged() { this.seen = this.changes.read(this.seen, (from, to) => { for (const bits in this.engines) this.engines[bits].clear(from, to); }); }
  /// Asks the kernel and sleeps until it has done what was needed.
  #event(event) {
    const {control} = this, w = new Int32Array(this.memory.buffer), at = (this.base + EVENT) / 4, number = Atomics.add(w, at, 1) + 1;
    this.stats.events++;
    control.publish(STATE.OUTSIDE);
    this.host.post({op: 'event', number, ...event});
    let reply; while (((reply = Atomics.load(w, at + 1)) >> 2) !== number) Atomics.wait(w, at + 1, reply, WAIT_MS);
    if ((reply & 3) === REPLIES.STOP) this.ended = true;
  }
  #stopped(engine, status) {
    if (status === STATUS.DENIED) {
      const at = engine.fault, page = Math.floor(at.address / 4096), rip = engine.rip;
      if (at.write && page < 1048576) {                // a store into a page with compiled code: usually that code is simply over
        const byte = this.pages.get(page);
        if (byte & PAGE.HAS_CODE && byte & PAGE.MAY_WRITE && !(byte & PAGE.WATCHED) && Math.floor(rip / 4096) !== page && this.lastDrop !== rip && (this.drops.get(page) ?? 0) < 64) {
          this.lastDrop = rip; this.drops.set(page, (this.drops.get(page) ?? 0) + 1); this.stats.drops++;
          this.pages.dropCode(page); this.#changed(page * 4096, page * 4096 + 4096);
          return;
        }
      }
      this.lastDrop = -1;
      const next = engine.step(), stored = engine.stored;   // exactly this instruction, with exact checks
      if (stored) this.#stored(stored[0], stored[1]);
      if (next !== null || this.ended) return;
      status = engine.status; if (status === STATUS.NONE) return;
    }
    const rip = engine.rip;
    if (status === STATUS.DENIED) { const f = engine.fault; this.#event({kind: f.write ? 'write' : 'read', address: f.address, rip}); }
    else if (status === STATUS.FETCH) this.#event({kind: 'execute', address: engine.fault.address, rip});
    else this.#event({kind: status === STATUS.DIVIDE ? 'divide' : status === STATUS.PROTECTION ? 'protection' : 'instruction', rip});
  }
  /// One instruction stored where code or a watched mapping is.
  #stored(from, to) {
    this.stats.stores++; let code = false, watched = false;
    for (let p = Math.floor(from / 4096); p * 4096 < to; p++) { const byte = this.pages.get(p); if (byte & PAGE.HAS_CODE) code = true; if (byte & PAGE.WATCHED) watched = true; }
    if (code) this.#changed(from, to);
    if (watched) this.#event({kind: 'stored', from, to});
  }
  #changed(from, to) { this.changes.add(from, to, this.tb, CTL.CODE); this.#codeChanged(); }

  // ---- system calls ----
  #call64() {
    this.stats.syscalls++;
    const {cpu, words} = this, number = cpu.readCall(words);
    if (this.clock && (number === 228 || number === 96 || number === 201) && this.#time(number)) { this.stats.local++; return this.control.read() === 0; }
    if (number === 202 && words[1] === 0) { const r = this.#pieceFutex(words[0], words[2], words[4], words[6], 8); if (r !== null) { cpu.beginSyscall(202, words, 6); cpu.complete(r); return this.control.read() === 0; } }
    cpu.beginSyscall(Number.isInteger(number) ? number : 0xffffffff, words, 6);
    return this.#submit(Number.isInteger(number) ? number : 0xffffffff, value => cpu.complete(value));
  }
  /// int 0x80 in 32-bit code. The instruction pointer goes behind it before anything else, as in the kernel's view of such a call.
  #call32() {
    this.stats.syscalls++;
    const {cpu, pair} = this, next = this.engine.rip + 2, args = I386_ARGUMENTS.map(reg => (cpu.reg(reg, pair), pair[0])); cpu.reg(0, pair); const number = pair[0];
    if (this.clock && (number === 403 || number === 265 || number === 78) && this.#time32(number, args)) { this.stats.local++; cpu.setReg(0, 0, 0); cpu.setRip(next, 0); return this.control.read() === 0; }
    cpu.view.setUint32(this.base + CALL32, number, true); cpu.setRip(next, 0);
    if (number === 240 || number === 422) { const r = this.#pieceFutex(args[0], args[1], args[2], args[3], number === 422 ? 8 : 4); if (r !== null) { cpu.setReg(0, r >>> 0, 0); return this.control.read() === 0; } }
    const result = (this.calls32 ??= new Calls32(this.#host32())).run(number, args);
    if (this.ended) return false;
    if (result !== null) cpu.setReg(0, result >>> 0, 0);
    this.control.publish(STATE.RUN);
    return this.control.read() === 0 && this.bits === this.last;
  }
  #host32() {
    const thread = this, {cpu, words, pages, base} = this;
    return {
      get view() { cpu.mem.refresh(); return cpu.mem.view; }, pages, stored: (from, to) => thread.#wrote(from, to),
      tls: entry => cpu.view.getUint32(base + TLS_AT + 4 * (entry - 12), true), setTls: (entry, value) => cpu.view.setUint32(base + TLS_AT + 4 * (entry - 12), value, true),
      submit(number, args) {
        words.fill(0); for (let n = 0; n < args.length; n++) { const v = args[n]; words[2 * n] = v; words[2 * n + 1] = Math.floor(v / 4294967296); }
        let result = null; thread.#submit(number, value => { result = value; }); return result;
      },
    };
  }
  /// The kernel's side of the thread wrote guest memory here: code on it is over, other processes that share it have to be told.
  #wrote(from, to) { for (let p = Math.floor(from / 4096); p * 4096 < to; p++) if (this.pages.get(p) & (PAGE.HAS_CODE | PAGE.WATCHED)) { this.#stored(from, to); return; } }
  /// A futex in the graphics device's memory: the other side is JavaScript in the page, so both wait and wake go straight to the memory's own
  /// waiting lists. null: the address lies elsewhere. A wait ends at its time limit at the latest (at most a second), then the program looks again.
  #pieceFutex(address, op, value, timeout, half) {
    const w = new Int32Array(this.memory.buffer), at = (this.pages.at + PIECE.at) / 4, piece = Atomics.load(w, at) >>> 0;
    if (piece === 0 || address < piece || address >= piece + Atomics.load(w, at + 1) || address % 4) return null;
    op &= 127; if (op === 1 || op === 10) return Atomics.notify(w, address / 4, value >>> 0);
    if (op !== 0 && op !== 9) return null;
    let ms = 1000; if (timeout && op === 0) { this.cpu.mem.refresh(); const v = this.cpu.mem.view; ms = Math.min(1000, v.getUint32(timeout, true) * 1000 + v.getUint32(timeout + half, true) / 1e6); }
    const from = this.host.reportMs ? this.host.now() : 0;
    this.control.publish(STATE.OUTSIDE); const outcome = Atomics.wait(w, address / 4, value | 0, ms); this.control.publish(STATE.RUN);
    if (from) { this.answered = this.host.now(); const w = (this.waits ??= {}).graphics ??= [0, 0]; w[0]++; w[1] += this.answered - from; this.#slow('graphics', from, this.answered); }
    return outcome === 'ok' ? 0 : outcome === 'not-equal' ? -11 : timeout ? -110 : 0;
  }
  /// The host may ask for the numbers of a running thread: they are sent every few seconds, at a system call.
  #report() { const now = this.host.now(); if (now < (this.reportAt ??= now + this.host.reportMs)) return; this.reportAt = now + this.host.reportMs; this.host.post({op: 'stats', stats: this.numbers()}); }
  /// What took long, for finding stalls: [clock, 'call N' | 'computing', milliseconds, how much of it was compiling].
  #slow(what, from, now) {
    const compiled = Object.values(this.engines).reduce((n, e) => n + e.stats.compileMs + e.stats.moduleMs, 0), part = compiled - (this.compiledBefore ?? 0); this.compiledBefore = compiled;
    if (now - from > 120 && (this.slow ??= []).length < 400) this.slow.push([Date.now(), what, Math.round(now - from), Math.round(part)]);
  }
  numbers() { return {...this.stats, waits: this.waits, slow: this.slow, engines: Object.values(this.engines).map(e => ({bits: e.bits, ...e.stats}))}; }
  #submit(number, done) {
    if (this.host.reportMs && (this.stats.syscalls & 15) === 0) this.#report();
    const {client, control, wire} = this, cell = client.endpoint.base;
    control.publish(STATE.OUTSIDE);
    const status = client.submit(number, this.words);
    if (!(status >= 0)) {
      const state = Atomics.load(wire.words, cell) & 15;
      if (status === -125 && (state === PHASE.STOPPED || state === PHASE.FREE)) { this.ended = true; return false; }
      throw new Error('system call ' + number + ' was refused: ' + status);
    }
    const asked = this.host.reportMs ? this.host.now() : 0; if (asked) this.#slow('computing', this.answered ?? asked, asked);
    const outcome = answer(client, wire.words, cell, this.host.kept && LONG.has(number) ? this.idle ??= () => this.engines[this.last]?.ahead() : null);
    if (asked) { const w = (this.waits ??= {})[number] ??= [0, 0]; w[0]++; this.answered = this.host.now(); w[1] += this.answered - asked; this.#slow('call ' + number, asked, this.answered); }
    if (outcome === OUTCOME.STOP) { this.ended = true; return false; }
    if (outcome === OUTCOME.OK) done((client.endpoint.resultHi | 0) * 4294967296 + client.endpoint.resultLo);
    else if (outcome !== OUTCOME.RESUME) throw new Error('system call ' + number + ' ended with ' + outcome);   // RESUME: the kernel has written the registers itself
    control.publish(STATE.RUN);
    return control.read() === 0 && this.bits === this.last;        // a return from a signal handler may lead back into 32-bit code
  }
  /// The same three calls of 32-bit programs: with 64-bit times, and in the two old forms.
  #time32(number, args) {
    const {clock, real, pages} = this, view = (this.cpu.mem.refresh(), this.cpu.mem.view), to = args[number === 78 ? 0 : 1], bytes = number === 403 ? 16 : 8; let seconds, rest;
    if (to < 4096 || to + bytes > 4294967296 || !(pages.get(Math.floor(to / 4096)) & PAGE.WRITE) || !(pages.get(Math.floor((to + bytes - 1) / 4096)) & PAGE.WRITE) || number === 78 && args[1]) return false;
    if (number !== 78 && MONOTONIC.has(args[0])) { const v = clock.monotonicNs(); if (v < 0) return false; seconds = Math.floor(v / 1e9); rest = v % 1e9; }
    else if (number === 78 || REALTIME.has(args[0])) { if (clock.realtime(real) < 0) return false; seconds = real[0]; rest = number === 78 ? Math.floor(real[1] / 1000) : real[1]; }
    else return false;
    if (number === 403) { view.setBigInt64(to, BigInt(seconds), true); view.setBigInt64(to + 8, BigInt(Math.floor(rest)), true); } else { view.setUint32(to, seconds, true); view.setUint32(to + 4, rest, true); }
    return true;
  }
  /// clock_gettime, gettimeofday and time from the kernel's clock page. False: the kernel has to do it.
  #time(number) {
    const {cpu, words, clock, real, pages} = this, view = (cpu.mem.refresh(), cpu.mem.view);
    const room = (at, length) => at > 0 && at + length <= 4294967296 && pages.get(Math.floor(at / 4096)) & PAGE.WRITE && pages.get(Math.floor((at + length - 1) / 4096)) & PAGE.WRITE;
    const put = (at, value) => { view.setUint32(at, value % 4294967296, true); view.setUint32(at + 4, Math.floor(value / 4294967296), true); };
    const arg = n => words[2 * n] + words[2 * n + 1] * 4294967296; let result = 0;
    if (number === 228) {
      const id = words[0] | 0, to = arg(1); if (!room(to, 16)) return false;
      if (MONOTONIC.has(id)) { const v = clock.monotonicNs(); if (v < 0) return false; put(to, Math.floor(v / 1e9)); put(to + 8, v % 1e9); }
      else if (REALTIME.has(id)) { if (clock.realtime(real) < 0) return false; put(to, real[0]); put(to + 8, real[1]); }
      else return false;
    } else if (number === 96) {
      const to = arg(0); if (to !== 0) { if (!room(to, 16) || clock.realtime(real) < 0) return false; put(to, real[0]); put(to + 8, Math.floor(real[1] / 1000)); }
    } else {
      const to = arg(0); if (to !== 0 && !room(to, 8) || clock.realtime(real) < 0) return false;
      result = real[0]; if (to) put(to, result);
    }
    cpu.beginSyscall(number, words, 6); cpu.complete(result);
    return true;
  }
}
