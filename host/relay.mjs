// The Workers of one guest thread, one after another. A browser may keep the machine code of everything a Worker ever compiled, until the Worker
// ends, and has only so much room for all of it; when that is full, new code stays slow for good. So a thread moves into a fresh Worker now and
// then. The state of a guest thread lies in shared memory; the fresh Worker compiles what is wanted now while the old one still runs, takes over
// between two system calls, and the old one ends. When a fresh Worker does not come up, the old one simply goes on.
//   HAND, a cell in the thread's CPU block: 0; ASKED: the thread shall look for a successor; id > 0: successor `id` is ready; -id: it has the thread
export const HAND = 3208, ASKED = 1;

export class Relay {
  /// start(first, hear) -> {postMessage, terminate}: starts a Worker with these orders; room: whom to tell how much code there is
  constructor({spec, first, start, onEvent, onError, onExit, onStats = () => {}, room = null, tell = () => {}}) {
    Object.assign(this, {spec, first, start, onEvent, onError, onExit, onStats, room, tell}); this.moves = 0; this.longest = 0; this.failed = 0; this.next = null; this.over = false; this.made = this.base = 0; this.since = 0;
    { const [w, at] = this.cell; Atomics.store(w, at, 0); }      // here and not in the Worker: the first question may come before it runs
    room?.join(this); this.now = this.#begin(first);
  }
  #begin(first) { const one = {}; one.worker = this.start(first, m => this.#hear(one, m)); return one; }
  get cell() { return [new Int32Array(this.spec.mem.buffer), (this.spec.tb + this.spec.cpuState.ctx + HAND) / 4]; }
  /// Asks the thread to move. It hears it at its next system call.
  ask() { if (this.over || this.next || this.asked) return false; const [w, at] = this.cell; if (Atomics.compareExchange(w, at, 0, ASKED) !== 0) return false; this.asked = true; this.#step('shall move into a fresh Worker'); return true; }
  #step(text) { this.step = text; this.tell(text); }
  withdraw() { this.asked = false; if (this.over) return; const [w, at] = this.cell; Atomics.compareExchange(w, at, ASKED, 0); if (this.next) { this.next.worker.terminate(); this.next = null; this.failed++; } this.#step('stays where it is: the move took too long'); }
  #hear(one, m) {
    if (this.over || one !== this.now && one !== this.next) return;
    const waits = one === this.next;                 // a successor that does not have the thread yet
    switch (m.op) {
      case 'event': this.onEvent(m); break;
      case 'stats': this.onStats({...m.stats, moves: this.moves, longestMove: this.longest, failedMoves: this.failed}); break;
      case 'made': this.made = m.bytes; this.room?.look(); break;
      case 'successor': this.next?.worker.terminate(); this.next = this.#begin({...this.first, successor: m.id}); this.#step('a fresh Worker was started for it'); break;
      case 'wanted': this.next?.worker.postMessage(m); this.#step('the fresh Worker has the list of what to compile'); break;
      case 'taken': if (waits) { const old = this.now; this.now = this.next; this.next = null; this.asked = false; this.moves++; this.longest = Math.max(this.longest, m.ms); this.made = this.base = m.bytes; this.#step('is taken over, the old Worker is ended'); old.worker.terminate(); this.room?.moved(this, m); this.#step('has moved'); } break;
      case 'trimmed': this.asked = false; this.moves++; this.longest = Math.max(this.longest, m.ms); this.made = this.base = m.bytes; this.room?.moved(this, m); break;
      case 'error': if (waits) { this.#give(one); break; } this.onError(m); break;
      case 'exit': if (waits) { this.#give(one); break; } this.over = true; this.next?.worker.terminate(); this.room?.leave(this); this.onExit(m.stats && {...m.stats, moves: this.moves, longestMove: this.longest, failedMoves: this.failed}); break;
    }
  }
  #give(one) { one.worker.terminate(); if (this.next === one) { this.next = null; this.asked = false; this.failed++; this.room?.moved(this, null); } }
  /// The Worker itself broke (it did not start, or ended with an error nobody caught)
  broken(worker, m) { if (this.next?.worker === worker) this.#give(this.next); else if (this.now?.worker === worker || !this.now) this.#hear(this.now, m); }
  terminate() { this.over = true; this.now?.worker.terminate(); this.next?.worker.terminate(); this.room?.leave(this); }
}

/// How much code all threads hold. Above `limit` the thread with the most of it gives back what it did not call for a while (or moves), one at a
/// time, the same one not again within `rest`. When all have done so, what is left is in use: the limit then follows it, up and down.
export class Room {
  constructor({limit, now, gap = 500, rest = 30000, patience = 30000, say = () => {}}) {
    Object.assign(this, {limit, least: limit, now, gap, rest, patience, say}); this.threads = new Set(); this.busy = null; this.last = -Infinity; this.moves = 0; this.tick = setInterval(() => this.look(), 1000); this.tick.unref?.();
  }
  join(t) { t.since = -Infinity; this.threads.add(t); }
  leave(t) { this.threads.delete(t); if (this.busy === t) this.busy = null; }
  get made() { let n = 0; for (const t of this.threads) n += t.made; return n; }
  /// Who would give most, of those that were not asked lately
  get next() { const now = this.now(); return [...this.threads].filter(t => now - t.since > this.rest && t.made > 1 << 20).sort((a, b) => b.made - a.made)[0]; }
  moved(t, m) {
    t.since = this.last = this.now(); if (this.busy === t) this.busy = null;
    if (m) { this.moves++; this.say(`thread ${t.spec.tid} ${m.op}: ${m.regions} regions in use, ${m.before ? (m.before / 1e6).toFixed(1) + ' to ' : ''}${(m.bytes / 1e6).toFixed(1)} MB of modules, ${m.ms.toFixed(1)} ms${m.spread ? ', guest code ' + m.spread.join(' of which different ') : ''}; ${(this.made / 1e6).toFixed(0)} MB in all, limit ${(this.limit / 1e6).toFixed(0)}`); }
  }
  look() {
    const now = this.now();
    if (this.busy && now - this.busyAt > 5000 && this.late !== this.busyAt) { this.late = this.busyAt; this.say(`thread ${this.busy.spec.tid}: its move takes more than 5 s, last step: ${this.busy.step}`); }
    if (this.busy) { if (now - this.busyAt > this.patience) { const t = this.busy; t.withdraw(); this.moved(t, null); } return; }
    if (this.made <= this.limit || now - this.last < this.gap) return;
    const best = this.next; if (!best) { this.limit = Math.max(this.least, this.made * 1.2); return; }
    if (best.ask()) { this.busy = best; this.busyAt = now; } else best.since = now;
  }
  end() { clearInterval(this.tick); }
}
