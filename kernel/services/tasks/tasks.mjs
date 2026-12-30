// Task lifecycle and wait semantics over injected allocation, CPU and worker ports.
import {inheritTls} from '../../thread/segment-instructions.mjs';
import {canonicalPath} from '../vfs/exe-path.mjs';   // /proc/PID/exe
import {rawWrite, windowStore} from '../../core/raw-write.mjs';   // syscalls on VAs
import {WorkerOwnership} from './worker-ownership.mjs';
import {ProcessGroups} from './process-groups.mjs';
import {FsContexts} from './fs-contexts.mjs';
import {PHASE,phase} from '../../wire/state.mjs';
import {sourceChannelFor,sourceChannelRevision,instructionEffectsFor} from '../../core/source-channels.mjs';
export class Tasks {
 constructor(kernel) {
  this.k = kernel; this.workers = new WorkerOwnership(kernel);
  this.groups = new ProcessGroups(kernel); this.fs = new FsContexts();
 }
 stop(task) {
  if (task.dead) return;
  // revoke original owner custody before stop callbacks can observe the retiring task.
  this.workers.sources.retire(task);
  task.dead = true; const k = this.k, process = task.process;
  const state = phase(Atomics.load(k.view.words, k.loop.owners[task.index].base));
  const cooperative = task.blocked || state === PHASE.PENDING || state === PHASE.SERVING ||
   state === PHASE.DONE || state === PHASE.PARKED;
  const mode = cooperative ? 'cooperative' : 'forced';
  if (task.clearAddress && this.memoryPeer(task) && task.mem.range(task.clearAddress, 4)) {
   task.mem.putU32(task.clearAddress, 0); k.futexWake?.(process.space, task.clearAddress, 1);
  }
  k.loop.requestStop(task.index, task.serial);
  k.ioRequests.release(task.index, task);
  if (task.tb) {
   process.space.retire?.(process.blockOwner ?? process.image, task.tb,
    task.tb + k.descriptor.threadBlock.size, task.workerLease);
  }
  const envelope = {type: 'kill', tid: task.tid, cell: task.index,
   generation: task.generation, serial: task.serial, mode};
  k.emit(envelope); k.ports.workers?.stop(envelope);
  process.threads.delete(task.tid); k.tasks.delete(task.tid); k.bySlot[task.index] = null;
  // Core FS records have no guest/native backing lease; stopped tasks cannot retain a usable association.
  this.fs.release(task.fs); task.fs = null;
 }
 memoryPeer(task){
  for(const other of this.k.tasks.values())if(!other.dead&&other!==task&&other.process.space===task.process.space&&other.process.image===task.process.image)return true;
  return false;
 }
 exitThread(task,code){const p=task.process;p.exitStatus=(code&255)<<8;this.stop(task);if(!p.threads.size)this.exitProcess(p,code,false);}
 exitProcess(process,code,signal=false){
  if(process.zombie)return;const k=this.k;process.exitStatus=signal?code&127:(code&255)<<8;process.zombie=true;
  k.intervals?.set(process.timerSlot,0,0,k.clock.monotonicNs());k.intervalOwners[process.timerSlot]=null;k.coherence?.flush(process);
  for(const task of [...process.threads.values()])this.stop(task);process.fds.closeAll();k.coherence.unregister(process,0,4294967296);if(!process.borrowedImage)process.space.release(process.image,this.workers.image(process.space,process.image));k.releaseSpace(process.space);
  for(const child of k.processes.values())if(child.ppid===process.pid)child.ppid=1;
  if(process.vforkParent){const parent=k.tasks.get(process.vforkParent);if(parent){parent.nonInterruptible=false;k.loop.wake(parent.index,parent.serial,k.ledger.sequence(parent.index),process.pid);}process.vforkParent=0;}
  const parent=k.processes.get(process.ppid);if(parent&&!parent.zombie){parent.childSource.change(1);k.signals.send(parent,17,null,{sender:process.pid,code:1});}
  else k.processes.delete(process.pid);k.emit({type:'processExited',pid:process.pid,status:process.exitStatus});k.run.exited(process.pid,process.exitStatus);
 }
 matches(process,selector){return [...this.k.processes.values()].filter(p=>p.ppid===process.pid&&(selector===-1||selector>0?p.pid===selector||selector===-1:selector===0?p.group===process.group:p.group===-selector));}
 wait4(call){
  const task=call.task,k=this.k,children=this.matches(task.process,call.i32(0));if(!children.length)return -10;const child=children.find(p=>p.zombie);
  if(!child)return call.u32(2)&1?0:k.park(call,[[task.process.childSource,1,null]]);
  const status=k.uapi.pointer(call,1),usage=k.uapi.pointer(call,3);if(status&&!task.mem.range(status,4,'write')||usage&&!task.mem.range(usage,144,'write'))return -14;
  if(status)task.mem.putU32(status,child.exitStatus);if(usage&&rawWrite(task.mem,usage,144,()=>windowStore(task.mem,usage,144,b=>{b.fill(0);}))<0)return -14;k.processes.delete(child.pid);return child.pid;
 }
 waitid(call){
  const task=call.task,k=this.k,type=call.i32(0),id=call.i32(1),options=call.u32(3);
  let result=0,event=null,matched=false;
  if(type<0||type>3||type===1&&id<=0||type===2&&id<0||!(options&14)||(options&~0x0100000f))result=-22;
  else if(type===3)result=-9;
  else{
   for(const child of k.processes.values()){
    if(child.ppid!==task.process.pid||type===1&&child.pid!==id||type===2&&child.group!==(id||task.process.group))continue;
    matched=true;if(child.zombie&&(options&4)){event=child;break;}
   }
   if(!matched)result=-10;
   else if(!event&&!(options&1))return k.park(call,[[task.process.childSource,1,null]]);
   if(event&&!(options&0x01000000))k.processes.delete(event.pid);
  }
  const info=k.uapi.pointer(call,2);if(info===0)return result;if(info<0)return -14;
  const signal=event?event.exitStatus&127:0,mem=task.mem;
  let failed=mem.putU32(info,event?17:0);
  failed|=mem.putU32(info+4,0);failed|=mem.putU32(info+8,event?(signal?2:1):0);
  failed|=mem.putU32(info+16,event?event.pid:0);failed|=mem.putU32(info+20,event?k.uid:0);
  failed|=mem.putU32(info+24,event?(signal||((event.exitStatus>>>8)&255)):0);
  return failed<0?-14:result;
 }
 exec(call,path,argv,env){
  const k=this.k,old=call.task,process=old.process;
  {const m=typeof path==='string'?/^\/proc\/(self|thread-self|[1-9][0-9]*)\/exe$/.exec(path):null;   // exec of /proc/.../exe runs that process's executable
   if(m){let owner=m[1]==='self'||m[1]==='thread-self'?process:null;if(!owner)for(const t of k.tasks.values())if(!t.dead&&t.process?.pid===Number(m[1]))owner=t.process;if(!owner?.exePath)return -2;path=owner.exePath;}}
  const prepared = k.imageLoader.prepare({exec:path,argv,env,cwd:k.tree.path(old.fs.cwd)});
  if(typeof prepared==='number')return prepared;
  // Stage current-image scratch before any old task, descriptor or image is retired.
  const arena = k.createArena(prepared.space, prepared.image, true);
  if (arena < 0) {
   const discarded = k.releaseSpace(prepared.space, prepared.image);
   return discarded < 0 ? discarded : arena;
  }
  const temporary = {
   ...process, arena, image: prepared.image, blockOwner: undefined, borrowedImage: false,
   space: prepared.space, memory: prepared.space.memory, threads: new Map()
  };
  // Successful exec retains the calling task's filesystem association across image replacement.
  const next=k.createThread(temporary,old.tid,0,old.fs);
  if(typeof next==='number'){const discarded=k.releaseSpace(prepared.space,prepared.image);return discarded<0?discarded:next;}
  const mask=[old.mask[0],old.mask[1]],oldSpace=process.space,oldImage=process.image;
  for(const field of ['pending','codes','senders','addresses'])next[field].set(old[field]);
  k.coherence.unregister(process,0,4294967296);for(const task of [...process.threads.values()])this.stop(task);process.fds.closeExec();if(!process.borrowedImage)oldSpace.release(oldImage,this.workers.image(oldSpace,oldImage));
  process.image=prepared.image;process.space=prepared.space;process.memory=prepared.space.memory;process.threads=new Map([[next.tid,next]]);next.process=process;next.mask.set(mask);process.initial=next;
  process.arena = arena;
  process.borrowedImage=false;process.blockOwner=undefined;
  // Only a successful replacement makes parent-driven setpgid refuse with EACCES.
  process.execed = true;
  if(oldSpace!==prepared.space)k.releaseSpace(oldSpace);
  for(let at=0;at<128;at+=2)if(process.signals.handler[at]!==1||process.signals.handler[at+1]){process.signals.handler[at]=0;process.signals.handler[at+1]=0;}
  next.cpu.setRip(prepared.entry%4294967296,Math.floor(prepared.entry/4294967296));/* a high entry */next.cpu.setNumber(4,prepared.stack);process.brkStart=prepared.brk;process.brk=prepared.brk;process.execPath=path;process.exePath=canonicalPath(k.tree,path,next.fs?.cwd??k.tree.root);process.argv=prepared.argv;process.environ=prepared.env;process.auxv=prepared.auxv;   // /proc/PID/exe
  k.tasks.set(next.tid,next);k.bySlot[next.index]=next;if(process.vforkParent){const parent=k.tasks.get(process.vforkParent);if(parent){parent.nonInterruptible=false;k.loop.wake(parent.index,parent.serial,k.ledger.sequence(parent.index),process.pid);}process.vforkParent=0;}
  this.publishWorker(next);k.emit({type:'processExec',pid:process.pid,tid:next.tid});return -4294967298;
 }
 clone(call,flags,stack=0,parentTid=0,childTid=0,tls=0){
  const k=this.k,parent=call.task;
  if(flags&1048576&&parentTid<0||flags&(16777216|2097152)&&childTid<0)return -14;
  if(flags&65536){
   if((flags&(256|2048))!==(256|2048))return -22;
   const child=k.createThread(parent.process,undefined,0,this.fs.inherit(parent,flags));
   if(typeof child==='number')return child;
   this.copyCpu(parent,child,false);if(stack)child.cpu.setNumber(4,stack);
   this.cloneMetadata(parent,child,flags,parentTid,childTid,tls);this.publishWorker(child);return child.tid;}
  const pid=k.nextId++,image=k.nextImage++,shared=(flags&256)!==0,space=shared?parent.process.space:k.forkSpace(parent.process,image);
  if(typeof space==='number')return space;
  const timerSlot=k.intervalOwners.indexOf(null);if(timerSlot<0){this.rollbackCloneSpace(space,image,shared);return -11;}const process={...parent.process,pid,ppid:parent.process.pid,image:shared?parent.process.image:image,blockOwner:shared?image:undefined,borrowedImage:shared,space,memory:space.memory,limits:parent.process.limits?new Map(parent.process.limits):undefined,threads:new Map(),zombie:false,exitStatus:0,started:k.clock.monotonicNs(),childSource:k.newSource(),initial:null,timerSlot,timerOverruns:0,timerDeliveries:0};
  // Fork inherits group/session membership, but a parent's exec history is not the new child's history.
  process.execed = false;
  this.fs.bindProcess(process, this.fs.inherit(parent, flags));
  process.fds=parent.process.fds.copy(d=>{k.locks?.releaseProcess?.(pid,d.file.node);d.file.source?.change(1|4|8|16|32);});if(typeof process.fds==='number'){this.rollbackCloneSpace(space,image,shared);return process.fds;}
  k.signals.attachProcess(process);for(const field of ['handler','flags','restorer','mask'])process.signals[field].set(parent.process.signals[field]);
  const child=k.createThread(process,pid,shared?0:parent.tb);if(typeof child==='number'){process.fds.closeAll();this.rollbackCloneSpace(space,image,shared);return child;}
  this.copyCpu(parent,child,!shared);if(stack)child.cpu.setNumber(4,stack);process.initial=child;
  {const status=k.coherence.clone(parent.process,process);if(status<0){
   k.coherence.unregister(process,0,4294967296);process.fds.closeAll();k.loop.requestStop(child.index,child.serial);k.ledger.close(child.index,child.serial);k.loop.owners[child.index].acknowledge(child.serial);this.workers.abandon(child);
   k.tasks.delete(child.tid);k.bySlot[child.index]=null;process.threads.clear();if(shared)space.cut(image,child.tb,child.tb+k.descriptor.threadBlock.size);
   this.fs.release(child.fs); child.fs = null;
   this.rollbackCloneSpace(space,image,shared);return status;
  }}
  k.processes.set(pid,process);k.intervalOwners[timerSlot]=process;
  this.cloneMetadata(parent,child,flags,parentTid,childTid,tls);
  this.publishWorker(child);
  if(flags&16384){process.vforkParent=parent.tid;parent.nonInterruptible=true;return k.park(call,[[process.childSource,1,null]]);}return pid;
 }
 rollbackCloneSpace(space,image,shared){if(shared)return;space.registry?.dispose();space.release(image);this.k.pool.give(space.memory,space.zero,space.maxPages);}
 publishWorker(task){
  const k=this.k,p=task.process;if(typeof k.ports.workers?.spawn!=='function')return;
  const spec = {pid: p.pid, tid: task.tid, tb: task.tb, mem: p.memory, wx: p.space.wx.buffer,
   space: p.space.id, cell: task.index, generation: task.generation, serial: task.serial,
   bootEpoch: k.bootEpoch ?? 1, control: k.view.buffer, ledger: k.ledger.buffer,
   spaceBlock: task.spaceBlock, descriptor: k.descriptor, execMap: p.space.execMap.handle, translated: !!p.space.va};
  if(k.clockPage)spec.clockPage=k.clockPage.handle;
  // The control carrier is versioned and opt-in; it carries no source capability or resident closures.
  const channel = sourceChannelFor(k, task);
  if (channel) spec['sourceControlV'+sourceChannelRevision(k)] = channel;
  const effects = instructionEffectsFor(k, task);
  if (effects) spec.instructionEffectsV1 = effects;
  task.workerPublished = true; task.workerLease.published = true;
  k.ports.workers.spawn(spec);
 }
 cloneMetadata(parent,child,flags,parentTid,childTid,tls){
  if(!(flags&256)||(flags&16384))Object.assign(child.alternate,parent.alternate);
  if(child.cpu.mode32){inheritTls(parent.cpu,child.cpu,flags&524288?tls:null);}
  else if(flags&524288)child.kmem.putPair(child.cpu.base+child.cpu.cfg.fsBase,[tls>>>0,Math.floor(tls/4294967296)>>>0]);
  if(flags&1048576&&parentTid)parent.mem.putU32(parentTid,child.tid);
  if(flags&16777216&&childTid)child.mem.putU32(childTid,child.tid);
  if(flags&2097152)child.clearAddress=childTid;
 }
 copyCpu(parent,child,fork){
  const descriptor=this.k.descriptor;parent.mem.refresh();child.mem.refresh();
  if(!fork)for(const range of descriptor.threadBlock.copyOnClone)child.mem.bytes.set(parent.mem.bytes.subarray(parent.tb+range.offset,parent.tb+range.offset+range.length),child.tb+range.offset);
  if(fork)for(const range of descriptor.threadBlock.clearOnFork)child.mem.bytes.fill(0,child.tb+range.offset,child.tb+range.offset+range.length);
  child.mask.set(parent.mask);if(!child.cpu.mode32){child.cpu.reg(1);child.cpu.setRip(child.cpu.pair[0],child.cpu.pair[1]);}child.cpu.setNumber(0,0);
 }
}

// expose the cold lower-layer startup coordinator through the task service seam.
export {startKernelActor} from '../../core/kernel-actor-startup.mjs';
