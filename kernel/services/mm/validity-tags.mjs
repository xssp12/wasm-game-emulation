// validity tags.
// A validity word holds the tag of the install it belongs to; the unit entry guard tests `word == tag`. A tag is issued once per
// install, from a counter that only increases. 0 is reserved for "cleared". The counter never wraps by itself: at the limit the
// next request is refused with VALIDITY_TAG_EXHAUSTED. The only way to start again from 1 is `recycle`, which refuses unless every
// holder of an issued tag has been quiesced and the epoch has advanced beyond every epoch seen. The tags here are pure bookkeeping: the quiesce and the epoch bump
// are the broker's and the loop's; this class refuses to reuse a tag without evidence that they happened.
export const TAG_LIMIT = 0xFFFFFFFF;

export class ValidityTagError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'ValidityTagError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
    Object.assign(this, detail);
  }
}

const isEpoch = value => Number.isSafeInteger(value) && value >= 0;

export class ValidityTags {
  #limit;
  #next = 1;
  #generation = 0;
  #epoch = 0;
  #holders = new Map();
  #closed = false;
  constructor({limit = TAG_LIMIT} = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > TAG_LIMIT) throw new RangeError('tag limit must be 1 to 0xFFFFFFFF');
    this.#limit = limit;
  }
  get generation() {return this.#generation;}
  get issued() {return this.#next - 1;}
  get exhausted() {return this.#next > this.#limit;}
  get epoch() {return this.#epoch;}
  get closed() {return this.#closed;}
  // holder: an opaque key for whoever may keep running a module with the tag (a Worker); epoch: the broker's epoch at the install.
  allocate(holder, epoch) {
    if (this.#closed) throw new ValidityTagError('VALIDITY_TAG_CLOSED', 'validity tags of a dropped space');
    if (!isEpoch(epoch) || epoch < this.#epoch) throw new ValidityTagError('VALIDITY_TAG_EPOCH', 'epoch is not a non-decreasing safe integer', {epoch});
    if (this.#next > this.#limit) throw new ValidityTagError('VALIDITY_TAG_EXHAUSTED', 'validity tags exhausted; recycle needs quiesced holders and an advanced epoch', {limit: this.#limit});
    const tag = this.#next++;
    this.#epoch = epoch;
    this.#holders.set(holder, (this.#holders.get(holder) ?? 0) + 1);
    return tag;
  }
  // The holder has dropped one issued tag (the instance is gone). A holder with no tag left needs no quiesce at a recycle.
  release(holder) {
    const count = this.#holders.get(holder);
    if (count === undefined) return false;
    if (count <= 1) this.#holders.delete(holder); else this.#holders.set(holder, count - 1);
    return true;
  }
  holders() {return [...this.#holders.keys()];}
  // Start again from tag 1. quiesced: the holders the caller has quiesced; epoch: the epoch after the clear that went with it.
  recycle({quiesced, epoch}) {
    if (this.#closed) throw new ValidityTagError('VALIDITY_TAG_CLOSED', 'validity tags of a dropped space');
    const done = new Set(quiesced);
    const missing = [...this.#holders.keys()].filter(holder => !done.has(holder));
    if (missing.length) throw new ValidityTagError('VALIDITY_TAG_RECYCLE_REFUSED', 'holders not quiesced', {reason: 'HOLDERS_NOT_QUIESCED', missing});
    if (!isEpoch(epoch) || !(epoch > this.#epoch)) throw new ValidityTagError('VALIDITY_TAG_RECYCLE_REFUSED', 'epoch has not advanced', {reason: 'EPOCH_NOT_ADVANCED', epoch, seen: this.#epoch});
    this.#holders.clear();
    this.#next = 1;
    this.#generation++;
    this.#epoch = epoch;
    return this.#generation;
  }
  close() {
    this.#closed = true;
    this.#holders.clear();
  }
}
