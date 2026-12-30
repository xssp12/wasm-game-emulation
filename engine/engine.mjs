// One guest thread's CPU: the compiler, the table of compiled regions and the run loop. Lives in the thread's own Worker; the guest's memory
// is shared with the kernel and the other threads.

export const STATUS = Object.freeze({NONE: 0, DENIED: 2, DIVIDE: 3, UNKNOWN: 4, TRAP: 5, FETCH: 6, PROTECTION: 7});
import {mustStayInside} from './check.mjs';
import {PAGE, Pages} from './pages.mjs';
import {collect, tidy} from './collect.mjs';
import {OLD, guestSum, pack, unpack} from './kept.mjs';
export {PAGE, Pages};
export const CTX = Object.freeze({RIP: 24, GPR: 32, CC_OP: 1008, DF: 1012, CC_A: 1016, CC_B: 1024, STATUS: 3072, FAULT: 3080, FAULT_WRITE: 3088, STORED: 3232, CAREFUL: 3248, WARM: 3272, FROM: 3300, LOOKUP: 266240, LOOKUP_BITS: 15, CONTROL: 1773568});

// a * b = p + the returned error, exactly
const productError = (a, b, p) => { const x = 134217729 * a, y = 134217729 * b, ah = x - (x - a), al = a - ah, bh = y - (y - b), bl = b - bh; return al * bl - (p - ah * bh - al * bh - ah * bl); };
const LN2_REST = 2.319046813846299558e-17, LOG2E_REST = 2.035527374093103e-17;       // what the doubles LN2 and LOG2E leave out
const MATH = [Math.sin, Math.cos, Math.tan, Math.atan2, x => { const t = x * Math.LN2; return Math.abs(x) < 1e-290 ? t : Math.expm1(t) + (productError(x, Math.LN2, t) + x * LN2_REST) * Math.exp(t); }, Math.log2,
  x => { const l = Math.log1p(x), t = l * Math.LOG2E; return Math.abs(l) < 1e-290 || l - l !== 0 ? t : t + (productError(l, Math.LOG2E, t) + l * LOG2E_REST); }, (x, y) => x % y,
  (x, y) => { const r = x % y, a = Math.abs(r), d = Math.abs(y); return a > d - a || a === d - a && Math.abs(x) % (2 * d) >= d ? r - Math.sign(r) * d : r; },
  (x, y) => { const n = Math.max(-2200, Math.min(2200, y)), h = Math.trunc(n / 3); return x * 2 ** h * 2 ** h * 2 ** (n - 2 * h); }];

/// The two WebAssembly modules every thread needs.
export async function loadModules(read) { const [compiler, helpers] = await Promise.all([read('compiler.wasm'), read('helpers.wasm')]); return {compiler: new WebAssembly.Module(compiler), helpers: new WebAssembly.Module(helpers)}; }

const HELPERS = 15;
// The module with a name section behind it: its functions are called after their guest addresses
function named(bytes, addresses) {
  const size = n => [n & 127 | 128, n >> 7 & 127 | 128, n >> 14], list = [addresses.length + 1, HELPERS, 3, 97, 110, 121]; addresses.forEach((a, n) => { const name = [...'g_' + a.toString(16)].map(c => c.charCodeAt(0)); const f = HELPERS + 1 + n; list.push(f & 127 | 128, f >> 7, name.length, ...name); });
  const body = [4, 110, 97, 109, 101, 1, ...size(list.length), ...list], all = new Uint8Array(bytes.length + 4 + body.length);
  all.set(bytes); all.set([0, ...size(body.length), ...body], bytes.length); return all;
}
// Warm addresses are compiled together, up to so many in one module: a module costs the browser far more than a function (Firefox gives each
// one 64 KiB of its limited space for code). An address that comes AGAIN times more while it waits is wanted now.
// Code that was needed only while a program loaded is given back. When the modules in use have grown to twice what the last sweep left, and
// SWEEP_BYTES more, and then hardly any new ones come, all of them leave the table one by one, SWEEP_MS apart; what is still wanted is compiled again when it is called next. The browser frees the rest.
const SWEEP_BYTES = 16 << 20, SWEEP_QUIET = 256 << 10, SWEEP_LOOK = 5000, SWEEP_MS = 20;
// While much is compiled, no more than `most` bytes of modules stay in use: the oldest leave at once. If most of what was compiled since the
// last time had been there before, the program really uses that much at a time, and `most` grows.
const MOST = 40 << 20;
const TIDY = 16, TIDY_MS = 8;             // after a collection: so many tiny modules at a time (collect.mjs)
const THIN = 0.7;                         // a module of which less is in use is packed anew
const COLLECT_BYTES = 12 << 20;          // after so much was given back the browser is asked to collect it (collect.mjs)
const JUMP = -2;                          // as in compiler/src/op.rs: what a function returns when another one goes on, less the slot of that one
const SAME = new Set(['sweep', 'clear', 'anew']);      // reasons to drop a function that do not say that it should be made in another way
const SAMPLES = 3312;                     // counts down to the next look at a call through a pointer
const ANEW = 1 << 30;                     // in the control word: only the engine's own wish to leave the compiled code once
const MISSES = 200, AIMS = 500;
const LEARN = 3;                          // a call whose function takes off another number of bytes each time is not compiled again more often than this
const RESTS = 10;
const GROUP = 32, AGAIN = 50, COUNTS = 4096, COUNT_BITS = 17, TARGETS = 528384, TARGET_BITS = 12, SLOW = 659456;            // the last five as in helpers/interpret.c

export class Engine {
  /// memory: the guest's WebAssembly.Memory; cpu: address of this thread's CPU block; pages: address of the page table (pages.mjs);
  /// syscall(): the SYSCALL instruction at RIP has to be done; true = go on at the new RIP as if nothing happened, false = leave the run.
  constructor({modules, memory, cpu, pages, bits = 64, syscall, now = () => performance.now(), maxInstructions = 5000, onCompiled = null, warm = 0, check = false, names = false, successor = false, turn = null, onLost = null, kept = null, sweeps = true, handles = 0, packMs = 250}) {
    this.onLost = onLost;             // a page has lost the right to be written, because it has compiled code now: the other threads have to hear of it
    this.handles = handles; this.dropped = this.untidy = this.tidiedAt = 0; this.thin = []; this.packedAt = 0; this.packMs = packMs;
    this.sweeps = sweeps;             // false: code is given back by moving into a fresh Worker (host/relay.mjs)
    this.names = names;               // every region gets its guest address as a name, for profilers
    this.check = check;      // look through every module for tail calls that leave it (tests)
    this.memory = memory; this.cpu = cpu; this.pages = pages; this.rights = new Pages(memory, pages); this.bits = bits; this.now = now; this.maxInstructions = maxInstructions; this.onCompiled = onCompiled;
    this.table = new WebAssembly.Table({element: 'anyfunc', initial: 1024});
    // A unit is one compiled guest function, or a loop in one: {at, inside, slot, ranges, run, full, module, calls, pages, away, gone, void}.
    this.regions = new Map();         // guest address -> unit
    this.places = new Map();          // guest page -> Set of the modules that were made from bytes of it, also only for a copy of a called function
    this.stats = {dropped: {}, regions: 0, instructions: 0, bytes: 0, compileMs: 0, moduleMs: 0, finds: 0, steps: 0, modules: 0, live: 0, swept: 0, again: 0, most: MOST, collects: 0}; this.steps = new Map(); this.asked = new Set(); this.waiting = new Map();
    this.modules = []; this.left = []; this.sweeping = []; this.kept = 0; this.most = MOST; this.gone = new Set(); this.again = 0; this.since = 0; this.freed = 0; this.looked = {at: now(), bytes: 0}; this.sweptAt = 0;
    this.#views();
    const env = this.env = {memory, __indirect_function_table: this.table, cpu: new WebAssembly.Global({value: 'i32'}, cpu | 0), pages: new WebAssembly.Global({value: 'i32'}, pages | 0),
      wide: new WebAssembly.Global({value: 'i32'}, bits === 64 ? 1 : 0), syscall: () => this.imports.h2(),
      find: () => this.#hear(this.#find()), ask: () => this.#hear(this.#ask()), learn: (back, more) => this.#learn(back >>> 0, more >>> 0), wants_flags: at => { if (this.compiler.returns_flags(at)) this.#again(at >>> 0); }, lost_flags: () => this.#lostFlags(), missed: at => this.#missed(at >>> 0), aim: site => this.#aim(site >>> 0), math: (op, x, y) => MATH[op](x, y), now};
    this.helpers = new WebAssembly.Instance(modules.helpers, {env}).exports;
    this.compiler = new WebAssembly.Instance(modules.compiler, {env: {fetch_page: (page, to) => this.#fetch(page, to), targets: (at, to, room) => this.#targets(at >>> 0, to, room), slow: at => { const h = (at ^ at >>> 16) & 65535; return this.u8[this.cpu + SLOW + (h >> 3)] >> (h & 7) & 1; }}}).exports;
    this.compiler.init(bits === 64 ? 1 : 0, pages, 3);
    this.table.set(0, this.helpers.enter); this.table.set(1, this.helpers.stop); this.table.set(2, this.helpers.retry);
    for (let n = 3; n < this.table.length; n++) this.table.set(n, this.helpers.enter);
    const e = this.imports = {m: memory, t: this.table};
    for (let n = 0; n < HELPERS; n++) e['h' + String.fromCharCode(48 + n)] = this.helpers['h' + n];
    // code that went during the call may still be called directly by what runs now: then the run begins anew
    e.h2 = () => { this.#views(); if (this.warm) this.#sweep(); const {cleared} = this; return syscall() && !(turn && turn(this)) && this.rights.lost === this.lost && cleared === this.cleared ? 0 : 1; };
    this.warm = Math.min(warm, 65535);      // the counters have 16 bits, and what the interpreter does not know is only made anew when they are full
    this.used = null; this.cleared = 0; this.learned = new Map(); this.misses = new Map(); this.rests = new Map(); this.aimed = new Map(); this.facts = [];
    // Translations of an earlier start (kept.mjs). Where one begins, the interpreter's counter stands high from the beginning, so that it asks at the first visit;
    // `early`: visits of other addresses that share such a counter.
    this.store = warm ? kept : null; this.refused = new Map(); this.instances = new Map(); this.learnt = new Map(); this.early = new Map(); this.presets = null; this.own = 0; this.stats.taken = 0; this.stats.kept = 0; this.stats.takeMs = this.stats.readMs = this.stats.reads = this.stats.compareMs = 0; this.stats.refused = {}; this.#preset();
    if (!successor) this.adopt();     // a successor touches nothing of the thread that still runs
  }
  /// From here on the thread's block belongs to this engine.
  adopt() { this.#views(); this.view.setUint32(this.cpu + CTX.WARM, this.warm, true); this.#forget(); }    // WARM: how often an address is interpreted before it is compiled
  /// Notes from now on which units are called: each one leaves the table and comes back at its next call.
  watch() { this.used = new Set(); for (const u of this.regions.values()) { this.table.set(u.slot, this.helpers.enter); u.away = true; } }
  /// What prepare() needs to make the used units again: [address, inside], one after another (`#inside`).
  /// Who calls whom comes one after the other, so that they get into the same module.
  /// In front of them: what was learned about the program (`#know`).
  get usedList() {
    const all = this.#withCalled(this.used), list = [], stack = [];
    for (const first of [...all]) for (stack.push(first); stack.length;) { const u = stack.pop(); if (!all.delete(u)) continue; list.push(u.at, u.inside); for (let n = u.calls.length; n--;) { const v = this.regions.get(u.calls[n]); if (v && all.has(v)) stack.push(v); } }
    return Uint32Array.from([this.facts.length, ...this.facts, ...list]);
  }
  /// These units and all that they call inside their modules: such calls do not go through the table, so nobody sees them.
  #withCalled(units) {
    const all = new Set(), work = [...units];
    while (work.length) { const u = work.pop(), now = u.gone ? this.regions.get(u.at) : u; if (!now || all.has(now)) continue; all.add(now); for (const at of u.calls) { const v = u.module.at.get(at); if (v) work.push(v); } }
    return new Set([...units].filter(u => all.delete(u)).concat([...all]));
  }
  /// Gives back every module of which nothing was called since watch(). Modules of which little is in use are packed anew afterwards, a few at a time.
  trim() {
    for (const u of this.#withCalled(this.used)) u.away = false;
    const stay = [], all = [...this.sweeping.reverse(), ...this.modules]; this.sweeping = []; this.used = null; this.thin = [];
    for (const m of all) { const n = this.#inUse(m).length; if (n) { stay.push(m); if (n < m.units.length * THIN) this.thin.push(m); } else this.#leave(m); }
    this.modules = stay; this.stats.trims = (this.stats.trims ?? 0) + 1; this.#collect();
  }
  #inUse(module) { return module.units.filter(u => !u.away && !u.gone); }
  #pack() {
    const old = new Set(), units = [], {waiting} = this; let m;
    while (units.length < GROUP && (m = this.thin.pop())) if (this.modules.includes(m)) { old.add(m); units.push(...this.#inUse(m)); }
    if (units.length) { this.waiting = new Map(units.map(u => [u.at, u.inside])); this.#compile(units[0].at, units[0].inside); for (const [at, inside] of waiting) this.waiting.set(at, inside); }
    for (const m of old) this.#leave(m); this.modules = this.modules.filter(m => !old.has(m)); this.stats.packed = (this.stats.packed ?? 0) + old.size;
    if (!this.thin.length || this.freed > COLLECT_BYTES) this.#collect();
  }
  /// Compiles these units (usedList), in groups of their order; what cannot be compiled is left out.
  prepare(list, size = GROUP) {
    let n = 1; while (n <= list[0]) this.#know(list[n++], list[n++], list[n++]);
    const units = []; this.#views(); for (; n < list.length; n += 2) if (!(this.store && (this.regions.has(list[n]) || this.#fromStore(list[n])))) units.push([list[n], list[n + 1]]);
    for (let n = 0; n < units.length; n += size) { const group = units.slice(n, n + size).filter(([at]) => !this.regions.has(at)); while (group.length) { const [at, inside] = group.shift(); this.waiting = new Map(group); if (typeof this.#compile(at, inside) !== 'number') break; } this.waiting.clear(); }
  }
  #views() { if (this.buffer !== this.memory.buffer) { this.buffer = this.memory.buffer; this.view = new DataView(this.buffer); this.u8 = new Uint8Array(this.buffer); this.u32 = new Uint32Array(this.buffer); } }
  get rip() { this.#views(); return this.view.getUint32(this.cpu + CTX.RIP, true) + this.view.getUint32(this.cpu + CTX.RIP + 4, true) * 4294967296; }
  set rip(v) { this.#views(); this.view.setUint32(this.cpu + CTX.RIP, v % 4294967296, true); this.view.setUint32(this.cpu + CTX.RIP + 4, Math.floor(v / 4294967296), true); }
  get status() { return this.view.getInt32(this.cpu + CTX.STATUS, true); }
  set status(v) { this.view.setInt32(this.cpu + CTX.STATUS, v, true); }
  get fault() { return {address: this.view.getUint32(this.cpu + CTX.FAULT, true) + this.view.getUint32(this.cpu + CTX.FAULT + 4, true) * 4294967296, write: this.view.getInt32(this.cpu + CTX.FAULT_WRITE, true) !== 0}; }
  /// The guest's flags as far as they are known here (64: whoever only looks does not count as somebody who reads them).
  flags() { return this.helpers.h1(this.view.getInt32(this.cpu + CTX.CC_OP, true) | 64, this.view.getBigUint64(this.cpu + CTX.CC_A, true), this.view.getBigUint64(this.cpu + CTX.CC_B, true)); }
  #fetch(page, to) {
    this.#views();
    if (!(Atomics.load(this.u8, this.pages + page) & PAGE.EXEC)) return 0;
    if (!this.careful && this.rights.hasCode(page)) { this.own++; this.onLost?.(); }     // before the bytes are read: a store from now on is noticed
    new Uint8Array(this.compiler.memory.buffer, to, 4096).set(this.u8.subarray(page * 4096, page * 4096 + 4096));
    return 1;
  }
  #refuse(address, status) {   // RIP cannot be executed
    this.status = status; this.view.setUint32(this.cpu + CTX.FAULT, address % 4294967296, true); this.view.setUint32(this.cpu + CTX.FAULT + 4, Math.floor(address / 4294967296), true); this.view.setInt32(this.cpu + CTX.FAULT_WRITE, 0, true);
    return 1;
  }
  /// Compiled code relies on rights that it has seen. When one is gone, slot 1 ends the run, which begins anew at the same address.
  #hear(slot) { return slot && this.rights.lost !== this.lost ? 1 : slot; }
  /// What was learned about the program while it ran, for the compiler here and for the one of a successor. 1: the function called before `at` takes `more` bytes
  /// besides off the stack; 2: somebody reads the flags that the function `at` gives back (0: any); 3: flags are handed over at calls through pointers; 4: the
  /// short checks in the `more` bytes from `at` on fail often.
  #know(kind, at, more) {
    const c = this.compiler; this.facts.push(kind, at, more); if (this.store) this.store.learned(kind, at, more);
    if (kind === 1) c.pops(at, more); else if (kind === 2) c.returns_flags(at); else if (kind === 3) c.hand_flags(); else c.exact(at, more);
  }
  /// Somebody reads the flags that a function gives back (0: that any function gives back). Code that was made without them goes.
  #again(at) {
    this.#know(2, at, 0); this.stats.flags = (this.stats.flags ?? 0) + 1; const units = new Set(); if (at) for (const u of [...this.#at(at), ...this.regions.values()]) { if (u.at === at || u.inside === at) units.add(u); } else for (const m of this.#modulesAt(0, 4294967296)) for (const u of m.units) units.add(u);
    for (const u of units) if (!u.void) this.#dropWithCallers(u, 'flags');
  }
  /// Some function read flags that its caller had kept to itself (compiler/src/op.rs, cc::LOST). This one time it got none; from now on everybody hands them over.
  #lostFlags() {
    if (this.compiler.hand_flags()) return; this.#know(3, 0, 0);
    this.stats.lostFlags = (this.stats.lostFlags ?? 0) + 1; this.#again(0); console.warn(`engine: a function near ${this.rip.toString(16)} reads its caller's flags; they are handed over from now on`);
    Atomics.or(new Int32Array(this.buffer), (this.cpu + CTX.CONTROL) / 4, ANEW); this.view.setInt32(this.cpu + SAMPLES, 0, true);     // what runs now was made without them: it ends at its next call
  }
  /// The short check of the instruction at `at` did not answer: it works on the last page before a gap. Then the interpreter does the rest of the function, which
  /// costs a few microseconds; compiling it again costs milliseconds. So that is done late, and for the whole piece of code around it at once.
  #missed(at) {
    const n = (this.misses.get(at) ?? 0) + 1; this.misses.set(at, n); this.stats.missed = (this.stats.missed ?? 0) + 1; if (n !== MISSES && n % (16 * MISSES)) return;      // the second case: such code came from somewhere once more
    this.stats.exact = (this.stats.exact ?? 0) + 1;
    for (const u of this.#at(at)) { const n = u.ranges.findIndex((a, n) => n % 2 === 0 && a <= at && at < u.ranges[n + 1]); this.#know(4, u.ranges[n], u.ranges[n + 1] - u.ranges[n]); this.#dropWithCallers(u, 'exact'); }
  }
  /// A call goes somewhere else than its code expects (one of 256 such calls is looked at). Making the code anew costs as much as some hundred thousand of them,
  /// so this waits, and happens twice at most.
  #aim(site) { const n = (this.aimed.get(site) ?? 0) + 1; this.aimed.set(site, n); if (n !== AIMS && n !== 16 * AIMS) return; this.stats.aimed = (this.stats.aimed ?? 0) + 1; for (const u of this.#at(site - 1)) this.#dropWithCallers(u, 'aim'); }
  /// The units with the instruction at this address in them.
  #at(address) { return [...this.places.get(Math.floor(address / 4096)) ?? []].flatMap(m => m.units).filter(u => !u.void && u.ranges.some((a, n) => n % 2 === 0 && a <= address && address < u.ranges[n + 1])); }
  /// Where the call or jump through a pointer at `at` went (interpret.c, `went`).
  #targets(at, to, room) {
    const {u32} = this, t = (this.cpu + TARGETS) / 4 + 8 * ((at ^ at >>> TARGET_BITS) & (1 << TARGET_BITS) - 1); if (u32[t] !== at || u32[t + 5]) return 0;
    let n = 0; while (n < 4 && u32[t + 1 + n]) n++; if (n > room) return 0;
    new Uint32Array(this.compiler.memory.buffer, to, n).set(u32.subarray(t + 1, t + 1 + n)); return n;
  }
  /// A function takes more off the stack than its caller was compiled for: the caller is compiled again.
  #learn(back, more) { const n = this.learned.get(back) ?? 0; if (n >= LEARN) return; this.learned.set(back, n + 1); this.stats.learned = (this.stats.learned ?? 0) + 1; this.#know(1, back, more); for (const u of this.#at(back - 1)) this.#dropWithCallers(u, 'learn'); }
  /// The helper `enter` calls this: the table slot for RIP.
  #find() {
    this.stats.finds++;
    const rip = this.rip;
    if (rip >= 4294967296) return this.#refuse(rip, STATUS.FETCH);
    let r = this.regions.get(rip);
    if (!r) { r = this.compile(rip); if (typeof r === 'number') return this.#refuse(r === 2 ? rip : this.failedAt, r === 2 ? STATUS.UNKNOWN : STATUS.FETCH); }
    else if (r.away) { r.away = false; this.table.set(r.slot, r.run); this.used?.add(r); }
    const at = this.lookupBase + ((rip ^ rip >>> CTX.LOOKUP_BITS) & (1 << CTX.LOOKUP_BITS) - 1) * 2;
    this.u32[at] = rip; this.u32[at + 1] = r.slot;
    return r.slot;
  }
  /// The same for an address that the interpreter has counted warm. 0: it waits for others, the interpreter goes on.
  #ask() {
    const rip = this.rip;
    if (this.warm === 0 || this.regions.has(rip) || this.store && this.#fromStore(rip)) return this.#find();
    if (this.presets?.[(rip ^ rip >>> COUNT_BITS) & (1 << COUNT_BITS) - 1]) { const n = (this.early.get(rip) ?? 0) + 1; if (n < this.warm) { this.early.set(rip, n); return 0; } this.early.delete(rip); }
    const inside = this.#inside(rip);
    if (inside) {        // somewhere in a function: a loop is worth it at once, the rest of one only when it is wanted often
      const n = this.rests.get(rip) ?? (this.compiler.loops(rip) ? 0 : RESTS); this.rests.set(rip, Math.max(0, n - 1)); if (n) return this.#later(rip);
    }
    if (this.asked.has(rip) || this.waiting.size >= GROUP - 1) return this.#find();
    this.waiting.set(rip, inside); this.asked.add(rip); return this.#later(rip);
  }
  /// It is asked again after some more rounds.
  #later(rip) {
    new Uint16Array(this.buffer)[(this.cpu + COUNTS) / 2 + ((rip ^ rip >>> COUNT_BITS) & (1 << COUNT_BITS) - 1)] = Math.max(0, this.warm - AGAIN);
    return 0;
  }
  /// 0: a guest function begins at this address, that is wanted now. Otherwise the address where the function around it does, 1 when that is not known.
  #inside(rip) { const from = this.view.getUint32(this.cpu + CTX.FROM, true); return from === rip || this.compiler.is_function(rip) ? 0 : from || 1; }
  #sweep() {
    if (this.untidy > 0) { const now = this.now(); if (now - this.tidiedAt >= TIDY_MS) { this.tidiedAt = now; this.untidy -= TIDY; tidy(TIDY); } }
    if (this.thin.length) { const now = this.now(); if (now - this.packedAt >= this.packMs) { this.packedAt = now; this.#pack(); } }
    if (!this.sweeps) return;
    const now = this.now();
    if (now - this.looked.at > SWEEP_LOOK) {
      if (!this.sweeping.length && this.stats.live > 2 * this.kept + SWEEP_BYTES && this.stats.bytes - this.looked.bytes < SWEEP_QUIET) { this.sweeping = this.modules.reverse(); this.modules = []; }
      this.looked = {at: now, bytes: this.stats.bytes};
    }
    if (!this.sweeping.length || now - this.sweptAt < SWEEP_MS) return;
    this.sweptAt = now; this.#leave(this.sweeping.pop());
    if (!this.sweeping.length) this.kept = this.stats.live;
    if (!this.sweeping.length || this.freed > COLLECT_BYTES) this.#collect();
  }
  #leave(old) {
    this.dropped++; this.stats.swept++; this.stats.live -= old.bytes; this.freed += old.bytes;
    for (const unit of old.units) { if (!unit.gone) { this.gone.add(unit.at); this.#drop(unit, 'sweep'); } if (!unit.void) this.#leaves(unit); }
  }
  /// Takes a unit out of the table: nobody can enter it any more but those that call it directly. `stats.dropped`: how many instructions for which reason.
  #drop(unit, why) {
    this.stats.dropped[why] = (this.stats.dropped[why] ?? 0) + unit.instructions; if (this.store && !SAME.has(why)) { if (why === 'aim') this.learnt.set(unit.at, this.store.newest()); else this.store.learned(OLD, unit.at); }      // something was learned: what was kept before it would only be thrown away again
    unit.gone = true; if (this.regions.get(unit.at) === unit) { this.table.set(unit.slot, this.helpers.enter); this.regions.delete(unit.at); }
  }
  /// The modules with a guest page in [from, to). A module stays findable as long as its code can run: also when newer functions have taken the places of its own
  /// in the table (its other functions call them directly), and when it was given back (somebody further out may be running in it). Those of `left` go only when
  /// no compiled code runs at all, before a new run.
  #modulesAt(from, to) {
    const all = new Set(), first = Math.floor(from / 4096), end = Math.ceil(to / 4096); if (end - first > this.places.size) for (const [p, some] of this.places) { if (p >= first && p < end) for (const m of some) all.add(m); } else for (let p = first; p < end; p++) for (const m of this.places.get(p) ?? []) all.add(m);
    return all;
  }
  #forgetModules() {
    for (const m of this.left) for (const page of m.pages) { const all = this.places.get(page); if (!all) continue; all.delete(m); if (!all.size) this.places.delete(page); }
    this.left = [];
  }
  /// Nobody enters this unit any more; the last one takes its module along.
  #leaves(unit) { unit.void = true; unit.run = null; if (unit.module.units.every(u => u.void)) this.left.push(unit.module); }
  /// The same for a unit whose code must not run any more: whoever calls it directly goes too.
  #dropWithCallers(unit, why) { for (const work = [unit]; work.length;) { const u = work.pop(); if (u.void) continue; if (!u.gone) this.#drop(u, why); this.#leaves(u); for (const v of u.module.units) if (!v.void && v.calls.includes(u.at)) work.push(v); } }
  #collect() { this.freed = 0; this.stats.collects++; collect(this.memory.buffer, this.handles); if (this.handles) { this.untidy += this.dropped + 100; this.dropped = 0; } }
  /// Too much in use: the oldest modules leave
  #shrink() {
    if (this.again > this.since / 2) this.stats.most = this.most *= 1.5;
    this.again = this.since = 0;
    const all = [...this.sweeping.reverse(), ...this.modules]; let n = 0; this.sweeping = [];
    while (this.stats.live > this.most * 0.7 && n < all.length - 1) this.#leave(all[n++]);
    this.modules = all.slice(n); this.#collect();
  }
  get lookupBase() { return (this.cpu + CTX.LOOKUP) / 4; }
  /// Compiles what is wanted at an address, with everything that waits, and puts it into the table. A number: it failed (1: not executable, 2: unknown instruction).
  compile(rip) {
    this.#views(); if (this.store && this.#fromStore(rip)) return this.regions.get(rip);
    const made = this.#compile(rip, this.#inside(rip)); if (typeof made === 'number') return made;
    return this.regions.get(rip) ?? this.compile(rip);       // it has just been given up again: once more, with its flags
  }
  #compile(at, inside) {
    const t0 = this.now(), before = this.stats.moduleMs; this.waiting.delete(at);
    const group = [[at, inside], ...this.waiting]; this.waiting = new Map(); this.asked.clear();
    const made = this.#module(group, false);
    if (typeof made === 'number') return made;
    if (this.store) this.#keep(made);
    this.since += made.length; this.#register(made, this.last.length);
    for (const at of this.wants) this.#again(at);
    this.stats.compileMs += this.now() - t0 - (this.stats.moduleMs - before);
    if (this.warm && this.sweeps && this.stats.live > this.most) this.#shrink();
    return made;
  }
  /// A new module: its units get their places in the table. Kept ones do not take the place of what is there already.
  #register(made, bytes, taken = false) {
    const module = {bytes, units: [], at: new Map(), pages: new Set()}; this.modules.push(module); this.stats.live += bytes;
    for (const unit of made) {
      unit.module = module; module.units.push(unit); module.at.set(unit.at, unit);
      for (let n = 0; n < unit.ranges.length; n += 2) for (let p = Math.floor(unit.ranges[n] / 4096); p * 4096 < unit.ranges[n + 1]; p++) { unit.pages.add(p); module.pages.add(p); }
      const old = this.regions.get(unit.at); if (old && taken) { unit.gone = true; continue; }
      if (this.gone.delete(unit.at) && !taken) { this.again++; this.stats.again++; }
      if (old) this.#drop(old, 'anew');
      this.table.set(unit.slot, unit.run); this.regions.set(unit.at, unit); this.used?.add(unit);
      this.stats.regions++; if (!taken) this.stats.instructions += unit.instructions; this.onCompiled?.(unit.at, unit, unit);
    }
    for (const p of module.pages) { const all = this.places.get(p); if (all) all.add(module); else this.places.set(p, new Set([module])); }
  }
  /// Room in the table for all slots that the compiler has given out.
  #room() { const need = this.compiler.slots(); if (need > this.table.length) { const from = this.table.length; this.table.grow(Math.max(from, need - from)); for (let n = from; n < this.table.length; n++) this.table.set(n, this.helpers.enter); } }

  // ---- translations of an earlier start ----
  #preset() {
    if (!this.store) return; this.#views(); const counts = new Uint16Array(this.buffer, this.cpu + COUNTS, 1 << COUNT_BITS);
    this.store.facts((kind, at, more) => this.#know(kind, at, more));
    this.store.each(at => { const cell = (at ^ at >>> COUNT_BITS) & (1 << COUNT_BITS) - 1; (this.presets ??= new Uint8Array(1 << COUNT_BITS))[cell] = 1; counts[cell] = this.warm; });
  }
  /// Entries up to this number were made before something was learned about the function. Where its calls go is known only here: another start is glad about such code.
  #old(at) { return Math.max(this.store.old(at), this.learnt.get(at) ?? -1); }
  /// Is there a kept module with this address, and is everything that it was made from still true? Then its units are in the table afterwards.
  #fromStore(rip) {
    const kept = this.store; if (!kept.has(rip)) return false; const t0 = this.now(), older = this.#old(rip); let done = false, tried = 0;
    for (const number of kept.entries(rip, this.u8)) {
      if (number <= older || tried === 4) break; if (this.refused.get(number) === this.cleared) continue; tried++;      // other code may lie there again after the next change
      const t1 = this.now(), bytes = kept.read(number), e = bytes && unpack(bytes); this.stats.readMs += this.now() - t1; this.stats.reads++; this.stats.fetches = kept.fetches ?? 0; const why = e ? this.#take(e, number, rip) : 'damaged'; if (!why) { kept.done(number); this.stats.taken++; done = this.regions.has(rip); if (done) break; }
      this.refused.set(number, this.cleared); this.stats.refused[why] = (this.stats.refused[why] ?? 0) + 1;
    }
    this.stats.takeMs += this.now() - t0; return done;
  }
  /// While the thread waits for something: one module more of those that it needed in the last run. False: there is nothing to do at the moment.
  ahead() {
    const kept = this.store; if (!kept || this.stats.live > this.most * 0.6) return false; this.#views(); const {u8} = this;
    const number = kept.planned((at, first) => {
      if (this.regions.has(at)) return 2; if (!(Atomics.load(u8, this.pages + Math.floor(at / 4096)) & PAGE.EXEC) || at % 4096 > 4092) return 0;
      return ((u8[at] | u8[at + 1] << 8 | u8[at + 2] << 16 | u8[at + 3] << 24) ^ first) === 0 ? 1 : 0;
    });
    if (number < 0) return false; const t0 = this.now(), bytes = kept.read(number, true), e = bytes && unpack(bytes);
    if (e && !this.#take(e, number, -1)) { kept.done(number); this.stats.ahead = (this.stats.ahead ?? 0) + 1; } this.stats.aheadMs = (this.stats.aheadMs ?? 0) + this.now() - t0; return true;
  }
  /// Uses the entry for the function at `rip` (-1: for all in it), or says why not. Its functions may come from several libraries, of which one is not there yet: each is looked at by
  /// itself, and those that are right get their places, unless they call one directly that is not. The others may follow later, from the same instance.
  #take(e, number, rip) {
    const c = this.compiler, {u8} = this, wrong = new Map(), good = []; this.careful = false;
    if (e.bits !== this.bits || e.pages !== this.pages) return 'mode'; if (c.hands() && !e.hands) return 'hands';
    const t1 = this.now(); for (const u of e.units) { const why = this.#differs(u, number); if (why) wrong.set(u.at, why); } this.stats.compareMs += this.now() - t1;
    for (let more = wrong.size > 0; more;) { more = false; for (const u of e.units) if (!wrong.has(u.at) && u.calls.some(at => wrong.has(at))) { wrong.set(u.at, 'calls one of these'); more = true; } }
    if (wrong.has(rip)) return wrong.get(rip); if (wrong.size === e.units.length) return 'nothing';
    let had = this.instances.get(number);
    if (!had) {
      for (const u of e.units) { if (!u.inside) c.function(u.at); u.slot = c.slot(u.at); }
      for (let n = 0; n < e.slots.length; n += 2) { const at = e.slots[n] & 0x7FFFFFFF, slot = c.slot(e.slots[n + 1]), v = e.slots[n] >>> 31 ? JUMP - slot : slot; e.bytes[at] = v & 127 | 128; e.bytes[at + 1] = v >> 7 & 127 | 128; e.bytes[at + 2] = v >> 14 & 127; }
      this.#room(); const t0 = this.now(); if (this.check) mustStayInside(e.bytes);
      had = {functions: new WebAssembly.Instance(new WebAssembly.Module(e.bytes), {e: this.imports}).exports, slots: new Map(e.units.map(u => [u.at, u.slot])), left: e.units.length}; this.stats.moduleMs += this.now() - t0; this.stats.bytes += e.bytes.length; this.stats.modules++; this.instances.set(number, had);
    } else this.stats.later = (this.stats.later ?? 0) + 1;
    for (const u of e.units) if (!wrong.has(u.at)) good.push({...u, slot: had.slots.get(u.at), run: had.functions['f' + u.n], module: null, pages: new Set(), away: false, gone: false, void: false});
    this.#register(good, had.counted ? 0 : e.bytes.length, true); had.counted = true; if (!wrong.size) this.instances.delete(number);
    for (const at of new Set(good.flatMap(u => u.needs))) if (c.returns_flags(at)) this.#again(at);
    return '';
  }
  /// Is something not as it was when this function was made? The pages are marked before the bytes are looked at, as in #fetch.
  #differs(u, number) {
    if (number <= this.#old(u.at)) return 'learnt';
    if (!u.gives && this.compiler.gives(u.inside === 0 ? u.at : u.inside === 1 ? 0 : u.inside)) return 'gives';
    for (let n = 0; n < u.ranges.length; n += 2) for (let p = Math.floor(u.ranges[n] / 4096); p * 4096 < u.ranges[n + 1]; p++) if (!(Atomics.load(this.u8, this.pages + p) & PAGE.EXEC)) return 'not executable';
    for (let n = 0; n < u.ranges.length; n += 2) for (let p = Math.floor(u.ranges[n] / 4096); p * 4096 < u.ranges[n + 1]; p++) if (this.rights.hasCode(p)) this.onLost?.();
    const [a, b] = guestSum(this.u8, u.ranges); if (a !== u.sums[0] || b !== u.sums[1]) return 'bytes';
    return u.silent.some(at => this.compiler.reads(at) || this.compiler.gives(at) && (u.needs.includes(at) || u.needs.includes(0))) ? 'reads' : '';
  }
  /// Hands a new module over to be kept, unless guest code may have changed since it was read.
  #keep(made) {
    const {u8, last} = this, entry = pack({bits: this.bits, pages: this.pages, hands: last.hands, units: made, slots: last.slots, bytes: last}, u8);
    if (this.rights.lost - last.lost !== this.own) return;
    for (const u of made) for (let n = 0; n < u.ranges.length; n += 2) for (let p = Math.floor(u.ranges[n] / 4096); p * 4096 < u.ranges[n + 1]; p++) if (!(Atomics.load(u8, this.pages + p) & PAGE.HAS_CODE)) return;
    if (this.store.write(entry)) this.stats.kept++;
  }
  /// One module for all of these [address, inside], and the short functions that they call. A number: the first one failed; others that fail are left out.
  #module(units, careful) {
    this.careful = careful; const lost = this.rights.lost; this.own = 0;
    const c = this.compiler, made = [], wants = this.wants = []; let failed = 0; if (!careful) for (const [rip] of units) c.member(rip);
    for (let n = 0; n < units.length; n++) {
      const [at, inside] = units[n], status = c.add(at, inside, careful ? 1 : 0, this.maxInstructions), info = new Uint32Array(c.memory.buffer, c.info());
      if (!status) {
        const end = 4 + 2 * info[3], calls = end + 1 + info[end], needs = calls + 1 + info[calls], silent = needs + 1 + info[needs]; if (!careful) wants.push(...info.subarray(end + 1, calls));
        made.push({n, at, inside, slot: info[0], instructions: info[1], full: (info[2] & 1) !== 0, loop: info[2] > 1, ranges: [...info.subarray(4, end)], calls: [...info.subarray(calls + 1, needs)], needs: [...info.subarray(needs + 1, silent)], silent: [...info.subarray(silent + 1, silent + 1 + info[silent])], gives: info[silent + 1 + info[silent]] !== 0, run: null, module: null, pages: new Set(), away: false, gone: false, void: false});
      } else if (n === 0) { this.failedAt = info[0]; failed = status; break; }
      else c.missing(at);
      if (n === units.length - 1) for (let t; (t = c.extra()) !== 0;) units.push([t, 0]);
    }
    c.finish(); if (failed) { for (const [at, inside] of units.slice(1)) this.waiting.set(at, inside); return failed; }
    this.#room(); const [at, length, marks, count, hands] = new Uint32Array(c.memory.buffer, c.info(), 5);
    const bytes = new Uint8Array(c.memory.buffer, at, length), t0 = this.now();
    this.last = bytes; if (this.store) Object.assign(bytes, {slots: new Uint32Array(c.memory.buffer, marks, 2 * count), hands: hands !== 0, lost}); if (this.check) mustStayInside(bytes);
    const functions = new WebAssembly.Instance(new WebAssembly.Module(this.names ? named(bytes, units.map(u => u[0])) : bytes), {e: this.imports}).exports;
    for (const m of made) m.run = functions['f' + m.n];
    this.stats.moduleMs += this.now() - t0; this.stats.bytes += length; this.stats.modules++;
    return made;
  }
  /// One instruction at RIP with exact checks. Returns the next address, or null when it stopped (see `status`). It may store where compiled
  /// code or a watched page is; `stored` says where: [from, to) or null.
  step() {
    this.#views();
    const rip = this.rip, {view, u8, cpu} = this; let kept = this.steps.get(rip);
    if (kept && kept.bytes.some((b, n) => u8[rip + n] !== b)) kept = undefined;
    if (!kept) {
      const one = rip < 4294967296 ? this.#module([[rip, 1]], true) : 1, code = typeof one === 'number' ? one : one[0]; this.failedAt = rip < 4294967296 ? this.failedAt : rip;
      if (typeof code === 'number') { this.#refuse(code === 2 ? rip : this.failedAt, code === 2 ? STATUS.UNKNOWN : STATUS.FETCH); return null; }
      const [from, to] = code.ranges; if (this.steps.size > 512) this.steps.clear();
      this.steps.set(rip, kept = {run: code.run, bytes: u8.slice(from, to)});
    }
    this.status = 0; this.stats.steps++;
    view.setBigUint64(cpu + CTX.STORED, 0n, true); view.setBigUint64(cpu + CTX.STORED + 8, 0n, true);
    view.setInt32(cpu + CTX.CAREFUL, 1, true);
    const next = kept.run(cpu, 0, 0);
    view.setInt32(cpu + CTX.CAREFUL, 0, true);
    if (next === -1n) return null;
    if (next < -1n) return this.rip;      // it stands there already
    this.rip = Number(BigInt.asUintN(62, next));       // without the mark for unusual registers
    return this.rip;
  }
  get stored() { const to = Number(this.view.getBigUint64(this.cpu + CTX.STORED + 8, true)); return to === 0 ? null : [Number(this.view.getBigUint64(this.cpu + CTX.STORED, true)), to]; }
  /// Forgets every region (all of them: the caller has seen that code changed) or those that touch [from, to).
  #forget() { this.u32.fill(0xFFFFFFFF, this.lookupBase, this.lookupBase + (2 << CTX.LOOKUP_BITS)); }
  clear(from = 0, to = 4294967296) {
    this.#views(); this.#forget(); this.compiler.forget(); this.rests.clear();
    for (const m of this.#modulesAt(from, to)) {
      if (!m.units.some(u => u.ranges.some((a, n) => n % 2 === 0 && a < to && from < u.ranges[n + 1]))) continue;
      this.cleared++; for (const u of m.units) if (!u.void) { if (!u.gone) this.#drop(u, 'clear'); this.#leaves(u); }
    }
  }
  /// Runs until something needs the outside. Returns the status; 0: the control word is set.
  run() { this.#views(); if (this.left.length) this.#forgetModules(); this.stats.runs = (this.stats.runs ?? 0) + 1; this.stats.rounds = this.view.getUint32(this.cpu + 3276, true); this.stats.passed = this.view.getUint32(this.cpu + 3308, true); this.status = 0;
    for (;;) { this.lost = this.rights.lost; const status = this.helpers.run(this.cpu), old = Atomics.and(new Int32Array(this.memory.buffer), (this.cpu + CTX.CONTROL) / 4, ~ANEW); if (old !== ANEW || status !== 0) return status; }
  }
}
