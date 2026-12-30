// Signal syscall records and selectors over the injected signal/task services.
export function registerSignals(k,put){
 const ptr=(c,n)=>k.uapi.pointer(c,n);
 put(13,c=>c.lo(3)!==8||c.hi(3)!==0?-22:k.signals.action(c.task,c.i32(0),ptr(c,1),ptr(c,2)));
 put(14,c=>c.lo(3)!==8||c.hi(3)!==0?-22:k.signals.maskCall(c.task,c.i32(0),ptr(c,1),ptr(c,2)));
 put(127,c=>{
  const size=c.lo(1);if(size>8||c.hi(1)!==0)return -22;if(!size)return 0;
  const p=ptr(c,0),task=c.task,mem=task.mem;if(!p||!mem.range(p,size))return -14;
  const low=(task.pending[0]|task.process.signals.pending[0])&task.mask[0],high=(task.pending[1]|task.process.signals.pending[1])&task.mask[1];
  const status=mem.prepareWrite(p,size);if(status<0)return status;
  {const w=mem.window(p,size,'write');for(let index=0;index<size;index++)w.bytes[index]=(index<4?low:high)>>>((index&3)*8);w.commit(size);}   // syscalls on VAs
  mem.written(p,size);return 0;
 });
 put(62,c=>{const id=c.i32(0),sig=c.i32(1);if(sig<0||sig>64)return -22;let count=0;
  for(const p of k.processes.values())if(!p.zombie&&(id>0?p.pid===id:id===0?p.group===c.task.process.group:id===-1?p.pid!==c.task.process.pid&&p.pid>1:p.group===-id)){k.signals.send(p,sig,null,{sender:c.task.process.pid,code:0});count++;}return count?0:-3;});
 put(200,c=>{const t=k.tasks.get(c.u32(0));return t?k.signals.send(t.process,c.i32(1),t,{sender:c.task.process.pid,code:-6}):-3;});
 put(234,c=>{const t=k.tasks.get(c.u32(1));return !t||c.i32(0)>0&&t.process.pid!==c.u32(0)?-3:k.signals.send(t.process,c.i32(2),t,{sender:c.task.process.pid,code:-6});});
 put(131,c=>k.signals.stackCall(c.task,ptr(c,0),ptr(c,1)));

 put(15,c=>{const status=k.signals.restore(c.task);return status<0?status:-4294967299;});
 put(34,c=>k.park(c,[]));
 put(128,c=>{if(c.lo(3)!==8||c.hi(3)!==0)return -22;const set=ptr(c,0);return !set?-14:k.signals.wait(c,set,ptr(c,1),ptr(c,2));});
 put(130,c=>{
  if(c.lo(1)!==8||c.hi(1)!==0)return -22;const task=c.task;
  if(k.resuming!==task.index||!task.suspendedMask){const p=ptr(c,0);if(!p||!task.mem.range(p,8))return -14;
   task.suspendedMask=[task.mask[0],task.mask[1]];task.mask[0]=task.mem.u32(p)&~262400;task.mask[1]=task.mem.u32(p+4);}
  return k.signals.hint(task)?-4:k.park(c,[]);
 });
}
