// Descriptor ownership; file capability objects supply I/O and final release.
export class Description {
 constructor(file,flags=0){this.file=file;this.flags=flags;this.offset=0;this.refs=0;this.closed=false;}
 retain(){if(this.closed||this.refs===4294967295)return -9;this.refs++;return 0;}
 release(){if(!this.refs)return -9;if(--this.refs===0){this.closed=true;this.onRelease?.();this.file.release?.();}return 0;}
 discard(){if(!this.refs&&!this.closed){this.closed=true;this.file.release?.();}}
}
export class FdTable {
 constructor({limit=65536,softLimit=limit,onClose=()=>{}}={}){
  this.limit=limit;this.limitRevision=0;this.softLimit=softLimit;this.slots=new Array(limit).fill(null);
  this.reserved = new Uint8Array(limit); this.claims = new FdReservations(this);
  this.cloexec=new Uint8Array(limit);this.generation=new Uint32Array(limit);this.onClose=onClose;this.live=0;
 }
 get softLimit() {return this._softLimit;}
 set softLimit(value) {
  // A limit restore cannot revive a reservation minted before the intermediate revision.
  if (this._softLimit !== value) {
   this.advanceLimitRevision(); this._softLimit = value;
  }
 }
 advanceLimitRevision() {
  if (this.limitRevision === Number.MAX_SAFE_INTEGER) throw new RangeError('descriptor limit revision exhausted');
  this.limitRevision++;
 }
 reserve(count, minimum = 0) {return this.claims.reserve(count, minimum);}
 validateReservation(token) {return this.claims.valid(token);}
 prepare(token, descriptions, closeOnExec = false) {return this.claims.prepare(token, descriptions, closeOnExec);}
 publish(token) {return this.claims.publish(token);}
 cancel(token) {return this.claims.cancel(token);}
 capacity(){return Math.min(this.limit,this.softLimit);}
 available(count=1,minimum=0){
  if(!Number.isInteger(minimum)||minimum<0||minimum>=this.limit)return -22;
  // The bound is a descriptor number, not the current live count.
  const bound=this.capacity();
  for(let fd=minimum;fd<bound;fd++)if(!this.slots[fd]&&!this.reserved[fd]&&--count===0)return 0;
  return -24;
 }
 get(fd){return Number.isInteger(fd)&&fd>=0&&fd<this.limit?this.slots[fd]:null;}
 install(description,minimum=0,cloexec=false){
  if(!Number.isInteger(minimum)||minimum<0||minimum>=this.limit)return -22;
  const bound=this.capacity();
  let fd=minimum;while(fd<bound&&(this.slots[fd]||this.reserved[fd]))fd++;if(fd>=bound)return -24;
  const held=description.retain();if(held<0)return held;this.slots[fd]=description;this.cloexec[fd]=Number(cloexec);this.generation[fd]++;this.live++;return fd;
 }
 close(fd){const d=this.get(fd);if(!d)return -9;this.slots[fd]=null;this.cloexec[fd]=0;this.generation[fd]++;this.live--;this.onClose(d,fd);return d.release();}
 dup(fd,minimum=0,cloexec=false){const d=this.get(fd);return d?this.install(d,minimum,cloexec):-9;}
 replace(oldFd,newFd,cloexec=false,sameAllowed=true){
  const d=this.get(oldFd);if(!d||!Number.isInteger(newFd)||newFd<0||newFd>=this.limit)return -9;
  if(oldFd===newFd)return sameAllowed?newFd:-22;
  // Dup2's same-descriptor no-op survives lowering; a new target cannot exceed the bound.
  if(newFd>=this.capacity())return -9;
  // Native dup2/open exclusion: an uninstalled allocation claim cannot be stolen.
  if (this.reserved[newFd]) return -16;
  const held=d.retain();if(held<0)return held;if(this.get(newFd))this.close(newFd);
  this.slots[newFd]=d;this.cloexec[newFd]=Number(cloexec);this.generation[newFd]++;this.live++;return newFd;
 }
 flags(fd,command,value=0){
  const d=this.get(fd);if(!d)return -9;
  if(command===1)return this.cloexec[fd];if(command===2){this.cloexec[fd]=value&1;return 0;}
  if(command===3)return d.flags;if(command===4){d.flags=(d.flags&~3072)|(value&3072);return 0;}
  if(command===0||command===1030){
   if(!Number.isInteger(value)||value<0||value>=this.capacity())return -22;
   return this.dup(fd,value,command===1030);
  }
  return -22;
 }
 closeRange(first,last,flags=0){
  if(first>last||first<0||(flags&~4))return -22;last=Math.min(last,this.limit-1);
  for(let fd=first;fd<=last;fd++)if(this.slots[fd]){if(flags&4)this.cloexec[fd]=1;else this.close(fd);}return 0;
 }
 closeExec(){for(let fd=0;fd<this.limit;fd++)if(this.cloexec[fd])this.close(fd);}
 closeAll(){this.claims.cancelAll();for(let fd=0;fd<this.limit;fd++)if(this.slots[fd])this.close(fd);}
 copy(onClose=this.onClose){
  let other;try{other=new FdTable({limit:this.limit,softLimit:this.softLimit,onClose});}catch{return -12;}
  for(let fd=0;fd<this.limit;fd++)if(this.slots[fd]){const status=this.slots[fd].retain();if(status<0){other.closeAll();return status;}
   other.slots[fd]=this.slots[fd];other.cloexec[fd]=this.cloexec[fd];other.generation[fd]=this.generation[fd];other.live++;}
  return other;
 }
 snapshot(){const out=[];for(let fd=0;fd<this.limit;fd++)if(this.slots[fd])out.push({fd,kind:this.slots[fd].file.kind,cloexec:this.cloexec[fd]!==0});return out;}
}

// Original table claims and retained references, before any descriptor output/publication.
class FdReservations {
 constructor(table) {
  this.table = table; this.tokens = new WeakMap(); this.active = new Set();
 }
 reserve(count, minimum) {
  const table = this.table;
  if (!Number.isInteger(count) || count < 1 || count > 65536 ||
      !Number.isInteger(minimum) || minimum < 0 || minimum >= table.limit) return -22;
  const fds = [], bound = table.capacity();
  for (let fd = minimum; fd < bound && fds.length < count; fd++) {
   if (!table.slots[fd] && !table.reserved[fd]) fds.push(fd);
  }
  if (fds.length !== count) return -24;
  const token = Object.freeze({}), frozen = Object.freeze(fds);
  const record = {fds: frozen, revision: table.limitRevision, state: 'pending', descriptions: null};
  this.tokens.set(token, record); this.active.add(token);
  // Claim all chosen slots only after every allocation/validation has succeeded.
  for (const fd of fds) table.reserved[fd] = 1;
  return Object.freeze({token, fds: frozen});
 }
 valid(token) {
  const record = this.tokens.get(token), table = this.table;
  if (!record || record.state !== 'pending' && record.state !== 'prepared' ||
      record.revision !== table.limitRevision) return false;
  const bound = table.capacity();
  for (let at = 0; at < record.fds.length; at++) {
   const fd = record.fds[at];
   if (fd >= bound || table.slots[fd] || table.reserved[fd] !== 1) return false;
  }
  return true;
 }
 prepare(token, descriptions, closeOnExec) {
  const record = this.tokens.get(token);
  if (!record || record.state !== 'pending' || !Array.isArray(descriptions) ||
      descriptions.length !== record.fds.length || typeof closeOnExec !== 'boolean') return -22;
  if (!this.valid(token)) return -24;
  const held = [];
  for (let at = 0; at < descriptions.length; at++) {
   const description = descriptions[at];
   if (!description || typeof description.retain !== 'function') {
    this.releaseHeld(held);
    return -22;
   }
   const status = description.retain();
   if (status < 0) {
    this.releaseHeld(held);
    return status;
   }
   held.push(description);
  }
  record.descriptions = held; record.closeOnExec = closeOnExec; record.state = 'prepared';
  return 0;
 }
 publish(token) {
  const record = this.tokens.get(token), table = this.table;
  if (!record || record.state !== 'prepared') return -22;
  if (!this.valid(token)) return -24;
  // Prepared references become slot references; this commit invokes no description callback.
  for (let at = 0; at < record.fds.length; at++) {
   const fd = record.fds[at];
   table.slots[fd] = record.descriptions[at]; table.cloexec[fd] = Number(record.closeOnExec);
   table.generation[fd]++; table.reserved[fd] = 0; table.live++;
  }
  record.descriptions = null; record.state = 'published'; this.active.delete(token);
  return 0;
 }
 releaseHeld(held) {
  // Finish every known retained reference even if an original finalizer fails.
  let failure = null;
  for (let at = 0; at < held.length; at++) {
   try {held[at].release();} catch (error) {failure ??= error;}
  }
  if (failure) throw failure;
 }
 cancel(token) {
  const record = this.tokens.get(token);
  if (!record) return -22;
  if (record.state === 'canceled') return 0;
  if (record.state === 'published') return -22;
  const held = record.descriptions;
  // Revoke the claim before releasing anything that may run a finalizer.
  record.descriptions = null; record.state = 'canceled'; this.active.delete(token);
  for (const fd of record.fds) this.table.reserved[fd] = 0;
  if (held) this.releaseHeld(held);
  return 0;
 }
 cancelAll() {
  let failure = null;
  for (const token of this.active) {
   try {this.cancel(token);} catch (error) {failure ??= error;}
  }
  if (failure) throw failure;
 }
}
