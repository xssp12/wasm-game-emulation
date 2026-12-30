// File locks are owned by a process id or by the live open description.
import {windowStore, windowView} from '../../core/raw-write.mjs';   // syscalls on VAs
import {WatchSource} from '../../core/watch-index.mjs';
export class RecordLocks {
 constructor(){this.files=new Map();}
 state(file){const key=file.node??file;let state=this.files.get(key);if(!state){state={key,locks:[],source:new WatchSource()};this.files.set(key,state);}return state;}
 conflict(state,owner,type,start,end){return state.locks.find(lock=>lock.owner!==owner&&lock.start<end&&start<lock.end&&(type===1||lock.type===1));}
 set(state,owner,pid,type,start,end){
  const next=[];for(const lock of state.locks){if(lock.owner!==owner||lock.start>=end||lock.end<=start){next.push(lock);continue;}
   if(lock.start<start)next.push({...lock,end:start});if(lock.end>end)next.push({...lock,start:end});}
  if(type!==2)next.push({owner,pid,type,start,end});next.sort((a,b)=>a.start-b.start);state.locks=next;state.source.change(1);return 0;
 }
 release(owner,key){for(const state of this.files.values()){if(key!==undefined&&state.key!==key)continue;const next=state.locks.filter(lock=>lock.owner!==owner);if(next.length!==state.locks.length){state.locks=next;state.source.change(1);}}}
 releaseProcess(pid,node){this.release(pid,node);}
 call(k,c){
  const d=c.task.process.fds.get(c.i32(0));if(!d)return -9;const command=c.i32(1),ofd=command>=36&&command<=38,get=command===5||command===36,wait=command===7||command===38;
  if(![5,6,7,36,37,38].includes(command))return -22;
  const mem=c.task.mem,ptr=k.uapi.pointer(c,2);if(!mem.range(ptr,32))return -14;const head=windowView(mem,ptr,4),type=head.getInt16(0,true),whence=head.getInt16(2,true);
  if(type<0||type>2||whence<0||whence>2||ofd&&mem.i32(ptr+24)!==0)return -22;
  mem.pair(ptr+8,k.uapi.pair);let start=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];mem.pair(ptr+16,k.uapi.pair);const len=(k.uapi.pair[1]|0)*4294967296+k.uapi.pair[0];
  start+=whence===1?d.offset:whence===2?d.file.size??0:0;let end=len===0?Infinity:start+len;if(len<0){end=start;start+=len;}
  if(start<0||!Number.isSafeInteger(start)||end!==Infinity&&!Number.isSafeInteger(end))return -22;
  if(!get&&type!==2&&((type===0&&(d.flags&3)===1)||(type===1&&(d.flags&3)===0)))return -9;
  const state=this.state(d.file),owner=ofd?d:c.task.process.pid,conflict=this.conflict(state,owner,type,start,end);
  if(get){const prepared=mem.prepareWrite(ptr,32);if(prepared<0)return prepared;if(!conflict){windowStore(mem,ptr,2,(b,v)=>v.setInt16(0,2,true));mem.written(ptr,32);return 0;}windowStore(mem,ptr,4,(b,v)=>{v.setInt16(0,conflict.type,true);v.setInt16(2,0,true);});k.uapi.writeScalar(mem,ptr+8,conflict.start);const span=Number.isFinite(conflict.end)?conflict.end-conflict.start:0;k.uapi.writeScalar(mem,ptr+16,span);mem.putU32(ptr+24,conflict.pid);mem.written(ptr,32);return 0;}
  if(type!==2&&conflict)return wait?k.park(c,[[state.source,1,d]]):-11;
  if(ofd&&!d.lockFinalizer){d.lockFinalizer=true;d.onRelease=()=>this.release(d);}
  return this.set(state,owner,ofd?-1:c.task.process.pid,type,start,end);
 }
}
