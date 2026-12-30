// Bounded byte queue and pipe ends; imports the core watch-source interface.
import {WatchSource} from '../../core/watch-index.mjs';
export class ByteRing {
 constructor(capacity){this.bytes=new Uint8Array(capacity);this.head=0;this.tail=0;this.size=0;}
 write(from){const count=Math.min(from.length,this.bytes.length-this.size),first=Math.min(count,this.bytes.length-this.tail);this.bytes.set(from.subarray(0,first),this.tail);if(count>first)this.bytes.set(from.subarray(first,count),0);this.tail=(this.tail+count)%this.bytes.length;this.size+=count;return count;}   // two bulk spans
 read(into,peek=false){const count=Math.min(into.length,this.size),first=Math.min(count,this.bytes.length-this.head);into.set(this.bytes.subarray(this.head,this.head+first),0);if(count>first)into.set(this.bytes.subarray(0,count-first),first);   /* two bulk spans */if(!peek){this.head=(this.head+count)%this.bytes.length;this.size-=count;}return count;}
 discard(count){this.head=(this.head+count)%this.bytes.length;this.size-=count;}
}
export class Pipe {
 constructor(capacity=65536){
  this.ring=new ByteRing(capacity);this.readers=1;this.writers=1;
  this.readSource=new WatchSource();this.writeSource=new WatchSource();
  this.parts=new Uint32Array(Math.ceil(capacity/4096)+2);
  this.partHead=0;this.partCount=0;this.tailUsed=0;this.faultCopied=0;
  this.copyUnit=new Uint8Array(4096);
  this.copyBlocked=false;
 }
 noteWrite(count, fresh = false) {
  // A fresh copy unit occupies a new buffer; an initial native merge retains its tail.
  if (fresh) this.tailUsed = 0;
  while (count) {
   const take = Math.min(count, 4096 - this.tailUsed);
   if (!this.partCount || this.tailUsed === 0) {
    const at = (this.partHead + this.partCount) % this.parts.length;
    this.parts[at] = 0; this.partCount++;
   }
   const at = (this.partHead + this.partCount - 1) % this.parts.length;
   this.parts[at] += take;
   this.tailUsed = (this.tailUsed + take) % 4096;
   count -= take;
  }
 }
 noteRead(count){while(count){const used=Math.min(count,this.parts[this.partHead]);this.parts[this.partHead]-=used;count-=used;if(!this.parts[this.partHead]){this.partHead=(this.partHead+1)%this.parts.length;this.partCount--;}}if(!this.partCount)this.tailUsed=0;}
 read(into){
  if(!into.length)return 0;
  if(!this.ring.size)return this.writers?-11:0;
  const count=this.ring.read(into);this.noteRead(count);this.writeSource.change(4);
  // A drain updates read readiness but is not another EPOLLIN arrival.
  this.readSource.change(0);return count;
 }
 readFault(into,requested){let consumed=0,copied=0;while(consumed<requested&&this.partCount){const unit=Math.min(requested-consumed,this.parts[this.partHead]),available=Math.max(0,Math.min(unit,into.length-copied));
  this.ring.read(into.subarray(copied,copied+available),true);copied+=available;if(available<unit)break;this.ring.discard(unit);this.noteRead(unit);consumed+=unit;}
  this.faultCopied=copied;
  if(consumed){this.writeSource.change(4);this.readSource.change(0);}
  return consumed||-14;
 }
 write(from){if(!from.length)return 0;if(!this.readers)return -32;if(from.length<=4096&&from.length>this.ring.bytes.length-this.ring.size)return -11;
  const count=this.ring.write(from);if(count){this.noteWrite(count);this.readSource.change(1);}return count||-11;}
 writeFault(from, requested) {
  return this.writeFaultCopy((offset, length, into) => {
   if (offset > from.length - length) return -14;
   into.set(from.subarray(offset, offset + length)); return 0;
  }, requested);
 }
 writeFaultCopy(copy, requested) {
  this.copyBlocked = false;
  if (!this.readers) return -32;
  let committed = 0;
  const merge = requested % 4096;
  // Native first merges the request remainder into an eligible existing partial tail.
  if (merge && this.partCount && this.tailUsed && this.tailUsed + merge <= 4096) {
   const status = copy(0, merge, this.copyUnit);
   if (status < 0) return status;
   const copied = this.write(this.copyUnit.subarray(0, merge));
   if (copied < 0) {this.copyBlocked = copied === -11; return copied;}
   committed = copied;
  }
  while (committed < requested) {
   const unit = Math.min(4096, requested - committed);
   if (unit > this.ring.bytes.length - this.ring.size) {
    this.copyBlocked = true; return committed || -11;
   }
   // A faulting unit is uncommitted; already completed units remain observable once.
   const status = copy(committed, unit, this.copyUnit);
   if (status < 0) return committed || status;
   const copied = this.ring.write(this.copyUnit.subarray(0, unit));
   this.noteWrite(copied, true);
   this.readSource.change(1);
   committed += copied;
  }
  return committed;
 }
 end(read) {
  const pipe = this, source = read ? this.readSource : this.writeSource;
  return {
   kind: 'pipe', source, seekable: false, procObject: pipe,   // procObject: both ends name one pipe:[inode] in /proc/PID/fd
   // opening /proc/PID/fd/N of a pipe end opens the same pipe again, in the direction the flags ask for (O_RDWR is not offered by this capability)
   reopen(flags) {
    const access = flags & 3;
    if (access === 2) return -22;
    const reading = access === 0;
    if (reading) pipe.readers++; else pipe.writers++;
    return pipe.end(reading);
   },
   read: read ? into => pipe.read(into) : () => -9,
   readFault: read ? (into, count) => pipe.readFault(into, count) : () => -9,
   get faultCopied() { return pipe.faultCopied; },
   write: read ? () => -9 : from => pipe.write(from),
   writeFault: read ? () => -9 : (from, count) => pipe.writeFault(from, count),
   writeFaultCopy: read ? () => -9 : (copy, count) => pipe.writeFaultCopy(copy, count),
   get faultWriteBlocked() { return pipe.copyBlocked; },
   pollMask: () => read ? (pipe.ring.size ? 1 : 0) | (pipe.writers ? 0 : 16) :
    (pipe.ring.size < pipe.ring.bytes.length ? 4 : 0) | (pipe.readers ? 0 : 8),
   available: () => pipe.ring.size,
   stat: () => ({kind: 'fifo', mode: 4480, size: 0, nlink: 1, ino: 0, dev: 2049, rdev: 0, mtime: [0, 0]}),
   release() {
    if (read) { pipe.readers--; pipe.writeSource.change(4 | 8); }
    else { pipe.writers--; pipe.readSource.change(1 | 16); }
   }
  };
 }

}
