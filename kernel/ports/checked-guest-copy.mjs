// Copies are request-scoped. They never mint asynchronous source/native authority.
const ADDRESS_LIMIT = 4294967296;
const typedPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const nativeLength = Object.getOwnPropertyDescriptor(typedPrototype, 'length').get;
const nativeBuffer = Object.getOwnPropertyDescriptor(typedPrototype, 'buffer').get;
const nativeSet = Uint8Array.prototype.set;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const copied = (status, bytes = null) => Object.freeze({status, bytes});

export class CheckedCopyError extends Error {
 constructor(code, effect = 'none', written = 0, cleanup = 'none') {
  super(`checked guest copy: ${code}`);
  this.name = 'CheckedCopyError';
  this.code = code;
  this.effect = effect;
  this.written = written;
  this.cleanup = cleanup;
  Object.freeze(this);
 }
}

function snapshotPayload(source, limit) {
 try {
  if (!(source instanceof Uint8Array)) return null;
  const length = nativeLength.call(source);
  if (length > limit || !(nativeBuffer.call(source) instanceof ArrayBuffer)) return null;
  const output = new Uint8Array(length);
  nativeSet.call(output, source);
  return output;
 } catch {return null;}
}

function snapshotRanges(records) {
 if (!Array.isArray(records)) throw new CheckedCopyError('BAD_LEASE');
 let end = 0;
 return records.map(record => {
  const {start, end: stop, owner, prot} = record;
  if (!integer(start) || !integer(stop) || start < end || start >= stop || stop > ADDRESS_LIMIT ||
      !Number.isInteger(prot) || prot < 0 || prot > 7) throw new CheckedCopyError('BAD_LEASE');
  end = stop;
  return {start, end: stop, owner, prot};
 });
}

function mappedPrefix(ranges, owner, address, length, permission) {
 const stop = address + length;
 let next = address;
 for (const range of ranges) {
  if (range.end <= next) continue;
  // x86 data pages: write permission implies readable, but never implies owner access.
  const effective = range.prot | ((range.prot & 2) ? 1 : 0);
  if (range.start > next || range.owner !== owner || !(effective & permission)) break;
  next = Math.min(stop, range.end);
  if (next === stop) return length;
 }
 return next - address;
}

class CopyEngine {
 constructor({owner, isCurrent, acquire, maxBytes}) {
  this.owner = owner;
  this.isCurrent = isCurrent;
  this.acquire = acquire;
  this.maxBytes = maxBytes;
  this.busy = false;
  this.poisoned = false;
 }

 current() {
  if (this.isCurrent() !== true) throw new CheckedCopyError('STALE_CONTEXT');
 }

 operation(action) {
  if (this.poisoned) throw new CheckedCopyError('POISONED');
  if (this.busy) throw new CheckedCopyError('BUSY');
  this.busy = true;
  try {this.current(); return action();}
  finally {this.busy = false;}
 }

 validPointer(address, length) {
  return integer(address) && address < ADDRESS_LIMIT && address <= ADDRESS_LIMIT - length;
 }

 beforeEffect(lease) {
  this.current();
  if (lease.validate() !== true) throw new CheckedCopyError('STALE_LEASE');
 }

 withLease(address, length, direction, kind, action) {
  let lease;
  try {lease = this.acquire(Object.freeze({owner: this.owner, address, length, direction, kind}));}
  catch {this.poisoned = true; throw new CheckedCopyError('ACQUIRE_FAILED');}
  if (lease === null) return -14;
  const journal = {written: 0, acted: false};
  let answer, failure, release;
  try {
   release = lease?.release;
   if (typeof release !== 'function' || typeof lease.validate !== 'function' ||
       !(lease.buffer instanceof ArrayBuffer || lease.buffer instanceof SharedArrayBuffer) ||
       (lease.onWrite !== undefined && typeof lease.onWrite !== 'function')) {
    throw new CheckedCopyError('BAD_LEASE');
   }
   this.beforeEffect(lease);
   const view = new Uint8Array(lease.buffer);
   const ranges = snapshotRanges(lease.ranges);
   answer = action({lease, view, ranges, journal, shared: lease.buffer instanceof SharedArrayBuffer});
  } catch (error) {
   failure = error instanceof CheckedCopyError ? error :
    new CheckedCopyError('EFFECT_FAILED', journal.written ? 'uncertain' : 'none', journal.written);
   if (!['STALE_CONTEXT', 'STALE_LEASE'].includes(failure.code)) this.poisoned = true;
  }
  // A failed admission still ends the original borrow; no timeout can replace release.
  try {
   if (typeof release !== 'function') {
    this.poisoned = true;
    failure = new CheckedCopyError(failure?.code || 'BAD_LEASE', failure?.effect || 'none',
     journal.written, 'uncertain');
   } else if (release.call(lease) !== undefined) throw Error('borrow not released');
  } catch {
   this.poisoned = true;
   failure = new CheckedCopyError('RELEASE_FAILED', journal.acted ? 'acted' :
    journal.written ? 'uncertain' : 'none', journal.written, 'uncertain');
  }
  if (failure) throw failure;
  return answer;
 }

 read(scope, address) {
  // SC accesses retain strict x86-TSO; no plain shared typed-array fast path.
  return scope.shared ? Atomics.load(scope.view, address) : scope.view[address];
 }

 copyIn(address, length) {
  return this.operation(() => {
   if (!integer(length) || length > this.maxBytes) return copied(-22);
   if (!this.validPointer(address, length)) return copied(-14);
   if (!length) return copied(0, new Uint8Array(0));
   if (!address) return copied(-14);
   const answer = this.withLease(address, length, 'read', 'copy-in', scope => {
    if (address + length > scope.view.length ||
        mappedPrefix(scope.ranges, this.owner, address, length, 1) !== length) return -14;
    this.beforeEffect(scope.lease);
    const bytes = new Uint8Array(length);
    for (let n = 0; n < length; n++) bytes[n] = this.read(scope, address + n);
    return bytes;
   });
   return typeof answer === 'number' ? copied(answer) : copied(0, answer);
  });
 }

 copyOut(address, source) {
  return this.operation(() => {
   const payload = snapshotPayload(source, this.maxBytes);
   if (!payload) return -22;
   const length = payload.length;
   if (!this.validPointer(address, length)) return -14;
   if (!length) return 0;
   if (!address) return -14;
   return this.withLease(address, length, 'write', 'copy-out', scope => {
    // admit every byte before the first guest-visible store.
    if (address + length > scope.view.length ||
        mappedPrefix(scope.ranges, this.owner, address, length, 2) !== length) return -14;
    if (typeof scope.lease.prepareWrite !== 'function') throw new CheckedCopyError('BAD_LEASE');
    let admitted;
    try {admitted = scope.lease.prepareWrite(address, length);}
    catch {throw new CheckedCopyError('PREPARE_FAILED');}
    if (!Number.isSafeInteger(admitted) || admitted > 0 || admitted < -4095) {
     throw new CheckedCopyError('BAD_PREPARE_RESULT');
    }
    // Preserve original allocator refusal, such as ENOMEM; no store has happened yet.
    if (admitted < 0) return admitted;
    this.beforeEffect(scope.lease);
    for (let n = 0; n < length; n++) {
     if (scope.shared) Atomics.store(scope.view, address + n, payload[n]);
     else scope.view[address + n] = payload[n];
     scope.journal.written++;
    }
    scope.journal.acted = true;
    if (scope.lease.onWrite) {
     try {if (scope.lease.onWrite(address, length) !== undefined) throw Error('nonvoid write notification');}
     catch {throw new CheckedCopyError('NOTIFY_FAILED', 'acted', length);}
    }
    return 0;
   });
  });
 }

 copyCString(address, maxBytes) {
  return this.operation(() => {
   if (!integer(maxBytes) || !maxBytes || maxBytes > this.maxBytes) return copied(-22);
   if (!address || !this.validPointer(address, maxBytes)) return copied(-14);
   const answer = this.withLease(address, maxBytes, 'read', 'c-string', scope => {
    this.beforeEffect(scope.lease);
    const bytes = new Uint8Array(maxBytes);
    for (let n = 0; n < maxBytes; n++) {
     const at = address + n;
     // C strings end at NUL; permissions beyond it must not cause EFAULT.
     if (at >= scope.view.length || mappedPrefix(scope.ranges, this.owner, at, 1, 1) !== 1) return -14;
     const value = this.read(scope, at);
     if (value === 0) return bytes.slice(0, n);
     bytes[n] = value;
    }
    return -36;
   });
   return typeof answer === 'number' ? copied(answer) : copied(0, answer);
  });
 }
}

export function createCheckedGuestCopy({owner, isCurrent, acquire, maxBytes = 16777216} = {}) {
 if (!owner || typeof owner !== 'object' || typeof isCurrent !== 'function' || typeof acquire !== 'function' ||
     !integer(maxBytes) || !maxBytes || maxBytes > 33554432) throw new TypeError('checked-copy binding');
 const engine = new CopyEngine({owner, isCurrent, acquire, maxBytes});
 return Object.freeze({
  copyIn: (address, length) => engine.copyIn(address, length),
  copyOut: (address, source) => engine.copyOut(address, source),
  copyCString: (address, max) => engine.copyCString(address, max)
 });
}
