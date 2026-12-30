// NTSYNC file capabilities over the declared core interface and injected kernel wait port.
import {NtsyncCore} from './ntsync-core.mjs';
import {OBJECT_KIND} from './ntsync-state.mjs';
import {NTSYNC as N} from '../abi/consts.mjs';
import {TABLES} from '../abi/layout.mjs';
import {divideUnsigned} from '../abi/int64.mjs';
export class NtsyncBinding {
 constructor(kernel){
  this.k=kernel;this.words=new Uint32Array(2);this.result=new Int32Array(2);this.divided=new Float64Array(2);this.creates=new Map([[N.CREATE_SEM,OBJECT_KIND.SEM],[N.CREATE_MUTEX,OBJECT_KIND.MUTEX],[N.CREATE_EVENT,OBJECT_KIND.EVENT]]);this.ids=new Float64Array(64);this.output=new Float64Array(1024);
  this.offsets=Object.fromEntries(TABLES.ntsync_wait.fields.map(f=>[f[0],f[1]]));
  this.core=new NtsyncCore({complete:(token,status,index)=>{const slot=token%1024,sequence=Math.floor(token/1024),task=kernel.bySlot[slot];
   if(!task||!kernel.ledger.pending(slot,task.serial,sequence))return;
   if(status===0||status===-130)task.mem.putU32(this.output[slot],index);
   kernel.loop.wake(slot,task.serial,sequence,status);}});
  kernel.loop.waitKinds[2]={cancel:ticket=>this.core.cancel(ticket,-125)};
 }
 device(){return {kind:'ntsync',seekable:false,statusFlags:32768,read:()=>-22,write:()=>-22,pollMask:()=>5,
  stat:()=>({mode:8576,size:0,nlink:1,ino:0,dev:2049,rdev:0,mtime:[0,0]}),release:()=>{},ioctl:(op,ptr,mem,call)=>this.deviceIo(op,ptr,mem,call)};}
 object(id,kind){const binding=this;return {kind:'ntsync-object',ntsyncId:id,ntsyncKind:kind,seekable:false,read:()=>-22,write:()=>-22,pollMask:()=>5,
  stat:()=>({mode:384,size:0,nlink:1,ino:0,dev:2049,rdev:0,mtime:[0,0]}),release(){binding.core.state.release(id);},ioctl:(op,ptr,mem)=>this.objectIo(id,kind,op,ptr,mem)};}
 deviceIo(op,ptr,mem,call){
  const kind=this.creates.get(op);
  if(kind){if(!mem.range(ptr,8))return -14;const id=this.core.state.create(kind,mem.u32(ptr),mem.u32(ptr+4));if(id<0)return id;
   const fd=this.k.installFile(call.task,this.object(id,kind),2,true);return fd;}
  if(op!==N.WAIT_ANY&&op!==N.WAIT_ALL)return -25;
  if(!mem.range(ptr,40))return -14;const o=this.offsets,count=mem.u32(ptr+o.count),flags=mem.u32(ptr+o.flags),owner=mem.u32(ptr+o.owner),alertFd=mem.u32(ptr+o.alert);
  if(count>64||flags&~1||!owner||mem.u32(ptr+o.pad))return -22;
  mem.pair(ptr+o.objs,this.words);const objs=this.words[1]*4294967296+this.words[0];if(this.words[1]&&!mem.va||!mem.range(objs,count*4))return -14;// syscalls on addresses above 4 GiB (the whole 64-bit array pointer in a translated space)
  for(let index=0;index<count;index++){const d=call.task.process.fds.get(mem.i32(objs+index*4));if(!d?.file.ntsyncId)return -22;this.ids[index]=d.file.ntsyncId;}
  let alert=0;if(alertFd){const d=call.task.process.fds.get(alertFd);if(!d||d.file.ntsyncKind!==OBJECT_KIND.EVENT)return -22;alert=d.file.ntsyncId;}
  mem.pair(ptr+o.timeout,this.words);let deadline=Infinity;
  if(this.words[0]!==4294967295||this.words[1]!==4294967295){
   const status=divideUnsigned(this.words[0],this.words[1],1000000000,this.divided);if(status<0)return status;
   if(flags&1)deadline=this.k.clock.realtimeDeadline(this.divided[0],this.divided[1]);else{deadline=this.words[1]*4294967296+this.words[0];if(!Number.isSafeInteger(deadline))return -75;}
   if(deadline<0)return deadline;}
  const token=call.sequence*1024+call.index,wait=this.core.wait(this.ids,count,owner,op===N.WAIT_ALL,alert,deadline,this.k.clock.monotonicNs(),token,this.result);
  if(wait===0||wait===-130){mem.putU32(ptr+o.index,this.result[0]);return wait;}if(wait<0)return wait;
  this.output[call.index]=ptr+o.index;call.task.blocked=true;const blocked=call.block(2,wait,deadline);if(blocked<0){this.core.cancel(wait,-125);call.task.blocked=false;return blocked;}return -4294967297;
 }
 objectIo(id,kind,op,ptr,mem){
  const reads=[N.SEM_READ,N.MUTEX_READ,N.EVENT_READ],expected=[OBJECT_KIND.SEM,OBJECT_KIND.MUTEX,OBJECT_KIND.EVENT];
  const read=reads.indexOf(op);if(read>=0){if(expected[read]!==kind)return -22;if(!mem.range(ptr,8))return -14;const status=this.core.state.read(id,this.words);
   if(status===0||status===-130){mem.putU32(ptr,this.words[0]);mem.putU32(ptr+4,this.words[1]);}return status;}
  const known=[N.SEM_RELEASE,N.MUTEX_UNLOCK,N.MUTEX_KILL,N.EVENT_SET,N.EVENT_RESET,N.EVENT_PULSE];if(!known.includes(op))return -25;
  const required=op===N.SEM_RELEASE?OBJECT_KIND.SEM:[N.MUTEX_UNLOCK,N.MUTEX_KILL].includes(op)?OBJECT_KIND.MUTEX:OBJECT_KIND.EVENT;
  if(kind!==required)return -22;if(!mem.range(ptr,op===N.MUTEX_UNLOCK?8:4))return -14;
  let status;if(op===N.SEM_RELEASE)status=this.core.state.semRelease(id,mem.u32(ptr),this.words);
  else if(op===N.MUTEX_UNLOCK)status=this.core.state.mutexUnlock(id,mem.u32(ptr),this.words);
  else if(op===N.MUTEX_KILL)return this.core.state.mutexKill(id,mem.u32(ptr));
  else if(op===N.EVENT_SET)status=this.core.state.eventSet(id,this.words);else if(op===N.EVENT_RESET)status=this.core.state.eventReset(id,this.words);else status=this.core.state.eventPulse(id,this.words);
  if(status===0){if(op===N.MUTEX_UNLOCK)mem.putU32(ptr+4,this.words[1]);else mem.putU32(ptr,this.words[0]);}return status;
 }
}
