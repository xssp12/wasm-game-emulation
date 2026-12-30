// Image-owned mapping intervals; imports the declared mm ZeroMap interface.
import {ZeroMap} from './zero-map.mjs';
import {PermissionPages} from './permission-pages.mjs';
import {GuestVmas} from './guest-vmas.mjs';
import {MAP,PROT} from '../../abi/consts.mjs';
const PAGE=4096,LOW=65536,BASE=268435456,ABOVE=805306368,DENYWRITE=2048;
const round=n=>Math.ceil(n/PAGE)*PAGE;
export class AddressSpace {
 #guestWriter = Object.freeze({});
 #internalDepth = 0;
 constructor({memory,maxPages=65536,zero=new ZeroMap(),nowNs=()=>0,grow=(m,n)=>m.grow(n),code=()=>0,uncode=()=>0,drop=()=>{},firstWx=()=>{},permissionAllocate,guestPolicy}={}){
  this.memory=memory;this.maxPages=maxPages;this.limit=Math.min(4294901760,maxPages*65536-65536);this.zero=zero;
  this.now=nowNs;this.grow=grow;this.code=code;this.uncode=uncode;this.drop=drop;this.firstWx=firstWx;
  this.records=[];this.wx=new Uint8Array(new SharedArrayBuffer(131072));this.guarded=false;this.version=0;this.inUse=0;this.peak=0;
  this.accessRecord=null;this.accessVersion=-1;this.accessRows=null;this.accessWhole=null;
  this.copyBorrows = 0; this.copyDeferred = []; this.copyReleasePending = false;
  this.permissions=new PermissionPages(maxPages*65536,memory.buffer.byteLength,permissionAllocate);
  this.guestVmas = new GuestVmas(this.#guestWriter, guestPolicy);
 }
 mapInternal(...args) {
  // Only this explicit constructor/lifetime operation suppresses a guest VMA; caller flags do not.
  this.#internalDepth++;
  try {return this.map(...args);} finally {this.#internalDepth--;}
 }
 // flags the record at `address` (a mapInternal result) as scratch of the host (its arena): see #guestParts. Passes the address through; a negative status is returned unchanged.
 markScratch(address) {if(address>=0)this.covering(address).scratch=true;return address;}
 protectInternal(...args) {
  // the KERNEL's own protection change on any record (a test makes the CPU image executable to exercise code publication); the syscalls call `protect`, never this.
  this.#internalDepth++;
  try {return this.protect(...args);} finally {this.#internalDepth--;}
 }
 splitGuestThread(policy, owner, base) {
  const row = this.covering(base);
  if (!row || row.owner !== owner) throw new TypeError('original thread mapping required');
  this.guestVmas.split(this.#guestWriter, policy, owner, base, row.end - base);
 }
 inheritGuestVmas(policy, source, fromOwner, toOwner) {
  // Only the original kernel's private policy may transfer a parent's guest VMA ownership.
  this.guestVmas.inherit(this.#guestWriter, policy, source.guestVmas, fromOwner, toOwner);
 }
 covering(address){
  let lo=0,hi=this.records.length;while(lo<hi){const mid=Math.floor((lo+hi)/2);if(this.records[mid].start<=address)lo=mid+1;else hi=mid;}
  const r=this.records[lo-1];return r&&address<r.end?r:null;
 }
 beginCopyBorrow() {
  const buffer = this.memory.buffer, version = this.version;
  let active = true;
  this.copyBorrows++;
  // Kernel mapping and growth entry points remain fenced throughout the synchronous copy.
  return {
   buffer,
   validate: () => active && this.version === version && this.memory.buffer === buffer,
   release: () => {
    if (!active) throw new Error('checked-copy borrow already ended');
    active = false;
    this.copyBorrows--;
    if (!this.copyBorrows) this.finishCopyRetirements();
   }
  };
 }
 finishCopyRetirements() {
  while (this.copyDeferred.length) {
   const [method, args] = this.copyDeferred[0];
   const status = this[method](...args);
   if (status < 0) throw new Error('checked-copy mapping retirement refused');
   this.copyDeferred.shift();
  }
 }
 // the admission of kernel-mediated copies of a GUEST-supplied pointer (every syscall pointer: the per-task `task.mem`). A record piece is admitted only if the record allows the direction AND the piece is guest memory: a guest VMA of the
 // record's owner covers it, or the record is flagged `scratch` (the host's arena). A kernel record (the space block, the thread block outside its declared windows, the CPU image, the kuser and effects pages)
 // answers -14 (native Linux: EFAULT), for the whole range or not at all. The kernel's own work on its records goes through `kernelRange` (the per-task `task.kmem`), never through a guest pointer.
 guestRange(address,length,direction){return this.#admit(address,length,direction,true);}
 kernelRange(address,length,direction){return this.#admit(address,length,direction,false);}
 #admit(address,length,direction,guestOnly){
  if(direction!=='read'&&direction!=='write')return -22;
  let cursor=address,end=address+length;
  while(cursor<end){
   let row=this.accessRecord;
   // A kernel mapping revision (or a guest VMA revision: the snapshot is replaced on every change) revokes every remembered range, including split permissions.
   if(this.accessVersion!==this.version||this.accessRows!==this.guestVmas.snapshot()||!row||cursor<row.start||cursor>=row.end){
    row=this.covering(cursor);this.accessRecord=row;this.accessVersion=this.version;this.accessRows=this.guestVmas.snapshot();this.accessWhole=null;
   }
   // x86 data reads permit writable pages; execute-only mappings grant no copy permission here.
   if(!row||!(row.prot&(direction==='write'?2:3)))return -14;
   const to=Math.min(end,row.end);
   if(guestOnly&&!row.scratch){
    this.accessWhole??=this.guestVmas.covers(row.owner,row.start,row.end);
    if(!this.accessWhole&&!this.guestVmas.covers(row.owner,cursor,to))return -14;
   }
   cursor=to;
  }
  return 0;
 }
 free(start,end){if(this.group&&this.group.spaces.size>1){for(const space of this.group.spaces)if(space.records.some(r=>r.start<end&&r.end>start))return false;return true;}return !this.records.some(r=>r.start<end&&r.end>start);}   // the group's spaces
 foreign(owner,start,end){if(this.records.some(r=>r.start<end&&r.end>start&&r.owner!==owner&&r.owner!==0))return true;if(this.group&&this.group.spaces.size>1)for(const space of this.group.spaces)if(space!==this&&space.records.some(r=>r.start<end&&r.end>start))return true;return false;}
 ensure(end){
  if (this.copyBorrows) return -16;
  if(this.permissions.status<0)return this.permissions.status;
  if(end>this.limit)return -12;
  const pages=Math.ceil(end/65536)-this.memory.buffer.byteLength/65536;
  if(pages>0)try{this.grow(this.memory,pages);}catch{return -12;}
  return this.permissions.refresh(this.memory.buffer.byteLength);
 }
 // A free place for a mapping without a wish of its own. Libraries (only the loader maps with MAP_DENYWRITE) lie from ABOVE on, everything else begins at BASE and
 // rarely comes that far: so the order in which a program loads its libraries alone decides where they lie, not what its threads allocate meanwhile. Then code
 // translated in one start is found again in the next.
 place(length,flags=0,align=PAGE){
  if(flags&DENYWRITE){const at=this.findFree(ABOVE,this.limit,ABOVE,length,align);if(at>=0)return at;}
  return this.findFree(BASE,this.limit,BASE,length,align);
 }
 findFree(low,high,from,length,step){
  if(!Number.isSafeInteger(length)||length<=0||!Number.isSafeInteger(step)||!step||low>=this.limit)return -12;
  length=round(length);low=Math.max(LOW,low);high=Math.min(this.limit,high);const align=Math.abs(step);
  let at=step>0?Math.ceil(Math.max(low,from)/align)*align:Math.floor(Math.min(from,high-length)/align)*align;
  const occupied=this.group&&this.group.spaces.size>1?this.group.records():this.records;   // the group's records
  if(step>0){for(const r of occupied){if(at+length<=r.start)break;if(at<r.end&&at+length>r.start)at=Math.ceil(r.end/align)*align;}}
  else for(let index=occupied.length-1;index>=0;index--){const r=occupied[index];if(at>=r.end)break;if(at<r.end&&at+length>r.start)at=Math.floor((r.start-length)/align)*align;}
  return at>=low&&at+length<=high?at:-12;
 }
 // an updated method with no mapping change: the permission updater lowers [start, end) to RD around `action` (the
 // coherence service's merge of that holder), through the gate like any decrease.
 cohere(owner,start,end,action){return action();}
 accounting(){this.inUse=this.records.reduce((n,r)=>n+((r.prot&6)?r.end-r.start:0),0);this.peak=Math.max(this.peak,this.inUse);this.version++;}
 bitmap(start,end){
  for(let at=start;at<end;at+=PAGE){const r=this.covering(at),page=at/PAGE,index=page>>>3,bit=1<<(page&7);
   if(at<this.permissions.extent)this.permissions.setPage(page,r?.prot??0,!!r&&r.owner>=0);
   if(r&&(r.prot&6)===6){this.wx[index]|=bit;if(!this.guarded){this.guarded=true;this.firstWx(r.owner,at,at+PAGE);}}
   else this.wx[index]&=~bit;}
 }
 piece(record, start, end, prot = record.prot) {
  // retained fragments refer to the same logical backing at their new byte offset.
  const execIdentity = record.execIdentity ?
   {...record.execIdentity, offset: record.execIdentity.offset + start - record.start} : undefined;
  return {...record, start, end, prot, offset: record.offset + start - record.start, execIdentity};
 }
 cut(owner,start,end){
  if (this.copyBorrows) return -16;
  const output=[];
  for(const r of this.records){if(r.owner!==owner||r.end<=start||r.start>=end){output.push(r);continue;}
   const lo=Math.max(start,r.start),hi=Math.min(end,r.end);
   if(r.prot&PROT.EXEC){const status=this.uncode(owner,lo,hi-lo);if(status<0)return status;this.drop(owner,lo,hi);}
   else{const status=this.registry?.retireMetadata(owner,lo,hi-lo)??0;if(status<0)return status;}
   if(r.start<lo)output.push(this.piece(r,r.start,lo));if(hi<r.end)output.push(this.piece(r,hi,r.end));}
  this.records=output;this.guestVmas.cut(this.#guestWriter,owner,start,end);this.accounting();this.bitmap(start,end);return 0;
 }
 map(owner,address,length,prot,flags,name='',file=null,offset=0,kernel=false,staging=null){
  if (this.copyBorrows) return -16;
  if(!Number.isSafeInteger(length)||length<=0||round(length)>this.limit||!Number.isSafeInteger(offset)||offset<0||offset%PAGE)return -22;
  if(!Number.isInteger(prot)||prot<0||(prot&~7))return -22;
  length=round(length);const fixed=(flags&(MAP.FIXED|MAP.FIXED_NOREPLACE))!==0;
  if(fixed){if(address%PAGE)return -22;if(address<LOW||address+length>this.limit)return -12;
   const noReplace=(flags&MAP.FIXED)===0&&(flags&MAP.FIXED_NOREPLACE)!==0;
   if(noReplace&&!this.free(address,address+length))return -17;
   if(owner!==0&&this.records.some(r=>r.owner===0&&r.start<address+length&&r.end>address))return -12;
   if(this.foreign(owner,address,address+length))return -12;
   if (!this.#internalDepth && this.records.some(row => row.owner >= 0 &&
       row.start < address + length && row.end > address &&
       !this.guestVmas.covers(row.owner, Math.max(address, row.start), Math.min(address + length, row.end)))) {
    return -12;
   }
  }else{const hint=Math.floor(address/PAGE)*PAGE;if(!address||address>=4294967296||hint<LOW||hint+length>this.limit||!this.free(hint,hint+length))address=this.place(length,flags);else address=hint;
   if(address<0)return address;}
  const end=address+length,grown=this.ensure(end);if(grown<0)return grown;
  const room=this.zero.reserve(this.zero.size+1);if(room<0)return room;
  let loaded=null;
  if(file&&staging instanceof Uint8Array&&staging.buffer instanceof ArrayBuffer){
   const size=file.size,count=Number.isSafeInteger(size)&&size>=0?Math.max(0,Math.min(length,size-offset)):length;
   if(count<=staging.length){loaded=staging.subarray(0,count);const actual=file.readAt(offset,loaded);
    if(!Number.isInteger(actual)||actual>count)return -5;if(actual<0)return actual;loaded.fill(0,actual);}
  }
  const removed=this.cut(owner,address,end);if(removed<0)return removed;
  const bytes=new Uint8Array(this.memory.buffer),cleared=this.zero.clear(address,end,(lo,hi)=>{bytes.fill(0,lo,hi);return 0;});if(cleared<0)return cleared;
  if((prot&6)||file){const marked=this.zero.mark(address,end);if(marked<0)return marked;}
  const record={start:address,end,owner,prot,flags,name,file,offset,kernel};this.records.push(record);this.records.sort((a,b)=>a.start-b.start);this.accounting();this.bitmap(address,end);
  if(file){if(loaded){bytes.set(loaded,address);bytes.fill(0,address+loaded.length,end);}
   else{const actual=file.readAt(offset,bytes.subarray(address,end));if(actual<0)return actual;if(actual>length)return -5;bytes.fill(0,address+actual,end);}}
  if(prot&PROT.EXEC){const status=this.code(owner,address,bytes.slice(address,end),record);if(status<0)return status;}
  if (!this.#internalDepth) this.guestVmas.add(this.#guestWriter, owner, address, end, prot);
  return address;
 }
 // what a GUEST-requested mapping change (mprotect, munmap, madvise) may touch. Guest memory is a guest VMA of the owner (or of owner 0); a kernel record (the space block, the thread block outside its declared TLS/FS
 // windows, the CPU image, the kuser pages, the effects page) has no guest VMA and is a hole to the guest. ONE exception, stated: a record flagged `scratch` (the adapter's arena, set by HostKernel.createArena: the adapter's stand-in
 // for guest buffers, unused by the production kernel; a guest store there is still denied, it has no guest VMA) stays changeable, as the adapter-world tests need.
 #guestParts(owner,start,end){
  const parts=[];
  for(const row of this.guestVmas.snapshot()){
   if(row.owner!==owner&&row.owner!==0)continue;
   const lo=Math.max(start,row.start),hi=Math.min(end,row.end);
   if(lo<hi)parts.push([lo,hi]);
  }
  for(const r of this.records){
   if(!r.scratch||r.owner!==owner)continue;
   const lo=Math.max(start,r.start),hi=Math.min(end,r.end);
   if(lo<hi)parts.push([lo,hi]);
  }
  return parts;
 }
 #guestChangeable(owner,start,end){
  let at=start;
  while(at<end){
   const r=this.covering(at);if(!r)return false;
   const to=Math.min(end,r.end);
   if(!r.scratch&&!this.guestVmas.covers(owner,at,to))return false;
   at=to;
  }
  return true;
 }
 unmap(owner,address,length){
  if(address>=4294967296)return 0;if(address<0||address%PAGE||!Number.isSafeInteger(length)||length<=0)return -22;
  if(this.copyBorrows)return -16;
  for(const [lo,hi] of this.#guestParts(owner,address,Math.min(this.limit,address+round(length)))){const status=this.cut(owner,lo,hi);if(status<0)return status;}
  return 0;
 }
 protect(owner,address,length,prot){
  if (this.copyBorrows) return -16;
  if(address>=4294967296)return -12;if(address<0||address%PAGE||!Number.isSafeInteger(length)||length<0||!Number.isInteger(prot)||(prot&~7))return -22;
  if(!length)return 0;const end=address+round(length);if(end>this.limit||this.foreign(owner,address,end))return -12;
  let at=address;while(at<end){const r=this.covering(at);if(!r||r.owner!==owner&&r.owner!==0)return -12;at=Math.min(end,r.end);}
  // A guest-requested protection change may only touch guest memory. A kernel record has no guest VMA, so it answers as an unmapped part (-12) before any change.
  if(!this.#internalDepth&&!this.#guestChangeable(owner,address,end))return -12;
  if(prot&6){const room=this.zero.prepareMark(address,end);if(room<0)return room;}
  const output=[],bytes=new Uint8Array(this.memory.buffer);
  for(const r of this.records){if(r.end<=address||r.start>=end){output.push(r);continue;}const lo=Math.max(address,r.start),hi=Math.min(end,r.end);
   if((r.prot&4)&&!(prot&4)){const status=this.uncode(owner,lo,hi-lo);if(status<0)return status;this.drop(owner,lo,hi);}
   if((prot&4)&&(!(r.prot&4)||(r.prot&2)&&!(prot&2))){const status=this.code(owner,lo,bytes.slice(lo,hi),r);if(status<0)return status;}
   if(r.start<lo)output.push(this.piece(r,r.start,lo));output.push(this.piece(r,lo,hi,prot));if(hi<r.end)output.push(this.piece(r,hi,r.end));}
  if(prot&6){const status=this.zero.mark(address,end);if(status<0)return status;}
  this.records=output;this.guestVmas.protect(this.#guestWriter,owner,address,end,prot);this.accounting();this.bitmap(address,end);return 0;
 }
 remap(owner,address,oldLength,newLength,flags,fixedAddress=0){
  if (this.copyBorrows) return -16;
  if(address%4096||!Number.isSafeInteger(oldLength)||oldLength<=0||!Number.isSafeInteger(newLength)||newLength<=0||flags&~3||flags&2&&!(flags&1))return -22;
  const record=this.covering(address);if(!record||record.owner!==owner||record.end<address+round(oldLength))return -14;oldLength=round(oldLength);newLength=round(newLength);
  if (!this.guestVmas.covers(owner, address, address + oldLength)) return -14;
  if(newLength<=oldLength&&!(flags&2)){const cut=this.unmap(owner,address+newLength,oldLength-newLength);return oldLength===newLength||cut===0?address:cut;}
  if(!(flags&2)&&this.free(address+oldLength,address+newLength)){
   const result=this.map(owner,address+oldLength,newLength-oldLength,record.prot,(record.flags|MAP.FIXED)&~MAP.FIXED_NOREPLACE,record.name,record.file,record.offset+oldLength);return result<0?result:address;}
  if(!(flags&1))return -12;let target=flags&2?fixedAddress:this.place(newLength);
  if(target<0)return target;if(target%4096)return -22;if(target<address+oldLength&&target+newLength>address)return -22;
  const copy=new Uint8Array(this.memory.buffer).slice(address,address+Math.min(oldLength,newLength)),mapped=this.map(owner,target,newLength,0,MAP.FIXED|MAP.ANONYMOUS,record.name);if(mapped<0)return mapped;
  const removed=this.unmap(owner,address,oldLength);if(removed<0)return removed;const bytes=new Uint8Array(this.memory.buffer);this.zero.mark(target,target+newLength);bytes.set(copy,target);
  const protectedRange=this.protect(owner,target,newLength,record.prot);return protectedRange<0?protectedRange:target;
 }
 advise(owner,address,length,advice){
  if (this.copyBorrows) return -16;
  if (address >= 4294967296) return -12;
  if (address < 0 || address % PAGE || !Number.isSafeInteger(length) || length < 0) return -22;
  if (advice !== 4) return 0;
  const end = Math.min(this.limit, address + round(length)), bytes = new Uint8Array(this.memory.buffer);
  for (const r of this.records) {
   if (r.owner !== owner || r.file || r.flags & MAP.SHARED) continue;
   const from = Math.max(address, r.start), to = Math.min(end, r.end);
   if (from >= to) continue;
   // only the guest-memory parts of the record are discarded; kernel bytes are never zeroed by a guest request.
   for (const [lo, hi] of this.#guestParts(owner, from, to)) {
    const status = this.zero.clear(lo, hi, (a, b) => {bytes.fill(0, a, b);return 0;});
    if (status < 0) return status;
    if (r.prot & 6) this.zero.mark(lo, hi);
    // discarded executable bytes publish even on a same-zero rewrite, within original WRITE.
    if (r.prot & PROT.EXEC) this.registry?.notifyWrite(lo, hi, bytes);
   }
  }
  return 0;
 }
 retire(owner, start, end, hold = null) {
  // Stop/exec may run from a host callback: retain the original quarantine intent until copies finish.
  if (this.copyBorrows) {this.copyDeferred.push(['retire', [owner, start, end, hold]]);return 0;}
  const status = this.cut(owner, start, end);
  if (status < 0) return status;
  this.records.push({start, end, owner: -1, prot: 0, flags: 0, name: '[released]', file: null,
   offset: 0, kernel: true, readyAt: this.now() + 1500000000, hold});
  this.records.sort((a, b) => a.start - b.start);return 0;
 }
 release(owner,hold=null){
  if (this.copyBorrows) {this.copyDeferred.push(['release', [owner, hold]]);return 0;}
  const ranges=this.records.filter(r=>r.owner===owner);for(const r of ranges){const status=this.cut(owner,r.start,r.end);if(status<0)return status;
   this.records.push({start:r.start,end:r.end,owner:-1,prot:0,flags:0,name:'[released]',file:null,offset:0,kernel:true,readyAt:this.now()+1500000000,hold});}
  this.records.sort((a,b)=>a.start-b.start);this.accounting();return 0;
 }
 reclaim(){const now=this.now(),before=this.records.length;this.records=this.records.filter(r=>r.owner!==-1||r.readyAt>now||(r.hold?.pending??0)>0);if(before!==this.records.length)this.accounting();}
 snapshot(owner){return this.records.filter(r=>r.owner===owner||r.owner===0).map(({start,end,prot,flags,name,kernel})=>({start,end,prot,flags,name,kernel}));}
}
