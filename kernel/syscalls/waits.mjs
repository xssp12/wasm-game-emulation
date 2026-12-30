// Poll-family and epoll record encoding, with absolute task deadlines.
import {windowStore, windowView} from '../core/raw-write.mjs';   // syscalls on VAs
import {EpollSet} from '../services/ipc/epoll.mjs';
import {OPEN} from '../abi/consts.mjs';
import {armTimeoutBack} from '../abi/select-timeout.mjs';
function select(k,c,micros,duration) {
 const mem=c.task.mem,argument=micros?0:k.uapi.pointer(c,5);
 // Linux admits the mask tuple before checking the timeout.
 if(argument<0||argument&&!mem.range(argument,16))return -14;
 const timeout=duration(mem,k.uapi.pointer(c,4),micros);
 if(timeout<0)return timeout;
 if(argument){
  mem.pair(argument,k.uapi.pair);
  const maskLow=k.uapi.pair[0],maskHigh=k.uapi.pair[1];
  // A null mask ignores its size, including nonzero high words.
  if(maskLow||maskHigh){
   mem.pair(argument+8,k.uapi.pair);
   if(k.uapi.pair[0]!==8||k.uapi.pair[1]!==0)return -22;
   if(maskHigh&&!mem.va||!mem.range(maskHigh*4294967296+maskLow,8))return -14;   // syscalls on VAs (the whole 64-bit mask pointer in a translated space)
  }
 }
 // the timeout is accepted here (Linux sets its end time before the descriptor sets are read); the reply writes the remaining time back.
 armTimeoutBack(c.task,c.sequence,k.uapi.pointer(c,4),micros?1000:1,timeout,k.clock);
 const n=c.i32(0),bytes=Math.ceil(n/64)*8;
 if(n<0||n>65536)return -22;
 const pointers=[k.uapi.pointer(c,1),k.uapi.pointer(c,2),k.uapi.pointer(c,3)],sets=[];
 for(const ptr of pointers){
  if(ptr){const prepared=mem.prepareWrite(ptr,bytes);if(prepared<0)return prepared;}   // the fd_sets are written back: WRITE admission and the prepare hook first
  sets.push(ptr?(bytes?mem.window(ptr,bytes,'read').bytes.slice():new Uint8Array(0)):null);   // syscalls on VAs
 }
 let count=0;
 const sources=[],finish=()=>{for(const ptr of pointers)if(ptr)mem.written(ptr,bytes);};
 for(let descriptorIndex=0;descriptorIndex<n;descriptorIndex++){
  const fd=descriptorIndex,bit=1<<(descriptorIndex&7),octet=descriptorIndex>>>3;
  const wantR=sets[0]&&sets[0][octet]&bit,wantW=sets[1]&&sets[1][octet]&bit;
  const wantE=sets[2]&&sets[2][octet]&bit;
  if(!wantR&&!wantW&&!wantE)continue;
  const d=c.task.process.fds.get(fd);
  if(!d){finish();return -9;}
  const mask=d.file.pollMask(),r=wantR&&(mask&(1|8|16)),w=wantW&&(mask&(4|8));
  if(pointers[0]){
   const q=mem.at(pointers[0]+octet,1);mem.bytes[q]=r?mem.bytes[q]|bit:mem.bytes[q]&~bit;
  }
  if(pointers[1]){
   const q=mem.at(pointers[1]+octet,1);mem.bytes[q]=w?mem.bytes[q]|bit:mem.bytes[q]&~bit;
  }
  if(pointers[2])mem.bytes[mem.at(pointers[2]+octet,1)]&=~bit;
  if(r)count++;
  if(w)count++;
  if(!r&&!w&&d.file.source){
   sources.push([d.file.source,(wantR?1|8|16:0)|(wantW?4|8:0),d]);
  }
 }
 finish();
 if(count||!timeout)return count;
 // Restore original interests before a parked call's readiness re-evaluation.
 c.task.selectSets={pointers,sets};
 if(k.deadlines[c.index]===Infinity&&timeout!==Infinity){
  k.deadlines[c.index]=k.clock.relativeDeadline(timeout);
 }
 return k.park(c,sources,k.deadlines[c.index],0);
}
export function registerWaits(k,put){
 const duration=(mem,ptr,micros=false)=>{if(!ptr)return Infinity;if(!mem.range(ptr,16))return -14;mem.pair(ptr,k.uapi.pair);const sec=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];mem.pair(ptr+8,k.uapi.pair);const fraction=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];/* select(2) normalises tv_usec (kern_select carries usec / 1e6 into the seconds before it validates), so only a negative field is invalid and sec * 1e9 + usec * 1e3 is already the normalised duration; a timespec's tv_nsec >= 1e9 is invalid */if(sec<0||fraction<0||!micros&&fraction>=1e9)return -22;return sec*1e9+fraction*(micros?1000:1);};
 put(271,c=>{const timeout=duration(c.task.mem,k.uapi.pointer(c,2));if(timeout<0)return timeout;armTimeoutBack(c.task,c.sequence,k.uapi.pointer(c,2),1,timeout,k.clock);const saved=c.number;
  const task=c.task,ptr=k.uapi.pointer(c,0),count=c.u32(1);if(count>65536||!task.mem.range(ptr,count*8))return count>65536?-22:-14;
  {const prepared=task.mem.prepareWrite(ptr,count*8);if(prepared<0)return prepared;}   // ppoll writes revents (WRITE admission first)
  let ready=0;const sources=[];for(let n=0;n<count;n++){const at=ptr+n*8,fd=task.mem.i32(at),wanted=windowView(task.mem,at+4,2).getUint16(0,true),d=fd>=0?task.process.fds.get(fd):null,mask=fd<0?0:d?d.file.pollMask()&(wanted|8|16|32):32;windowStore(task.mem,at+6,2,(b,v)=>v.setUint16(0,mask,true));if(mask)ready++;else if(d?.file.source)sources.push([d.file.source,wanted|8|16,d]);}
  task.mem.written(ptr,count*8);   // K1: the revents stores notified
  if(ready||!timeout)return ready;if(k.deadlines[c.index]===Infinity&&timeout!==Infinity)k.deadlines[c.index]=k.clock.relativeDeadline(timeout);return k.park(c,sources,k.deadlines[c.index],0);});
 put(23,c=>select(k,c,true,duration));put(270,c=>select(k,c,false,duration));
 const create=(c,flags)=>flags&~OPEN.CLOEXEC?-22:k.installFile(c.task,new EpollSet(c.task.process.fds),2,(flags&OPEN.CLOEXEC)!==0);
 put(213,c=>c.i32(0)<=0?-22:create(c,0));put(291,c=>create(c,c.u32(0)));
 put(233,c=>{
  const ep=c.task.process.fds.get(c.i32(0)),target=c.task.process.fds.get(c.i32(2));
  // O_PATH cannot enter an epoll interest list.
  if(!ep||!target||(target.flags&OPEN.PATH))return -9;
  if(!ep.file.ctl||c.i32(0)===c.i32(2))return -22;
  const op=c.i32(1),ptr=k.uapi.pointer(c,3);if(op!==2&&!c.task.mem.range(ptr,12))return -14;const events=op===2?0:c.task.mem.u32(ptr);if(op!==2)c.task.mem.pair(ptr+4,k.uapi.pair);return ep.file.ctl(op,c.i32(2),events,k.uapi.pair[0],k.uapi.pair[1]);});
 const wait=(c,ts=false)=>{
  const resuming = k.resuming === c.index;
  // pwait2 admits its timespec before mask, descriptor or ready output.
  // After parking, the kernel's absolute deadline owns the timeout, not mutable caller bytes.
  const deadline = k.deadlines[c.index];
  const timeout = resuming ? deadline === Infinity ? Infinity : Math.max(0, deadline - k.clock.monotonicNs()) :
   ts ? duration(c.task.mem, k.uapi.pointer(c, 3)) : c.i32(3) < 0 ? Infinity : c.i32(3) * 1e6;
  if(timeout<0)return timeout;
  let mask=0, maskLow=0, maskHigh=0;
  if(!resuming&&(c.number===281||ts)) {
   mask=k.uapi.pointer(c,4);
   // A NULL mask ignores its size; a non-NULL mask requires the complete unsigned size8.
   if(mask) {
    if(c.lo(5)!==8||c.hi(5)!==0)return -22;
    if(mask<0||!c.task.mem.range(mask,8))return -14;
    maskLow=c.task.mem.u32(mask);maskHigh=c.task.mem.u32(mask+4);
   }
  }
  const ep=c.task.process.fds.get(c.i32(0));
  if(!ep)return -9;
  if(!ep.file.collect)return -22;
  const maximum=c.i32(2),ptr=k.uapi.pointer(c,1);
  if(maximum<=0)return -22;
  if(ptr<0)return -14;
  let at=ptr;const count=ep.file.collect(maximum,(events,lo,hi)=>{
   if(!at)return -14;
   const mem=c.task.mem,status=mem.putU32(at,events);
   if(status<0)return status;
   k.uapi.pair[0]=lo;k.uapi.pair[1]=hi;
   const dataStatus=mem.putPair(at+4,k.uapi.pair);
   if(dataStatus<0)return dataStatus;
   at+=12;return 0;
  });
  if(count<0)return count;
  // Short returns restore the original mask before any pending signal is delivered.
  if(count||!timeout)return count;
  if(mask)k.signals.beginEpollMask(c.task,maskLow,maskHigh);
  // A newly unmasked pending signal must not sleep; the existing reply path preserves both mask phases.
  if(c.task.epollMask&&k.signals.hint(c.task))return -4;
  if(k.deadlines[c.index]===Infinity&&timeout!==Infinity)k.deadlines[c.index]=k.clock.relativeDeadline(timeout);return k.park(c,[[ep.file.source,1,ep]],k.deadlines[c.index],0);};
 put(232,c=>wait(c));put(281,c=>wait(c));put(441,c=>wait(c,true));
}
