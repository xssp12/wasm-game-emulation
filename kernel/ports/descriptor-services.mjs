// Orchestrates the original core table. No descriptor table exists in this package.
const LIMIT = 65536;
const integer = value => Number.isSafeInteger(value);
const status = value => integer(value) && value <= 0 && value >= -4095;
const token = () => Object.freeze(Object.create(null));
const outcome = (value, fields = {}) => Object.freeze({status: value, ...fields});
const opaque = value => !!value && typeof value === 'object' && Object.isFrozen(value) &&
 Reflect.ownKeys(value).length === 0 && [null, Object.prototype].includes(Object.getPrototypeOf(value));

export class DescriptorServiceError extends Error {
 constructor(code, phase = 'admission', effect = 'none') {
  super(`descriptor services: ${code}`);
  this.name = 'DescriptorServiceError';this.code = code;this.phase = phase;this.effect = effect;
  Object.freeze(this);
 }
}

function descriptionFacts(raw, description) {
 if (!raw || typeof raw.kind !== 'string' || !Number.isFinite(raw.offset) ||
     !integer(raw.statusFlags) || typeof raw.pathOnly !== 'boolean' ||
     ![0, 1, 2, 3, null].includes(raw.accessMode) ||
     !(raw.inode === null || opaque(raw.inode)) || !opaque(description)) {
  throw new DescriptorServiceError('BAD_RECORD');
 }
 return {description, inode: raw.inode, kind: raw.kind, offset: raw.offset,
  statusFlags: raw.statusFlags, pathOnly: raw.pathOnly, accessMode: raw.accessMode};
}

class DescriptorEngine {
 constructor(isCurrent, core, copy) {
  this.isCurrent = isCurrent;this.core = core;this.copy = copy;
  this.reservations = new WeakMap();this.views = new WeakMap();
  this.pending = new Set();this.held = new Map();
  this.closed = false;this.poisoned = false;this.busy = false;this.finished = null;
 }
 current() {
  if (this.closed) throw new DescriptorServiceError('CLOSED');
  if (this.isCurrent() !== true) throw new DescriptorServiceError('STALE_CONTEXT');
 }
 operation(action) {
  this.current();
  if (this.poisoned) throw new DescriptorServiceError('POISONED');
  if (this.busy) throw new DescriptorServiceError('BUSY');
  this.busy = true;
  try {return action();} finally {this.busy = false;}
 }
 call(method, args = [], effect = 'none') {
  try {return this.core[method](...args);}
  catch {this.poisoned = true;throw new DescriptorServiceError('PROVIDER_FAILED', method, effect);}
 }
 limit() {
  const bound = this.call('limit');
  if (!integer(bound) || bound < 0 || bound > LIMIT) throw new DescriptorServiceError('LIMIT_UNBOUND');
  return bound;
 }
 reserve(count, minimum) {
  if (!integer(count) || count < 1 || count > LIMIT || !integer(minimum) || minimum < 0 || minimum >= LIMIT) {
   return outcome(-22);
  }
  const bound = this.limit();
  if (count > bound - minimum) return outcome(-24);
  const raw = this.call('reserve', [count, minimum]);
  if (status(raw) && raw < 0) return outcome(raw);
  if (!raw || !raw.token || typeof raw.token !== 'object' || !Array.isArray(raw.fds) ||
      raw.fds.length !== count || raw.fds.some((fd, n) => !integer(fd) || fd < minimum || fd >= bound ||
       n > 0 && fd <= raw.fds[n - 1])) throw new DescriptorServiceError('BAD_RESERVATION');
  const item = {original: raw.token, fds: Object.freeze([...raw.fds]), state: 'pending'};
  const receipt = token();this.reservations.set(receipt, item);this.pending.add(item);
  return outcome(0, {reservation: receipt, fds: item.fds});
 }
 originalReservation(receipt) {
  const item = receipt && typeof receipt === 'object' ? this.reservations.get(receipt) : null;
  if (!item) throw new DescriptorServiceError('FOREIGN_RESERVATION');
  if (item.state !== 'pending') throw new DescriptorServiceError('RESERVATION_STATE');
  return item;
 }
 cancelItem(item) {
  try {
   if (this.core.cancel(item.original) !== 0) throw Error('cancel failed');
   item.state = 'canceled';this.pending.delete(item);
  } catch {
   item.state = 'uncertain';this.poisoned = true;
   throw new DescriptorServiceError('CANCEL_FAILED', 'cancel', 'uncertain');
  }
  return 0;
 }
 install(receipt, descriptions, {closeOnExec = false, outputAddress = null} = {}) {
  const item = this.originalReservation(receipt);
  if (!Array.isArray(descriptions) || descriptions.length !== item.fds.length ||
      typeof closeOnExec !== 'boolean') return outcome(-22);
  for (const description of descriptions) {
   if (!opaque(description) || this.call('ownsDescription', [description]) !== true) {
    throw new DescriptorServiceError('FOREIGN_DESCRIPTION');
   }
  }
  // Existing high FDs stay usable, but lowered limits reject any unpublished reservation.
  const bound = this.limit();
  if (item.fds.some(fd => fd >= bound)) {this.cancelItem(item);return outcome(-24);}
  if (this.call('validateReservation', [item.original]) !== true) throw new DescriptorServiceError('STALE_RESERVATION');
  const prepared = this.call('prepare', [item.original, [...descriptions], closeOnExec], 'uncertain');
  if (!status(prepared)) throw new DescriptorServiceError('BAD_PREPARATION');
  if (prepared < 0) {this.cancelItem(item);return outcome(prepared);}
  // Original preparation can change limits/revisions; admit again before guest output.
  this.current();
  if (item.fds.some(fd => fd >= this.limit())) {this.cancelItem(item);return outcome(-24);}
  if (this.call('validateReservation', [item.original]) !== true) throw new DescriptorServiceError('STALE_RESERVATION');
  if (outputAddress !== null) {
   if (!this.copy) throw new DescriptorServiceError('COPY_UNBOUND');
   const bytes = new Uint8Array(item.fds.length * 4), view = new DataView(bytes.buffer);
   item.fds.forEach((fd, n) => view.setUint32(n * 4, fd, true));
   let copied;
   try {copied = this.copy.copyOut(outputAddress, bytes);}
   catch (error) {
    this.poisoned = true;
    throw new DescriptorServiceError('COPY_FAILED', 'output', error.effect || 'uncertain');
   }
   if (!status(copied)) throw new DescriptorServiceError('BAD_COPY_RESULT', 'output', 'uncertain');
   if (copied < 0) {this.cancelItem(item);return outcome(copied);}
  }
  this.current();
  // Core preparation must make this allocation-free publication infallible.
  try {
   if (this.core.publish(item.original) !== 0) throw Error('publication failed');
  } catch {
   item.state = 'uncertain';this.poisoned = true;
   throw new DescriptorServiceError('PUBLISH_FAILED', 'publish', 'uncertain');
  }
  item.state = 'installed';this.pending.delete(item);
  return outcome(0, {fds: item.fds});
 }
 lookup(fd) {
  if (!integer(fd) || fd < 0 || fd >= LIMIT) return -9;
  const raw = this.call('lookup', [fd]);
  if (!raw) return -9;
  const description = raw.description;
  if (this.call('ownsDescription', [description]) !== true) throw new DescriptorServiceError('FOREIGN_DESCRIPTION');
  if (!integer(raw.generation) || raw.generation < 1 || raw.generation > 0xffffffff ||
      typeof raw.closeOnExec !== 'boolean') throw new DescriptorServiceError('BAD_RECORD');
  const facts = descriptionFacts(raw, description);
  if (!this.held.has(description)) {
   const retained = this.call('retain', [description], 'uncertain');
   if (!status(retained)) throw new DescriptorServiceError('BAD_RETAIN_RESULT');
   if (retained < 0) return retained;
   this.held.set(description, 'held');
  }
  const view = Object.freeze({fd, generation: raw.generation, closeOnExec: raw.closeOnExec, ...facts});
  this.views.set(view, {fd, generation: raw.generation, description});return view;
 }
 originalView(view) {
  const held = view && typeof view === 'object' ? this.views.get(view) : null;
  if (!held) throw new DescriptorServiceError('FOREIGN_VIEW');
  return held;
 }
 inspect(view) {
  const held = this.originalView(view);
  return Object.freeze(descriptionFacts(this.call('inspect', [held.description]), held.description));
 }
 attached(view) {
  const held = this.originalView(view), current = this.call('lookup', [held.fd]);
  return !!current && current.description === held.description && current.generation === held.generation;
 }
 retire(fd) {
  const view = this.lookup(fd);
  if (typeof view === 'number') return view;
  const result = this.call('retire', [fd, view.generation], 'uncertain');
  if (!result || !status(result.status) || typeof result.detached !== 'boolean' ||
      result.status === 0 && !result.detached) throw new DescriptorServiceError('BAD_RETIRE_RESULT');
  return result.status;
 }
 duplicate(fd, {minimum = 0, closeOnExec = false} = {}) {
  // Native fcntl: source EBADF precedes minimum validation and EMFILE.
  const original = this.lookup(fd);
  if (typeof original === 'number') return outcome(original);
  if (!integer(minimum) || minimum < 0 || minimum >= this.limit() || typeof closeOnExec !== 'boolean') {
   return outcome(-22);
  }
  const allocated = this.reserve(1, minimum);
  return allocated.status ? allocated : this.install(allocated.reservation, [original.description], {closeOnExec});
 }
 finish() {
  if (this.finished) return this.finished;
  if (this.busy) throw new DescriptorServiceError('BUSY');
  this.closed = true;
  let canceled = 0, released = 0, uncertain = false;
  for (const item of this.pending) {
   if (item.state === 'uncertain') {uncertain = true;continue;}
   try {this.cancelItem(item);canceled++;} catch {uncertain = true;}
  }
  for (const [description, state] of this.held) {
   if (state !== 'held') {uncertain = true;continue;}
   try {
    if (this.core.release(description) !== 0) throw Error('release failed');
    this.held.set(description, 'released');released++;
   } catch {this.held.set(description, 'uncertain');uncertain = true;}
  }
  this.finished = Object.freeze({uncertain, canceledReservations: canceled, releasedDescriptions: released});
  return this.finished;
 }
}

export function createDescriptorServices({isCurrent, core, checkedGuestCopy = null} = {}) {
 const methods = ['limit', 'reserve', 'validateReservation', 'ownsDescription', 'prepare', 'publish',
  'cancel', 'lookup', 'retain', 'release', 'inspect', 'retire'];
 if (typeof isCurrent !== 'function' || !core || methods.some(name => typeof core[name] !== 'function') ||
     checkedGuestCopy !== null && typeof checkedGuestCopy.copyOut !== 'function') {
  throw new TypeError('descriptor binding');
 }
 const engine = new DescriptorEngine(isCurrent, core, checkedGuestCopy);
 const service = Object.freeze({
  allocate: ({count = 1, minimum = 0} = {}) => engine.operation(() => engine.reserve(count, minimum)),
  install: (...args) => engine.operation(() => engine.install(...args)),
  cancel: receipt => engine.operation(() => engine.cancelItem(engine.originalReservation(receipt))),
  lookup: fd => engine.operation(() => engine.lookup(fd)),
  inspect: view => engine.operation(() => engine.inspect(view)),
  attached: view => engine.operation(() => engine.attached(view)),
  access: view => engine.operation(() => engine.inspect(view).pathOnly ? -9 : 0),
  retire: fd => engine.operation(() => engine.retire(fd)),
  duplicate: (...args) => engine.operation(() => engine.duplicate(...args))
 });
 return Object.freeze({service, finish: () => engine.finish()});
}
