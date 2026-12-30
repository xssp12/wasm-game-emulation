// Per-process actions and per-thread pending/masks; declared frame interface.
import {SignalFrame} from './frame.mjs';
import {windowStore} from '../../core/raw-write.mjs';   // syscalls on VAs
import {USER_TOP} from '../mm/va-layer.mjs';   // syscalls on VAs
import {withFrameMemory} from '../mm/frame-memory.mjs';
import {SYSCALLS} from '../../abi/syscalls.mjs';
import {SOURCE_FAULT} from '../../abi/consts.mjs';
import {prepareCpuFaultDataV2} from './precise-cpu-fault.mjs';
const IGNORED=Object.freeze([17,18,19,20,21,22,23,28]);
export class Signals {
 constructor(kernel){this.k=kernel;this.frame=new SignalFrame();this.pair=[0,0];this.actionWords=new Uint32Array(16);this.actions=new Map();this.restart=new Set(SYSCALLS.filter(s=>s.flags&1).map(s=>s.nr));}
 attachProcess(process){process.signals={handler:new Uint32Array(128),flags:new Uint32Array(128),restorer:new Uint32Array(128),mask:new Uint32Array(128),pending:[0,0],codes:new Int32Array(64),senders:new Uint32Array(64),addresses:new Uint32Array(64)};}
 attachTask(task) {
  task.mask = new Uint32Array(2); task.pending = new Uint32Array(2);
  task.codes = new Int32Array(64); task.senders = new Uint32Array(64); task.addresses = new Uint32Array(64);
  task.alternate = {sp: 0, size: 0, flags: 2};
  task.suspendedMask = null; task.epollMask = false; task.returnFault = false;
 }
 beginEpollMask(task, low, high) {
  // The frame saves the original mask while delivery uses the admitted temporary mask.
  task.suspendedMask = [task.mask[0], task.mask[1]];
  task.mask[0] = low & ~262400; task.mask[1] = high;
  task.epollMask = true;
  this.k.loop.owners[task.index].setHint(this.hint(task));
 }
 endEpollMask(task) {
  if (!task.epollMask) return;
  task.epollMask = false;
  // A delivered frame already owns the saved mask; do not overwrite its active handler mask.
  if (task.suspendedMask) {
   task.mask[0] = task.suspendedMask[0]; task.mask[1] = task.suspendedMask[1];
   task.suspendedMask = null;
  }
 }
 ignored(process,sig){const at=(sig-1)*2,handler=process.signals.handler;return handler[at]===1&&!handler[at+1]||!handler[at]&&!handler[at+1]&&IGNORED.includes(sig);}
 blocked(task,sig){return !!(task.mask[(sig-1)>>>5]&(1<<((sig-1)&31)));}
 setPending(record,sig,info){const index=sig-1;record.pending[index>>>5]|=1<<(index&31);(this.signalled??=new Set()).add(record);   // hintscan: a record with a pending bit
 record.codes[index]=info.code??0;record.senders[index]=info.sender??0;record.addresses[index]=info.address??0;}
 take(task){
  if(!(task.pending[0]|task.pending[1]|task.process.signals.pending[0]|task.process.signals.pending[1]))return null;
  const process=task.process;for(let sig=1;sig<=64;sig++){const index=sig-1,word=index>>>5,bit=1<<(index&31);if(this.blocked(task,sig))continue;
   let record;if(task.pending[word]&bit)record=task;else if(process.signals.pending[word]&bit)record=process.signals;else continue;
   record.pending[word]&=~bit;if(this.ignored(process,sig))continue;return {signal:sig,code:record.codes[index],sender:record.senders[index],address:record.addresses[index]};}
  return null;
 }
 hint(task){for(let word=0;word<2;word++)if((task.pending[word]|task.process.signals.pending[word])&~task.mask[word])return 1;return 0;}
 // the kernel re-ran a woken call (host-kernel.mjs resume) and it parked AGAIN because its condition did not hold: a signal that `send` did not act on (the wake was pending) interrupts it now.
 redriven(index){const task=this.k.bySlot[index];if(task&&!task.dead&&task.blocked&&!this.k.loop.queued[index]&&this.hint(task))this.k.interrupt(task);}
 send(process,sig,task=null,info={}){
  if(!Number.isInteger(sig)||sig<0||sig>64)return -22;if(!process||process.zombie||task?.dead)return -3;if(!sig)return 0;
  if(this.ignored(process,sig))return 0;const at=(sig-1)*2,handler=process.signals.handler;
  if(sig===9){this.k.exitProcess(process,sig,true);return 0;}
  if(!task){for(const candidate of process.threads.values())if(!candidate.dead&&!this.blocked(candidate,sig)){if(!task||candidate.blocked)task=candidate;if(candidate.blocked)break;}}
  if(task&&!this.blocked(task,sig)&&!handler[at]&&!handler[at+1]){this.k.exitProcess(process,sig,true);return 0;}
  this.setPending(task??process.signals,sig,info);
  if(task){this.k.loop.owners[task.index].setHint(this.hint(task));if(task.signalWait&&task.signalWait[(sig-1)>>>5]&(1<<((sig-1)&31)))this.k.enqueue(task.index);
   else if(task.blocked&&!this.k.loop.queued[task.index]&&!this.k.ready[task.index]&&this.hint(task))this.k.interrupt(task);}     // a woken source (k.ready) re-runs the call first: Linux looks at the condition before the pending signals (do_wait, do_poll)
  else for(const waiter of process.threads.values())if(!waiter.dead&&waiter.blocked&&waiter.signalWait&&waiter.signalWait[(sig-1)>>>5]&(1<<((sig-1)&31))){this.k.enqueue(waiter.index);break;}
  return 0;
 }
 action(task,sig,newPtr,oldPtr){
  const mem=task.mem;if(newPtr&&!mem.range(newPtr,32))return -14;
  if(sig<1||sig>64||newPtr&&(sig===9||sig===19))return -22;
  const p=task.process.signals,at=(sig-1)*2,words=this.actionWords;
  if(newPtr){for(let word=0;word<8;word++)words[word+8]=mem.u32(newPtr+word*4);words[14]&=~262400;}
  for(let part=0;part<4;part++){
   const store=part===0?p.handler:part===1?p.flags:part===2?p.restorer:p.mask,word=part*2;
   words[word]=store[at];words[word+1]=store[at+1];
   if(newPtr){store[at]=words[word+8];store[at+1]=words[word+9];}
  }
  if(newPtr&&p.handler[at]===1&&p.handler[at+1]===0){
   const index=sig-1;this.discard(p,index);
   for(const thread of task.process.threads.values()){this.discard(thread,index);this.k.loop.owners[thread.index].setHint(this.hint(thread));}
  }
  if(oldPtr){if(!mem.range(oldPtr,32))return -14;for(let word=0;word<8;word++)mem.putU32(oldPtr+word*4,words[word]);}
  return 0;
 }
 discard(record,index){record.pending[index>>>5]&=~(1<<(index&31));record.codes[index]=0;record.senders[index]=0;record.addresses[index]=0;}
 maskCall(task, how, set, old) {
  const mem = task.mem, previousLow = task.mask[0], previousHigh = task.mask[1];
  if (set) {
   // snapshot the whole input before selector validation or aliased copyout.
   if (!mem.range(set, 8)) return -14;
   const low = mem.u32(set) & ~262400, high = mem.u32(set + 4);
   if (how < 0 || how > 2) return -22;
   // KILL and STOP cannot enter the mask; the previous words stay available for copyout.
   if (how === 0) {
    task.mask[0] |= low;
    task.mask[1] |= high;
   } else if (how === 1) {
    task.mask[0] &= ~low;
    task.mask[1] &= ~high;
   } else {
    task.mask[0] = low;
    task.mask[1] = high;
   }
  }
  this.k.loop.owners[task.index].setHint(this.hint(task));
  if (!old) return 0;
  // Native commits the mask first, copies the accessible old-mask prefix, then reports EFAULT.
  const accessible = mem.range(old, 0) ? Math.min(8, (mem.va ? USER_TOP : mem.byteLimit) - old) : 0;   // syscalls on VAs (the VA limit, not the box size)
  if (accessible) {
   const prepared = mem.prepareWrite(old, accessible);
   if (prepared < 0) return prepared;
   for (let byte = 0; byte < accessible; byte++) {
    const word = byte < 4 ? previousLow : previousHigh;
    mem.bytes[mem.at(old + byte, 1)] = word >>> ((byte & 3) * 8);
   }
   mem.written(old, accessible);
  }
  return accessible === 8 ? 0 : -14;
 }
 restartable(task,number){
  if(number!==202)return this.restart.has(number);
  // Original architectural arguments survive the local interrupt request scratch.
  task.cpu.reg(6,this.pair);const op=this.pair[0]&127;
  if(op!==0&&op!==9)return false;
  task.cpu.reg(10,this.pair);return !(this.pair[0]|this.pair[1]);
 }
 deliver(task,result,number,interrupted=false,fault=null,preserveCpu=false,deferFaultFailure=false){
  const info=fault??this.take(task);if(!info){if(!preserveCpu)task.cpu.complete(result);return 0;}
  const p=task.process.signals,at=(info.signal-1)*2,action={handler:[p.handler[at],p.handler[at+1]],restorer:[p.restorer[at],p.restorer[at+1]],flags:p.flags[at],mask:[p.mask[at],p.mask[at+1]]};
  if(!action.handler[0]&&!action.handler[1]){this.k.exitProcess(task.process,info.signal,true);return 2;}
  const blocked=task.suspendedMask??task.mask,restart=interrupted&&!!(action.flags&0x10000000)&&this.restartable(task,number);
  info.uid=this.k.uid;const status=withFrameMemory(task.cpu,()=>this.frame.build(task.cpu,action,info,{blocked,deliveryMask:task.mask,alternate:task.alternate,result,number,restart,fault:!!fault,preserveCpu}));
  if(status<0){
   // A v2 source owner must retain its task/references on frame failure; no early guest retirement.
   if(deferFaultFailure)return Object.freeze({ok:false,code:'FAULT_FRAME_FAILURE',errno:-status,signal:11});
   this.k.exitProcess(task.process,11,true);return 2;
  }
  task.mask[0]=this.frame.mask[0];task.mask[1]=this.frame.mask[1];task.suspendedMask=null;
  if(action.flags&0x80000000){p.handler[at]=0;p.handler[at+1]=0;}return 1;
 }
 stackCall(task,next,old,rsp=task.cpu.number(4)){const mem=task.mem,alt=task.alternate,onstack=!(alt.flags&2)&&rsp>alt.sp&&rsp<=alt.sp+alt.size;
  if(next){if(!mem.range(next,24))return -14;if(onstack)return -1;
   mem.pair(next,this.k.uapi.pair);const sp=this.k.uapi.pair[1]*4294967296+this.k.uapi.pair[0];mem.pair(next+16,this.k.uapi.pair);const size=this.k.uapi.pair[1]*4294967296+this.k.uapi.pair[0],flags=mem.u32(next+8);
   if(flags!==0&&flags!==1&&flags!==2)return -22;if(flags!==2&&size<2048)return -12;
   task.alternate=flags===2?{sp:0,size:0,flags:2}:{sp,size,flags};
  }
  if(old){if(!mem.range(old,24))return -14;this.k.uapi.writeScalar(mem,old,alt.sp);mem.putU32(old+8,onstack?1:alt.flags&2);this.k.uapi.writeScalar(mem,old+16,alt.size);}return 0;}
 restore(task){
  task.returnFault=false;const small=task.process.space.mode32===true,uc=task.cpu.number(4),status=withFrameMemory(task.cpu,()=>this.frame.restore(task.cpu));
  if(this.frame.restored){task.mask[0]=this.frame.mask[0];task.mask[1]=this.frame.mask[1];}if(this.frame.restored&&!small){this.stackCall(task,uc+16,0,uc);}if(status===0)return 0;
  task.returnFault=true;if(!this.frame.restored)task.cpu.complete(0);
  if(this.blocked(task,11)||this.ignored(task.process,11)){this.k.exitProcess(task.process,11,true);return -4294967298;}
  const delivered=this.deliver(task,0,15,false,{signal:11,code:128,addressLo:0,addressHi:0,error:0,trap:0,resumeFlag:false},true);
  return delivered===1?-4294967299:-4294967298;
 }
 fault(task,signal,lo,hi,code){
  const port=this.k.ports.fault??this.k.faultPort;
  // Only the original default decoder's versioned record carries its consumed vector/error.
  const full=port===this.k.faultPort&&typeof port?.readRecordV1==='function';
  const decoded=full?port.readRecordV1(task):port?.read(task);
  if(decoded?.ok===false){
   const error={...decoded,type:'failure',failurePhase:'GUEST_RUNTIME',tid:task.tid,serial:task.serial};task.faultError=error;
   this.k.emit(error);this.k.ports.lifecycle?.failure?.(error);return -4294967298;
  }
  const precise=!!decoded;
  if(precise){signal=decoded.signal;lo=decoded.lo;hi=decoded.hi;code=decoded.code;}
  else if(lo===4&&!hi){signal=5;code=1;}
  else{signal=11;lo=0;hi=0;code=-1;}
  const metadata=precise&&full?{error:decoded.error,trap:decoded.vector}:{};
  return this.#deliverFault(task,signal,lo,hi,code,metadata);
 }
 deferCpuFaultV2(task,record){
  const fault=prepareCpuFaultDataV2(this.k,task,record);
  if(!fault.ok)return fault;
  if(!fault.precise){
   // Attributed state is terminal, never a resumable signal-handler context.
   this.k.emit({type:'failure',code:'IMPRECISE_FAULT',signal:fault.signal,tid:task.tid,serial:task.serial});
   return SOURCE_FAULT.TERMINAL_PENDING;
  }
  // This internal semantic leaf does not consume the reason or release the source owner's references.
  return this.#deliverFault(task,fault.signal,fault.lo,fault.hi,fault.code,fault.metadata,true,true);
 }
 deliverMemoryFaultV1(task,record){
  return this.#memoryFault(task,record,false);
 }
 deferMemoryFaultV1(task,record){
  // The source owner must observe physical worker exit before any direct-fatal task/MM retirement.
  return this.#memoryFault(task,record,true);
 }
 #memoryFault(task,record,deferTerminal){
  // The source runtime's closed completion path supplies original MM classification, without native READY fabrication.
  const fields=record&&Object.getOwnPropertyDescriptors(record);
  const names=['signal','code','addressLow','addressHigh','vector','error'];
  if(!(record.signal===8&&record.code===1&&record.vector===0)&&(!fields||Reflect.ownKeys(fields).length!==names.length||!names.every(key=>
   Object.hasOwn(fields[key]??{},'value')&&Number.isInteger(fields[key].value)&&
   fields[key].value>=0&&fields[key].value<=0xffffffff)||!(record.signal===4&&record.code===2&&record.vector===6&&record.error===0)&&!(record.signal===5&&record.error===0&&(record.code===128&&record.vector===3||record.code===1&&record.vector===1))&&(   // SIGTRAP
   record.signal!==11||   // SIGILL (#UD)
   ![1,2,128].includes(record.code)||![13,14].includes(record.vector))))throw new TypeError('memory fault record');
  return this.#deliverFault(task,record.signal,record.addressLow,record.addressHigh,record.code,
   {error:record.error,trap:record.vector,...(record.signal===4||record.signal===5?{cr2Lo:task.lastCr2?.[0]??0,cr2Hi:task.lastCr2?.[1]??0}:{}),...(record.signal===5?{resumeFlag:false}:{})},deferTerminal);   // SIGTRAP is a trap (no RF)   // SIGILL's cr2
 }
 #hasFaultHandler(task,signal,code,cpuFaultV2,count){
  const at=(signal-1)*2,actions=task.process.signals,low=actions.handler[at],high=actions.handler[at+1];
  return (signal===11||signal===4||signal===5||signal===8)&&code>=0&&(low!==0||high!==0)&&   // SIGILL, SIGTRAP
   !(low===1&&!high)&&!this.blocked(task,signal)&&(count<16||signal===5);   // a breakpoint in a loop is no fault loop
 }
 requiresMemoryFaultFrameV1(task,fault){
  // share the actual delivery predicate; a direct-fatal fault never requires a writable signal stack.
  task.cpu.rip();
  const repeated=this.#noProgress(task,task.cpu.pair[0],task.cpu.pair[1],fault.signal,fault.addressLow,fault.addressHigh);
  return this.#hasFaultHandler(task,11,0,false,repeated?(task.faultCount??0)+1:1);
 }
 // a fault repeats the last one only with the same RIP, address and signal and no map, unmap or
 // protect in between; a handler that fixes the page, or a loop that touches a new address, is progress (D-FAULTSTORM: 16 without progress end the guest)
 #noProgress(task,ripLo,ripHi,signal,lo,hi){
  const space=task.process.space,state=space.version+':'+(space.va?.version??0);
  return task.lastFaultLo===ripLo&&task.lastFaultHi===ripHi&&task.lastFaultSignal===signal&&task.lastFaultAddrLo===lo>>>0&&task.lastFaultAddrHi===hi>>>0&&task.lastFaultState===state;
 }
 #deliverFault(task,signal,lo,hi,code,metadata,deferTerminal=false,cpuFaultV2=false){
  if(signal===11&&metadata?.trap===14)task.lastCr2=[lo>>>0,hi>>>0];   // the thread's last page-fault address (Linux's thread.cr2)
  if(!Number.isInteger(signal)||signal<1||signal>64)return -22;
  task.cpu.rip();
  const ripLo=task.cpu.pair[0],ripHi=task.cpu.pair[1];
  const repeated=this.#noProgress(task,ripLo,ripHi,signal,lo,hi);
  task.faultCount=repeated?(task.faultCount??0)+1:1;
  task.lastFaultLo=ripLo;task.lastFaultHi=ripHi;task.lastFaultSignal=signal;task.lastFaultAddrLo=lo>>>0;task.lastFaultAddrHi=hi>>>0;
  const space=task.process.space;task.lastFaultState=space.version+':'+(space.va?.version??0);
  // Synchronous faults cannot be ignored or masked; v2 #DE eligibility stays with its closed validator.
  if(!this.#hasFaultHandler(task,signal,code,cpuFaultV2,task.faultCount)){
   this.k.emit({type:'fatal-fault',tid:task.tid,signal,lo,hi,code});
   if(deferTerminal)return SOURCE_FAULT.TERMINAL_PENDING;
   this.k.exitProcess(task.process,signal,true);return -4294967298;
  }
  const record=hi?null:task.process.space.covering(lo);
  const mapped=!!record&&(record.owner===task.process.image||record.owner===0);
  const flags=this.deliver(task,0,0,false,{signal,code,addressLo:lo,addressHi:hi,mapped,...metadata},
   false,cpuFaultV2&&deferTerminal);
  if(flags?.ok===false)return flags;
  return flags&1?-4294967299:-4294967298;
 }

 wait(call,set,info,timeout){
  const task=call.task,mem=task.mem;if(!mem.range(set,8))return -14;const mask=this.k.resuming===task.index&&task.signalWait?task.signalWait:[mem.u32(set)&~262400,mem.u32(set+4)];
  let deadline=this.k.deadlines[task.index];if(timeout&&deadline===Infinity){if(!mem.range(timeout,16))return -14;mem.pair(timeout,this.pair);const sec=(this.pair[1]|0)*4294967296+this.pair[0];mem.pair(timeout+8,this.pair);const ns=(this.pair[1]|0)*4294967296+this.pair[0];if(sec<0||ns<0||ns>=1e9)return -22;deadline=this.k.clock.relativeDeadline(sec*1e9+ns);if(deadline<0)return deadline;this.k.deadlines[task.index]=deadline;}
  for(let sig=1;sig<=64;sig++){const n=sig-1,word=n>>>5,bit=1<<(n&31);if(!(mask[word]&bit))continue;const record=task.pending[word]&bit?task:task.process.signals.pending[word]&bit?task.process.signals:null;if(!record)continue;
   record.pending[word]&=~bit;task.signalWait=null;
   if(info){if(!mem.range(info,128))return -14;const status=mem.prepareWrite(info,128);if(status<0)return status;
    windowStore(mem,info,128,(b,v)=>{b.fill(0);v.setUint32(0,sig,true);v.setUint32(8,record.codes[n],true);v.setUint32(16,record.senders[n],true);v.setUint32(20,this.k.uid,true);});mem.written(info,128);}   // syscalls on VAs
   return sig;}
  if(deadline<=this.k.clock.monotonicNs()){task.signalWait=null;return -11;}task.signalWait=mask;return this.k.park(call,[],deadline,-11);
 }
}
