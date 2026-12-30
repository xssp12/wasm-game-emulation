// ITIMER_REAL uses one monotonic deadline and the core's drift-free overrun logic.
export function registerIntervals(k,put){
 const value=(mem,ptr)=>{if(!mem.range(ptr,16))return -14;mem.pair(ptr,k.uapi.pair);const sec=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];mem.pair(ptr+8,k.uapi.pair);const us=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];return sec<0||us<0||us>=1e6||!Number.isSafeInteger(sec*1e9+us*1000)?-22:sec*1e9+us*1000;};
 const write=(mem,ptr,remaining,period)=>{k.uapi.writeScalar(mem,ptr,Math.floor(period/1e9));k.uapi.writeScalar(mem,ptr+8,Math.floor(period%1e9/1000));k.uapi.writeScalar(mem,ptr+16,Math.floor(remaining/1e9));k.uapi.writeScalar(mem,ptr+24,Math.floor(remaining%1e9/1000));return 0;};
 put(36,c=>{if(c.i32(0)!==0)return -22;const mem=c.task.mem,ptr=k.uapi.pointer(c,1);if(!ptr||!mem.range(ptr,32))return -14;k.intervals.remaining(c.task.process.timerSlot,k.clock.monotonicNs(),k.uapi.pair);return write(mem,ptr,k.uapi.pair[0],k.uapi.pair[1]);});
 put(38,c=>{if(c.i32(0)!==0)return -22;const mem=c.task.mem,input=k.uapi.pointer(c,1),old=k.uapi.pointer(c,2);if(old&&!mem.range(old,32))return -14;
  const period=input?value(mem,input):0,initial=input?value(mem,input+16):0;if(period<0||initial<0)return period<0?period:initial;const slot=c.task.process.timerSlot,now=k.clock.monotonicNs();k.intervals.remaining(slot,now,k.uapi.pair);const remaining=k.uapi.pair[0],previous=k.uapi.pair[1];
  const status=k.intervals.set(slot,initial,period,now);if(status<0)return status;if(old)write(mem,old,remaining,previous);return 0;});
 put(37,c=>{const slot=c.task.process.timerSlot,now=k.clock.monotonicNs();k.intervals.remaining(slot,now,k.uapi.pair);const previous=Math.ceil(k.uapi.pair[0]/1e9),status=k.intervals.set(slot,c.u32(0)*1e9,0,now);return status<0?status:previous;});
}
