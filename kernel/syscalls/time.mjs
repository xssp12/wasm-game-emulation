// Time handlers use one authoritative domain and absolute blocked deadlines.
import {rawWrite, windowStore} from '../core/raw-write.mjs';   // syscalls on VAs
import {registerTimerDescriptors} from './timerfd.mjs';
export function registerTime(k,put){
 const writePair=(c,ptr,seconds,fraction)=>{if(!ptr||!c.task.mem.range(ptr,16))return -14;k.uapi.writeScalar(c.task.mem,ptr,seconds);return k.uapi.writeScalar(c.task.mem,ptr+8,fraction);};
 const sample=(c,id,ptr)=>{let value=k.clock.read(id,k.uapi.pair,id===3?c.task.started:c.task.process.started);if(value<0)return value;
  return value===0&&[0,5,8,11].includes(id)?writePair(c,ptr,k.uapi.pair[0],k.uapi.pair[1]):writePair(c,ptr,Math.floor(value/1e9),value%1e9);};
 put(228,c=>sample(c,c.i32(0),k.uapi.pointer(c,1)));
 put(229,c=>{if(![0,1,2,3,4,5,6,7,8,9,11].includes(c.i32(0)))return -22;const ptr=k.uapi.pointer(c,1);return ptr===0?0:writePair(c,ptr,0,1000);});
 put(96,c=>{const ptr=k.uapi.pointer(c,0);if(!ptr)return 0;const status=k.clock.realtime(k.uapi.pair);return status<0?status:writePair(c,ptr,k.uapi.pair[0],Math.floor(k.uapi.pair[1]/1000));});
 put(201,c=>{const status=k.clock.realtime(k.uapi.pair);if(status<0)return status;const sec=k.uapi.pair[0],ptr=k.uapi.pointer(c,0);return ptr&&k.uapi.writeScalar(c.task.mem,ptr,sec)<0?-14:sec;});
 const sleep=(c,id,flags,req)=>{
  if(![0,1,2,3,4,5,6,7,8,9,11].includes(id)||flags&~1)return -22;const mem=c.task.mem;if(!mem.range(req,16))return -14;
  mem.pair(req,k.uapi.pair);const seconds=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];mem.pair(req+8,k.uapi.pair);const ns=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];
  const realAbs=(flags&1)!==0&&[0,5,8,11].includes(id);   // rtsleep: an epoch time is not a safe ns count; realtimeDeadline converts the difference
  if(seconds<0||ns<0||ns>=1e9||!Number.isSafeInteger(seconds)||!realAbs&&!Number.isSafeInteger(seconds*1e9+ns))return -22;
  let deadline=k.deadlines[c.index];if(deadline===Infinity){deadline=flags&1?([0,5,8,11].includes(id)?k.clock.realtimeDeadline(seconds,ns):seconds*1e9+ns):k.clock.relativeDeadline(seconds*1e9+ns);if(deadline<0)return deadline;k.deadlines[c.index]=deadline;}
  if(deadline<=k.clock.monotonicNs()){k.deadlines[c.index]=Infinity;return 0;}return k.park(c,[],deadline,0);
 };
 put(35,c=>sleep(c,1,0,k.uapi.pointer(c,0)));put(230,c=>sleep(c,c.i32(0),c.u32(1),k.uapi.pointer(c,2)));
 put(100,c=>{const ptr=k.uapi.pointer(c,0);if(ptr){const mem=c.task.mem,status=rawWrite(mem,ptr,32,()=>windowStore(mem,ptr,32,b=>{b.fill(0);}));if(status<0)return status;}return Math.floor((k.clock.monotonicNs()-k.clock.baseNs)/1e7);});
 put(98, c => {
  const who = c.i32(0);
  // signed low-word selector validation precedes output access and sampling.
  if (who !== -1 && who !== 0 && who !== 1) return -22;
  const ptr = k.uapi.pointer(c, 1);
  if (!ptr || !c.task.mem.range(ptr, 144)) return -14;
  // A refused authority must not mutate the caller's output or become an elapsed value.
  const now = k.clock.monotonicNs();
  if (now < 0) return now;
  const mem = c.task.mem, prepared = mem.prepareWrite(ptr, 144);
  if (prepared < 0) return prepared;
  windowStore(mem, ptr, 144, (b, v) => {   // syscalls on VAs
  b.fill(0);
  // Preserve the established guest elapsed-clock model; native CPU accounting is a separate gate.
  const elapsed = now - (who === 1 ? c.task.started : c.task.process.started);
  const seconds = Math.floor(elapsed / 1e9), micros = Math.floor(elapsed % 1e9 / 1000);
  v.setUint32(0, seconds, true);
  v.setUint32(4, Math.floor(seconds / 4294967296), true);
  v.setUint32(8, micros, true);
  v.setUint32(12, Math.floor(micros / 4294967296), true);
  });
  mem.written(ptr, 144);
  return 0;
 });
 registerTimerDescriptors(k,put);
}
