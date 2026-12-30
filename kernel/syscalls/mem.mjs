// Mapping handlers decode pairs then delegate image-owned ranges and content ports.
import {MAP,OPEN} from '../abi/consts.mjs';
const USER_TOP=140737488351232;   // TASK_SIZE_MAX of x86-64 Linux with 4-level paging: 0x7ffffffff000
export function registerMem(k,put){
 put(9,c=>{const p=c.task.process,address=k.uapi.number(c,0),length=k.uapi.number(c,1),prot=c.u32(2),flags=c.u32(3),off=k.uapi.number(c,5,true);let file=null,name='',description=null;
  // An O_PATH inode reference is not a file-content mapping capability.
  if(!(flags&MAP.ANONYMOUS)){
   const d=p.fds.get(c.i32(4));
   if(!d||(d.flags&OPEN.PATH))return -9;
   if(!d.file.mmapSource)return -19;
   if(d.file.place)return prot&4?-13:d.file.place(p,p.space,p.image,Math.ceil(length/4096)*4096);   // memory that the device itself lays out
   description=d;file=d.file;name=d.file.node?.aliases.values().next().value??'';
  }
  const g=p.space.va??p.space,mapped=g.map(p.image,address,length,prot,flags,name,file,off,false,c.task.mem.staging);if(mapped<0)return mapped;   // g
  if(file?.mapped){file.mapped(p,p.space,mapped,length);return mapped;}   // a frame buffer: its pixels live in the guest's memory, no other view needs them
  if(description){const records=p.space.va?p.space.va.backedRanges(mapped,length).map(([at])=>p.space.covering(at)):[p.space.covering(mapped)];
   for(const record of records){const registered=k.coherence.register(p,record,description);if(registered<0){g.unmap(p.image,mapped,length);return registered;}}}return mapped;});
 put(10,c=>{if(c.hi(2))return -22;const p=c.task.process,flushed=k.coherence.flush(p,true);if(flushed<0)return flushed;const result=(p.space.va??p.space).protect(p.image,k.uapi.number(c,0),k.uapi.number(c,1),c.u32(2));return result<0?result:k.coherence.syncRecords(p);});
 put(11,c=>{const p=c.task.process;const address=k.uapi.number(c,0),length=k.uapi.number(c,1);
  // an unaligned start, a start above TASK_SIZE_MAX, a length that reaches past it and an empty length are -EINVAL, whatever the guest has mapped.
  if(address%4096||address>USER_TOP||length>USER_TOP-address||!(length>0))return -22;
  if(p.space.va){for(const [at,n] of p.space.va.backedRanges(address,Math.ceil(length/4096)*4096)){const flushed=k.coherence.unregister(p,at,at+n);if(flushed<0)return flushed;}return p.space.va.unmap(p.image,address,length);}
  const flushed=k.coherence.unregister(p,address,address+Math.ceil(length/4096)*4096);return flushed<0?flushed:p.space.unmap(p.image,address,length);});
 put(25,c=>{if(c.hi(3))return -22;const p=c.task.process;return (p.space.va??p.space).remap(p.image,k.uapi.number(c,0),k.uapi.number(c,1),k.uapi.number(c,2),c.u32(3),k.uapi.number(c,4));});
 put(28,c=>{const p=c.task.process;return (p.space.va??p.space).advise(p.image,k.uapi.number(c,0),k.uapi.number(c,1),c.i32(2));});
 put(12,c=>{const p=c.task.process,address=k.uapi.number(c,0);if(!p.brkStart){p.brkStart=4194304;p.brk=p.brkStart;}if(!address||address<p.brkStart)return p.brk;
  const old=Math.ceil(p.brk/4096)*4096,next=Math.ceil(address/4096)*4096;if(next>old){const g=p.space.va??p.space;if(!g.free(old,next))return p.brk;const mapped=g.map(p.image,old,next-old,3,MAP.FIXED|MAP.ANONYMOUS,'[heap]');if(mapped<0)return p.brk;}
  else if(next<old)(p.space.va??p.space).unmap(p.image,next,old-next);p.brk=address;return address;});
 put(27, mincore);
 for(const nr of [26,151,152])put(nr,()=>0);
 registerMemoryLocks(k, put);
 put(0x46574402,c=>c.task.process.space.findFree(k.uapi.number(c,0),k.uapi.number(c,1),k.uapi.number(c,2),k.uapi.number(c,3),k.uapi.number(c,4,true)));
}

function mincore(call) {
 const word = 4294967296, userLimit = 140737488351232;
 const address = call.hi(0)*word+call.lo(0), length = call.hi(1)*word+call.lo(1);
 const vector = call.hi(2)*word+call.lo(2), process = call.task.process, memory = call.task.mem;
 // Native Linux: arithmetic userspace admission precedes mappings, including empty queries.
 if (call.lo(0)%4096) return -22;
 if (address > userLimit || length > userLimit-address) return -12;
 const pages = Math.ceil(length/4096);
 if (vector > userLimit || pages > userLimit-vector) return -14;
 for (let index = 0; index < pages; index++) {
  const source = process.space.covering(address+index*4096);
  // Residency is a mapping query, so PROT_NONE is valid; holes precede the next vector copy.
  if (!source || source.owner !== process.image && source.owner !== 0) return -12;
  memory.staging[0] = 1;
  // visible prefix survives EFAULT. Use the original WRITE preparation and code publication.
  const status = memory.copyFrom(vector+index,memory.staging,0,1);
  if (status < 0) return status;
 }
 return 0;
}

function registerMemoryLocks(k, put) {
 const reported = new Set(), WORD = 4294967296;
 const refuse = (call, reason) => {
  const feature = (call.number === 149 ? 'mlock' : 'munlock') + '.' + reason;
  if (!reported.has(feature)) {
   reported.add(feature);
   k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', feature, number: call.number});
   k.ports.events?.log?.('warning', feature + ' is unimplemented');
  }
  return -38;
 };
 const lock = call => {
  const process = call.task.process;
  // Changed limits need a frozen capability/quota policy, including zero-length admission.
  if (process.limits?.has(8)) return refuse(call, 'limit-policy');
  const startLow = (call.lo(0) & ~4095) >>> 0, startHigh = call.hi(0) >>> 0;
  // PAGE_ALIGN wraps as unsigned64 before the empty-span test; keep both limbs exact.
  const rounded = call.lo(1) + (call.lo(0) & 4095) + 4095;
  const lengthLow = (rounded & ~4095) >>> 0;
  const lengthHigh = (call.hi(1) + Math.floor(rounded / WORD)) >>> 0;
  if (!(lengthLow | lengthHigh)) return 0;
  const sum = startLow + lengthLow, endLow = sum >>> 0;
  const endHigh = (startHigh + lengthHigh + Math.floor(sum / WORD)) >>> 0;
  if (endHigh < startHigh || endHigh === startHigh && endLow < startLow) return -22;
  if (startHigh || endHigh) return -12;
  let cursor = startLow;
  while (cursor < endLow) {
   const record = process.space.covering(cursor);
   if (!record || record.owner !== process.image && record.owner !== 0) return -12;
   cursor = Math.min(endLow, record.end);
  }
  // That the range is mapped does not mean that it could be locked, so this does not claim it.
  return refuse(call, 'state');
 };
 put(149, lock);
 put(150, lock);
}
