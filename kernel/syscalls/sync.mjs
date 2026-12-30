// Futex scalar validation and encoded wake-op over shared32-bit words.
import {FutexQueues} from '../services/ipc/futex.mjs';
import {wakeOperation,atomicWakeOperation,wakeCompare} from '../abi/futex-op.mjs';
import {futexTime} from '../abi/futex-time.mjs';
import {SemaphoreNamespace} from '../services/ipc/semaphore.mjs';
export function registerSync(k,put){
 const semaphores = new SemaphoreNamespace(k);
 k.semaphores = semaphores.sets;
 k.unsupportedCounts ??= new Map();
 put(64, call => semaphores.create(call));
 put(66, call => semaphores.control(call));
 put(65, call => semaphores.operate(call));
 put(220, call => semaphores.operate(call));
 const decoded=new Int32Array(4);k.futex=new FutexQueues(k);k.futexWake=(memory,address,count)=>k.futex.wake(memory,address,count);
 put(202,c=>{const mem=c.task.mem,address=k.uapi.pointer(c,0),raw=c.u32(1),op=raw&127;
  const value=c.i32(2),timeout=k.uapi.pointer(c,3),other=k.uapi.pointer(c,4),last=c.u32(5);
  let deadline=Infinity;
  if((op===0||op===9)&&timeout){const status=futexTime(mem,timeout,k.uapi.pair,op===9&&!!(raw&256));if(status<0)return status;const seconds=k.uapi.pair[0],ns=k.uapi.pair[1];
   deadline=op===0?k.clock.relativeDeadline(seconds*1e9+ns):raw&256?k.clock.realtimeDeadline(seconds,ns):seconds*1e9+ns;if(deadline<0)return deadline;}
  if((op===9||op===10)&&last===0)return -22;
  if(address<0)return -14;if(address%4)return -22;if(!mem.range(address,4))return -14;
  if(op===1||op===10)return k.futex.wake(c.task.process.space,address,Math.max(1,value));/* keyed by the space */
  if(op===3||op===4){if(value<0||c.i32(3)<0)return -22;if(other<0)return -14;if(other%4)return -22;if(!mem.range(other,4))return -14;
   if(op===4&&mem.i32(address)!==(last|0))return -11;return k.futex.requeue(c.task.process.space,address,other,value,c.i32(3));}
  if(op===0||op===9)return k.futex.wait(c,address,value,deadline);
  if(op===5){if(other%4)return -22;if(!mem.range(other,4,'write'))return -14;const status=wakeOperation(last,decoded);if(status<0)return status;
   const prepared=mem.prepareWrite(other,4);if(prepared<0)return prepared;mem.refresh();const old=atomicWakeOperation(mem.words,mem.at(other,4)/4,decoded);mem.written(other,4);return k.futex.wake(c.task.process.space,address,Math.max(1,value))+(wakeCompare(old,decoded)?k.futex.wake(c.task.process.space,other,Math.max(1,c.i32(3))):0);}

  return -38;});
}
