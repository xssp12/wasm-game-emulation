// a null coordinator takes the original direct path before allocating a callback.
// Fixed rings: many submitters, one consumer; page ring has a single writer.
import { createThreadHelperSharedWorkV1, sharedHelperAtomics, sharedHelperWait } from './shared-helper-work.mjs';
import { H, C, CELL_WORDS, OFFSETS } from './layout.mjs';
import { generation, phase, PHASE } from './state.mjs';
const RETIRED = -2147483648;
export function ringDoorbell(words, atomics = Atomics) {
  atomics.add(words, H.doorbell, 1); atomics.notify(words, H.doorbell, 1);
}
export class SubmissionRing {
  constructor(view, atomics = Atomics, {
    stallMs = 500, nowMs = () => performance.now(), expired = () => {}, sharedWork = null
  } = {}) {
    this.words = view.words;
    if(sharedWork!==null)Object.defineProperty(this,'sharedWork',{
      value:createThreadHelperSharedWorkV1(sharedWork),writable:true,configurable:true,enumerable:true});
    // CAS attempts are separate units; reserve's unbounded retry loop stays outside.
    this.atomics = sharedHelperAtomics(sharedWork, atomics);
    this.stallMs = Math.min(500, Math.max(1, stallMs)); this.nowMs = nowMs; this.stallUntil = Infinity;
    this.expired = expired; this.stalledTicket = -1; this.stalls = 0; this.abandoned = 0;
    // Null instances avoid wrapper forwarding; guarded entry checks remain intact.
    if(this.sharedWork)this.reserve=GUARDED_RING.reserve;
    this.failure = { code: 'CLAIM_RETIRED', cell: -1, generation: 0, ticket: 0 };
  }
  reserve(cellToken = 0, gen = 0) {
    // Contention retries are not a bounded unit, even when a caller nests us.
    return (this.sharedWork ?
   sharedHelperWait(this.sharedWork, () => this.reserveOutside(cellToken, gen)) :
   this.reserveOutside(cellToken, gen));
  }
  reserveOutside(cellToken, gen) {
    for (;;) {
      const head = this.atomics.load(this.words, H.ringHead);
      const tail = this.atomics.load(this.words, H.ringTail);
      if (((tail - head) >>> 0) >= 2048) {
        if (head !== this.atomics.load(this.words, H.ringHead)) continue;
        return -1;
      }
      if (tail !== this.atomics.load(this.words, H.ringTail)) continue;
      const at = OFFSETS.submission / 4 + (tail & 2047), claimed = this.atomics.load(this.words, at);
      if (claimed !== 0) {
        // Helping is valid only inside the current live ticket window.
        if (((tail - this.atomics.load(this.words, H.ringHead)) >>> 0) >= 2048) {
          if (tail !== this.atomics.load(this.words, H.ringTail)) continue;
          return -1;
        }
        if (claimed === RETIRED) continue;
        if (claimed > 0) {
          if (tail !== this.atomics.load(this.words, H.ringTail) || head !== this.atomics.load(this.words, H.ringHead)) continue;
          return -1;
        }
        this.atomics.compareExchange(this.words, H.ringTail, tail, (tail + 1) | 0); continue;
      }
      if (cellToken) {
        const base = OFFSETS.cells / 4 + (cellToken - 1) * CELL_WORDS;
        if (gen && generation(this.atomics.load(this.words, base)) !== gen) return -1;
        this.atomics.store(this.words, base + C.claimTicket, tail);
        this.atomics.store(this.words, base + C.claimGeneration, gen);
      }
      const marker = cellToken ? -cellToken : -2048;
      // The claim precedes tail publication; another submitter can help its tail.
      if (this.atomics.compareExchange(this.words, at, 0, marker) !== 0) continue;
      // A previous producer may have used and retired this slot after our reads.
      if (((tail - this.atomics.load(this.words, H.ringHead)) >>> 0) >= 2048) {
        this.atomics.compareExchange(this.words, at, marker, 0); continue;
      }
      this.atomics.compareExchange(this.words, H.ringTail, tail, (tail + 1) | 0);
      return tail >>> 0;
    }
  }
  commit(ticket, cellToken, gen = 0) {
    if (!Number.isInteger(ticket) || ticket < 0 || cellToken < 1 || cellToken > 1024) return -22;
    const head = this.atomics.load(this.words, H.ringHead), tail = this.atomics.load(this.words, H.ringTail);
    if (((ticket - head) >>> 0) >= ((tail - head) >>> 0)) return -11;
    const at = OFFSETS.submission / 4 + (ticket & 2047), marker = this.atomics.load(this.words, at);
    if (marker !== -2048 && marker !== -cellToken) return -11;
    if (gen) {
      const base = OFFSETS.cells / 4 + (cellToken - 1) * CELL_WORDS;
      if (generation(this.atomics.load(this.words, base)) !== gen ||
          (this.atomics.load(this.words, base + C.claimTicket) >>> 0) !== ticket) return -11;
    }
    // A reclaimed marker must never be restored by a delayed publisher.
    if (this.atomics.compareExchange(this.words, at, marker, cellToken) !== marker) return -11;
    ringDoorbell(this.words, this.atomics);
    return 0;
  }
  push(cellToken, gen = 0) {
    if (!Number.isInteger(cellToken) || cellToken < 1 || cellToken > 1024) return -22;
    for (let attempt = 0; attempt < 64; attempt++) {
      const ticket = this.reserve(cellToken, gen);
      if (ticket < 0) return -28;
      const status = this.commit(ticket, cellToken, gen);
      if (status !== -11) return status;
      if (gen) {
        const base = OFFSETS.cells / 4 + (cellToken - 1) * CELL_WORDS;
        const state = this.atomics.load(this.words, base);
        if (generation(state) !== gen || phase(state) === PHASE.STOPPED) return -125;
      }
    }
    return -11;
  }
  pop() {
    const head = this.atomics.load(this.words, H.ringHead);
    if (head === this.atomics.load(this.words, H.ringTail)) {
      const claimed = this.atomics.load(this.words, OFFSETS.submission / 4 + (head & 2047));
      if (claimed >= 0 || claimed === RETIRED) return 0;
      this.atomics.compareExchange(this.words, H.ringTail, head, (head + 1) | 0);
    }
    const at = OFFSETS.submission / 4 + (head & 2047), token = this.atomics.load(this.words, at);
    if (token <= 0) {
      if (this.stalledTicket !== (head >>> 0)) { this.stalledTicket = head >>> 0; this.stalls = 0; this.stallUntil = this.nowMs() + this.stallMs; }
      const cell = token < 0 && token !== -2048 ? -token - 1 : -1;
      const base = OFFSETS.cells / 4 + cell * CELL_WORDS;
      const state = cell < 0 ? 0 : this.atomics.load(this.words, base);
      const claimGen = cell < 0 ? 0 : this.atomics.load(this.words, base + C.claimGeneration) >>> 0;
      const dead = cell >= 0 && (phase(state) === PHASE.STOPPED || phase(state) === PHASE.FREE || (claimGen !== 0 && generation(state) !== claimGen));
      this.stalls++;
      if (!dead && this.nowMs() < this.stallUntil) return 0;
      if (this.atomics.compareExchange(this.words, at, token, RETIRED) !== token) return 0;
      this.atomics.store(this.words, H.ringHead, (head + 1) | 0); this.abandoned++;
      this.atomics.compareExchange(this.words, at, RETIRED, 0);
      this.failure.cell = cell; this.failure.ticket = head >>> 0;
      this.failure.code = dead ? (phase(state)===PHASE.STOPPED&&(!claimGen||generation(state)===claimGen)?'CLAIM_STOPPED':'CLAIM_RETIRED') : 'CLAIM_RETRY';
      this.failure.generation = cell < 0 ? 0 : this.atomics.load(this.words, base + C.claimGeneration) >>> 0;
      this.stalls = 0; this.stallUntil = Infinity;
      this.expired(this.failure); ringDoorbell(this.words, this.atomics); return 0;
    }
    if (this.atomics.compareExchange(this.words, at, token, RETIRED) !== token) return 0;
    this.atomics.store(this.words, H.ringHead, (head + 1) | 0);
    this.atomics.compareExchange(this.words, at, RETIRED, 0);
    this.stalls = 0; this.stalledTicket = -1;
    return token;
  }
}
export class PageRing {
  constructor(view, atomics = Atomics) { this.words = view.words; this.atomics = atomics; this.argument = 0; }
  push(kind, argument) {
    if (!Number.isInteger(kind) || kind <= 0) return -22;
    const tail = this.atomics.load(this.words, H.pageTail);
    if (((tail - this.atomics.load(this.words, H.pageHead)) >>> 0) >= 256) return -28;
    const at = OFFSETS.page / 4 + 2 * (tail & 255);
    this.words[at] = kind; this.words[at + 1] = argument;
    this.atomics.store(this.words, H.pageTail, (tail + 1) | 0);
    ringDoorbell(this.words, this.atomics); return 0;
  }
  pop() {
    const head = this.atomics.load(this.words, H.pageHead);
    if (head === this.atomics.load(this.words, H.pageTail)) return 0;
    const at = OFFSETS.page / 4 + 2 * (head & 255), kind = this.words[at];
    this.argument = this.words[at + 1];
    this.atomics.store(this.words, H.pageHead, (head + 1) | 0);
    return kind;
  }
}

const DIRECT_RING=Object.freeze({
  reserve(cellToken = 0, gen = 0) {
    for (;;) {
      const head = this.atomics.load(this.words, H.ringHead);
      const tail = this.atomics.load(this.words, H.ringTail);
      if (((tail - head) >>> 0) >= 2048) {
        if (head !== this.atomics.load(this.words, H.ringHead)) continue;
        return -1;
      }
      if (tail !== this.atomics.load(this.words, H.ringTail)) continue;
      const at = OFFSETS.submission / 4 + (tail & 2047), claimed = this.atomics.load(this.words, at);
      if (claimed !== 0) {
        // Helping is valid only inside the current live ticket window.
        if (((tail - this.atomics.load(this.words, H.ringHead)) >>> 0) >= 2048) {
          if (tail !== this.atomics.load(this.words, H.ringTail)) continue;
          return -1;
        }
        if (claimed === RETIRED) continue;
        if (claimed > 0) {
          if (tail !== this.atomics.load(this.words, H.ringTail) || head !== this.atomics.load(this.words, H.ringHead)) continue;
          return -1;
        }
        this.atomics.compareExchange(this.words, H.ringTail, tail, (tail + 1) | 0); continue;
      }
      if (cellToken) {
        const base = OFFSETS.cells / 4 + (cellToken - 1) * CELL_WORDS;
        if (gen && generation(this.atomics.load(this.words, base)) !== gen) return -1;
        this.atomics.store(this.words, base + C.claimTicket, tail);
        this.atomics.store(this.words, base + C.claimGeneration, gen);
      }
      const marker = cellToken ? -cellToken : -2048;
      // The claim precedes tail publication; another submitter can help its tail.
      if (this.atomics.compareExchange(this.words, at, 0, marker) !== 0) continue;
      // A previous producer may have used and retired this slot after our reads.
      if (((tail - this.atomics.load(this.words, H.ringHead)) >>> 0) >= 2048) {
        this.atomics.compareExchange(this.words, at, marker, 0); continue;
      }
      this.atomics.compareExchange(this.words, H.ringTail, tail, (tail + 1) | 0);
      return tail >>> 0;
    }
  }
});
const GUARDED_RING=Object.freeze(Object.fromEntries(Object.keys(DIRECT_RING).map(name=>
 [name,SubmissionRing.prototype[name]])));
for(const [name,value] of Object.entries(DIRECT_RING))
 Object.defineProperty(SubmissionRing.prototype,name,{value,writable:true,configurable:true});

Object.defineProperty(SubmissionRing.prototype,'sharedWork',{value:null,writable:false,configurable:false});
