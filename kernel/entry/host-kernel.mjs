import {MemoryGroup, GROUP_MAX, placeBlock, sharedLayout} from '../services/mm/memory-group.mjs';
// Host composition of production services. Ports supply memory, files, entropy and events.
import {windowStore, windowView} from '../core/raw-write.mjs';   // syscalls on VAs
import {KernelLoop,CONTROL} from '../core/loop.mjs';
import {UserMem} from '../core/user-mem.mjs';
import {VaUserMem} from '../services/mm/va-user-mem.mjs';
import {checkMemfdName} from '../core/memfd-name.mjs';
import {unsupportedSyscall} from '../core/syscall-modules.mjs';import {writeTimeoutBack} from '../abi/select-timeout.mjs';
import {installDefaultModules} from '../modules/default.mjs';
import {accessibleVectorBytes,copyVectorRange} from '../core/vector-copy.mjs';
import {VectorSnapshot} from '../core/vector-snapshot.mjs';
import {IoRequestRefs} from '../core/io-request-refs.mjs';
import {vectorStreamTransfer,vectorFileTransfer} from '../core/vector-transfer.mjs';
import {FdTable,Description} from '../core/fdtable.mjs';
import {WatchIndex,WatchSource} from '../core/watch-index.mjs';
import {TimerHeap} from '../timers.mjs';
import {KernelClock} from '../clock.mjs';
import {Pacer} from '../pacer.mjs';
import {Lifecycle} from '../core/lifecycle.mjs';
import {RunLifecycle} from '../core/run.mjs';
import {CpuState} from '../core/cpu-state.mjs';
import {snapshotBootState,validBootEpoch} from '../core/boot-input.mjs';
import {Signals} from '../services/signals/signals.mjs';
import {FaultRecordPort} from '../services/signals/fault-record.mjs';
import {Tasks,startKernelActor} from '../services/tasks/tasks.mjs';
import {registerSignals} from '../syscalls/signals.mjs';
import {registerProc} from '../syscalls/proc.mjs';
import {registerSync} from '../syscalls/sync.mjs';
import {registerWaits} from '../syscalls/waits.mjs';
import {registerNamespace} from '../syscalls/namespace.mjs';
import {registerMessages} from '../syscalls/messages.mjs';
import {registerSys} from '../syscalls/sys.mjs';
import {ImageLoader} from '../services/mm/image-loader.mjs';
import {SharedCoherence} from '../services/mm/coherence.mjs';
import {createImageSpace} from '../profile/memory-policy.mjs';
import {RecordLocks} from '../services/vfs/record-locks.mjs';
import {DescriptorViews} from '../services/vfs/descriptor-views.mjs';
import {descriptorProvider} from '../services/vfs/descriptor-provider.mjs';
import {IntervalTimers} from '../core/intervals.mjs';
import {registerIntervals} from '../syscalls/interval.mjs';
import {RequestLedger} from '../wire/ledger.mjs';
import {createControl,visibility} from '../wire/layout.mjs';
import {AddressSpace} from '../services/mm/address-space.mjs';
import {releaseSpace} from '../services/mm/space-retirement.mjs';
import {MemoryPool} from '../services/mm/pool.mjs';
import {CodeRegistry} from '../services/mm/code-registry.mjs';
import {CodeCoherence,endRunWithFailure} from '../services/mm/code-coherence.mjs';
import {attachExecutableMap} from '../services/mm/exec-publication.mjs';
import {BackingIdentifiers,ExecutableMapV2} from '../wire/executable-map.mjs';
import {validateDescriptor,consumeDescriptor} from '../abi/translator-descriptor.mjs';
import {PHASE} from '../wire/state.mjs';
import {FAULT_REQUEST,CLOCK_REQUEST,INTERRUPT_REQUEST,REALTIME_REQUEST} from '../wire/control.mjs';
import {publishDrop} from '../wire/drop.mjs';
import {Tree} from '../services/vfs/tree.mjs';
import {direntType} from '../services/vfs/dirent.mjs';
import {openNode} from '../services/vfs/open-file.mjs';
import {BasicDevices, BASIC_DEVICE_NODES} from '../services/vfs/basic-devices.mjs';
import {ProcFs} from '../services/vfs/proc-tree.mjs';   // /proc as synthetic nodes of the tree
import {MixerDevices} from '../services/dev/oss-mixer.mjs';
import {AudioProgressReader} from '../services/dev/audio-progress.mjs';
import {createKernelHandles} from '../wire/handles.mjs';
import {ClockPublisher,commonHostMs} from '../wire/clock-page.mjs';
import {ProcMemory} from '../services/vfs/proc-memory.mjs';
import {ByteRing} from '../services/ipc/pipe.mjs';
import {EventCounter} from '../services/ipc/eventfd.mjs';
import {NtsyncBinding} from '../services/ntsync-binding.mjs';
import {Utf8Encoder} from '../abi/utf8.mjs';
import {Uapi} from '../syscalls/common.mjs';
import {registerFs} from '../syscalls/fs.mjs';
import {registerTime} from '../syscalls/time.mjs';
import {registerMem} from '../syscalls/mem.mjs';
import {registerIpc,createPipe} from '../syscalls/ipc.mjs';
import {createProcess} from '../services/tasks/process-creation.mjs';
import {registerSharedMemory} from '../syscalls/shared-memory.mjs';
import {MAP,OPEN} from '../abi/consts.mjs';
import {guestVmaPolicy} from '../services/mm/guest-vmas.mjs';
// the absolute path `path` spells, without `.`, `..` or repeated slashes (symbolic links are not resolved: it is the name a file was opened by)
function normalPath(path){const parts=[];for(const part of path.split('/')){if(!part||part==='.')continue;if(part==='..')parts.pop();else parts.push(part);}return '/'+parts.join('/');}
export class HostKernel { #guestPolicy; #goneReceipt;
 static startupForActorV1(options, coordinator) {return startKernelActor(HostKernel, options, coordinator);}
 constructor({ports={},nowMs=()=>0,wallMs=()=>1700000000000,files=[],arenaBytes=1048576,cpus=4,strict=true,
  descriptor=null,flagPort=null,sharedSpace=true,win64=[],uid=1000,gid=1000,ramBytes=8589934592,ossCh=8,
  state=null,bootEpoch=null,clockPage=false,hostNowMs=commonHostMs,clockQuantumNs=0,clockKernelTime=false,
  syscallModules=undefined,syscallOwners=undefined,syscallProfile=null}={}){
  this.nextSpace=1;this.gid=gid;this.win64=win64;this.uid=uid;this.ossCh=ossCh;
  this.execIdentities = new BackingIdentifiers();
  this.descriptorError=validateDescriptor(descriptor);if(typeof flagPort?.rflagsOf!=='function'||typeof flagPort?.setRflags!=='function')this.descriptorError=-22;
  this.sharedSpace=sharedSpace;this.serviceSpace=null;this.imageLoader=new ImageLoader(this);this.descriptor=consumeDescriptor(descriptor);this.flagPort=flagPort;this.signals=new Signals(this);this.taskService=new Tasks(this);
  this.initialState=snapshotBootState(state,this.descriptor);this.bootEpoch=bootEpoch??1;
  this.#guestPolicy = this.descriptorError === 0 ? guestVmaPolicy(this.descriptor) : guestVmaPolicy(null);
  if(typeof this.initialState==='number'||!validBootEpoch(bootEpoch))this.descriptorError=-22;
  this.locks=new RecordLocks();this.locksCall=c=>this.locks.call(this,c);
  this.ports=ports;this.nowMs=nowMs;this.arenaBytes=arenaBytes;this.cpus=cpus;this.clock=new KernelClock({monotonicMs:nowMs,wallMs,bootEpoch:validBootEpoch(bootEpoch)?bootEpoch:null});this.coherence=new SharedCoherence({nowNs:()=>this.clock.monotonicNs()});
  this.codeCoherence=new CodeCoherence({real:()=>this.ports.translator,onFailure:error=>endRunWithFailure(this,error)});
  this.pool=new MemoryPool({nowNs:()=>this.clock.monotonicNs(),create:(initial,maximum)=>this.ports.memory?.create?.(initial,maximum)??new WebAssembly.Memory({initial,maximum,shared:true})});
  this.view=createControl();this.ledger=new RequestLedger();this.timers=new TimerHeap(8192);this.encoder=new Utf8Encoder();this.uapi=new Uapi();
  // page creation and the first coherent base precede every worker's publication.
  this.clockPage=clockPage===true?new ClockPublisher({clock:this.clock,now:hostNowMs,quantumNs:clockQuantumNs,kernelTime:clockKernelTime}):null;
  if(clockPage!==false&&clockPage!==true)this.descriptorError=-22;
  if(this.clockPage?.status<0)this.descriptorError=this.clockPage.status;
  this.clock.pagePublisher=this.clockPage;
  this.handles=createKernelHandles(this.view.buffer,this.ledger.buffer,this.clockPage?.handle);
  this.audioRecords=new AudioProgressReader(this.handles.audioSab);
  this.memoryFacts={total:ramBytes,free:Math.floor(ramBytes/2)};this.procMemory=new ProcMemory({facts:this.memoryFacts,encoder:this.encoder});
  this.processes=new Map();this.tasks=new Map();this.bySlot=new Array(1024).fill(null);this.nextId=100;this.serial=0;this.nextImage=1;this.syscalls=0;
  this.faultPort=new FaultRecordPort({descriptor:this.descriptor,owns:task=>this.bySlot[task.index]===task&&this.tasks.get(task.tid)===task});
  this.run=new RunLifecycle({processes:this.processes,heap:this.timers,nowNs:()=>this.clock.monotonicNs(),exit:result=>{this.emit({type:'run-exit-ready',...result});this.ports.lifecycle?.exit?.(result);},failure:error=>{this.emit({type:'failure',...error});this.ports.lifecycle?.failure?.(error);},event:event=>{this.emit(event);this.ports.events?.log?.('warning','surviving guest processes: '+event.pids.join(','));}});
  this.handlers=new Map();this.ready=new Uint8Array(1024);this.readyQueue=new Uint32Array(1024);this.readyHead=0;this.readyTail=0;this.readyCount=0;this.resuming=-1;this.progress=new Float64Array(1024);this.deadlines=new Float64Array(1024).fill(Infinity);
  this.watches=new WatchIndex({ready:index=>this.enqueue(index)});
  this.ioRequests = new IoRequestRefs();
  this.life=new Lifecycle({publish:(state,epoch)=>{
   // Publish the new clock generation before visibility admits post-resume execution.
   const status=this.clockPage?.publish(this.clock.monotonicNs(),epoch,true)??0;
   if(status<0){this.clockPage.stop();this.loop.stop();return;}
   visibility(this.view,state===0);
  }});
  this.tree=new Tree({uid,gid,port:ports.files,now:()=>{const pair=[0,0];this.clock.realtime(pair);return pair;}});this.tree.seed(files);
  this.loop=new KernelLoop({view:this.view,ledger:this.ledger,timers:this.timers,lifecycle:this.life,pacer:new Pacer({mode:this.view.words,modeIndex:63,now:nowMs}),nowNs:()=>this.clock.monotonicNs(),strict,
   clockPage:this.clockPage,
   dispatch: call => this.dispatch(call),
   hint: index => this.bySlot[index] ? this.signals.hint(this.bySlot[index]) : 0,
   prepareReply: (index, serial, sequence, result, flags) => this.beforeReply(index, serial, sequence, result, flags),
   released: (index, reason) => this.releaseBlocked(index, reason),
   acknowledged: (index, serial, generation) => {this.#goneReceipt = this.taskService.workers.gone(index, serial, generation);},
   event: event => this.emit(event)});
  this.loop.waitKinds[1]={cancel:index=>{this.watches.cancel(index);if(this.bySlot[index])this.bySlot[index].blocked=false;if(this.resuming!==index){this.deadlines[index]=Infinity;if(this.bySlot[index]?.signalWait)this.bySlot[index].signalWait=null;}}};
  this.intervalOwners=new Array(1024).fill(null);this.intervals=new IntervalTimers({heap:this.timers,kind:2,deliver:(slot,overrun)=>{const process=this.intervalOwners[slot];if(process&&!process.zombie){process.timerOverruns+=overrun;process.timerDeliveries++;this.signals.send(process,14,null,{code:128});}}});this.loop.timerKinds[2]=(slot,gen,deadline)=>this.intervals.expired(slot,gen,deadline,this.loop.nowNs);
  this.loop.timerKinds[3]=(pid,epoch)=>this.run.expired(pid,epoch);
  registerIntervals(this,(number,handler)=>this.handlers.set(number,handler));
  this.handlers.set(FAULT_REQUEST,c=>this.signals.fault(c.task,c.u32(0),c.u32(1),c.u32(2),c.i32(3)));
  this.handlers.set(INTERRUPT_REQUEST,c=>c.i32(1));this.handlers.set(REALTIME_REQUEST,c=>{const status=this.clock.realtime(this.uapi.pair);if(status<0)return status;this.view.words[c.base+4]=this.uapi.pair[1];return this.uapi.pair[0];});
  this.loop.addSource({pump:()=>{const count=this.readyCount;for(let n=0;n<count;n++){const index=this.readyQueue[this.readyHead];this.readyHead=(this.readyHead+1)%1024;this.readyCount--;this.ready[index]=0;this.resume(index);this.signals.redriven(index);}}});
  this.basicDevices=new BasicDevices(this);this.procFs=new ProcFs(this);this.procFs.install(this.tree);this.ntsync=new NtsyncBinding(this);this.tree.mkdirp('/dev',true);this.charServers=new Map();const ntsyncNode=this.tree.create('/dev/ntsync','char',384,this.tree.root,null,true);if(typeof ntsyncNode!=='number')this.charServers.set(ntsyncNode,()=>this.ntsync.device());
  for(const [path,rdev] of BASIC_DEVICE_NODES){const node=this.tree.create(path,'char',438,this.tree.root,null,true);if(typeof node!=='number')node.rdev=rdev;}   // the memory devices' stat; opened by name or by rdev (openFile)
  {const node=this.tree.create('/dev/tty','char',438,this.tree.root,null,true);if(typeof node!=='number')node.rdev=1280;}   // stat only: no controlling terminal, so an open is ENXIO
  this.mixerDevices=new MixerDevices(this);const mixerNode=this.tree.create('/dev/mixer','char',438,this.tree.root,null,true);if(typeof mixerNode!=='number'){mixerNode.rdev=3584;this.charServers.set(mixerNode,()=>this.mixerDevices.open('/dev/mixer'));}
  const put=(number,handler)=>this.handlers.set(number,handler);registerFs(this,put);registerTime(this,put);registerMem(this,put);registerIpc(this,put);registerSignals(this,put);registerProc(this,put);registerSync(this,put);registerWaits(this,put);registerNamespace(this,put);registerMessages(this,put);registerSys(this,put);
  registerSharedMemory(this, put);
  // EPIPE from a write or a send without MSG_NOSIGNAL also raises SIGPIPE on the calling thread
  for (const [number, flagsArg] of [[1, -1], [20, -1], [44, 3], [46, 2]]) {
   const handler = this.handlers.get(number); if (!handler) continue;
   this.handlers.set(number, call => { const result = handler(call);
    if (result === -32 && !(flagsArg >= 0 && call.u32(flagsArg) & 0x4000)) this.signals.send(call.task.process, 13, call.task, {sender: call.task.process.pid, code: 0});
    return result; });
  }
  put(39,c=>c.task.process.pid);put(186,c=>c.task.tid);put(110,c=>c.task.process.ppid);put(102,()=>this.uid);put(104,()=>this.gid);put(107,()=>this.uid);put(108,()=>this.gid);
  put(293,c=>this.pipe(c,c.u32(1)));put(22,c=>this.pipe(c,0));put(290,c=>this.eventfd(c,c.u32(1)));put(284,c=>this.eventfd(c,0));put(7,c=>this.poll(c));put(0x46574401,c=>this.coherence.log(c.task.process,this.uapi.pointer(c,0),c.u32(1)));
  Object.defineProperty(this,'syscallModuleInfo',{
   value:installDefaultModules(this,syscallModules,syscallOwners,syscallProfile)});
 }
 createDescriptorViews(table, guard) {return new DescriptorViews(table, guard);}
 createDescriptorProvider(views) {return descriptorProvider(views);}
 emit(event){this.ports.events?.emit(event);}
 createArena(space, image, prepared = false) {
  // Scratch backing belongs to this image, independently of retained process identity.
  if (!this.arenaBytes) return 0; const base = prepared ? space.findFree(65536, space.limit, 65536, this.arenaBytes, 4096) : 65536;   // no arena when none is configured
  if (base < 0) return base;
  return space.markScratch(space.mapInternal(image, base, this.arenaBytes, 3, MAP.FIXED | MAP.ANONYMOUS,
   '[host arena]', null, 0, true));
 }
 createProcess(spec = {}, prepared = null, initial = null) {
  return createProcess(this, spec, prepared, initial);
 }
 sharedHandles(){return this.handles;}
 createThread(process,tid=this.nextId++,existingBlock=0,association=null){
  if(this.descriptorError)return this.descriptorError;
  if(!Number.isInteger(this.serial)||this.serial<0||this.serial>=65535)return -75;
  if(process.zombie)return -3;
  let fs = association ?? this.taskService.fs.forProcess(process);
  // A live logical process may replace its final stopped worker; create a fresh association from its retained state.
  if (!association && fs.retired) fs = this.taskService.fs.create(fs.root, fs.cwd, fs.umask);
  if (!this.taskService.fs.owns(fs)) throw new TypeError('thread filesystem association');
  if(!this.descriptor)return -22;const slot=this.bySlot.findIndex((task,index)=>task===null&&(Atomics.load(this.view.words,this.loop.owners[index].base)&15)===PHASE.FREE);if(slot<0)return -11;process.space.reclaim();
  const tb=existingBlock||(sharedLayout(process.space)?process.space.findFree(268435456,process.space.limit,process.space.limit,this.descriptor.threadBlock.size,-65536):process.space.findFree(268435456,process.space.limit,268435456,this.descriptor.threadBlock.size,65536));/* in a shared layout a thread block (box only) goes top-down, away from the low VA-identity area */if(tb<0)return tb;
  if(!existingBlock){const mapped=process.space.mapInternal(process.blockOwner??process.image,tb,this.descriptor.threadBlock.size,3,MAP.FIXED|MAP.ANONYMOUS,'[thread block]',null,0,true);if(mapped<0)return mapped;}
  process.space.splitGuestThread(this.#guestPolicy, process.blockOwner ?? process.image, tb);
  const serial=++this.serial,generation=this.loop.assign(slot,tid,serial);if(generation<0)return generation;
  // Core copy admission follows current kernel mappings, independently of the still-unjoined lease issuer.
  const notify=(lo,hi,bytes)=>{process.space.registry.notifyWrite(lo,hi,bytes);process.space.storeThrough?.(lo,hi-lo);},mark=(lo,hi)=>process.space.zero.mark(lo,hi);
  // a translated space's guest handle admits through its VA layer and copies through a box handle (kernel admission: its box
  // records include the kernel-only pieces of non-identity chunks)
  const mem=process.space.va?new VaUserMem(new UserMem(process.memory,notify,mark,(address,length,direction)=>process.space.kernelRange(address,length,direction)),process.space.va):
   new UserMem(process.memory,notify,mark,(address,length,direction)=>process.space.guestRange(address,length,direction));
  // `mem` admits guest memory only (every syscall pointer); the kernel's own work on its records (CPU state, flag cells) uses `kmem`: same memory, `kernelRange`, shared staging.
  const kmem=new UserMem(process.memory,notify,mark,(address,length,direction)=>process.space.kernelRange(address,length,direction));kmem.staging=mem.staging;
  const task={tid,index:slot,serial,generation,process,mem,kmem,
   dead:false,blocked:false,started:this.clock.monotonicNs()};
  // Registration is kernel-owned thread state; fresh clone/exec threads start with no head.
  task.robustHeadLo=0;task.robustHeadHi=0;
  task.tb=tb;task.spaceBlock=process.space.spaceBlock;
  task.cpu=new CpuState({memory:kmem,guestMemory:mem,threadBlock:tb,descriptor:this.descriptor,flags:this.flagPort});
  this.signals.attachTask(task);
  if(!existingBlock){task.cpu.setRflags(514);kmem.putU32(task.cpu.base+task.cpu.cfg.mxcsr,8064);task.cpu.setNumber(4,tb+4096);}
  this.taskService.workers.assign(task);
  task.fs = this.taskService.fs.retain(fs);
  if (!process.threads.size) process.fsSeed = fs;
  process.threads.set(tid,task);this.tasks.set(tid,task);this.bySlot[slot]=task;return task;
 }
 directory(task,fd){const d=task.process.fds.get(fd);return !d?-9:d.file.node?.children?d.file.node:-20;}
 dispatch(call){call.task=this.bySlot[call.index];if(!call.task||call.task.dead)return CONTROL.STOP;
  this.progress[call.index]=0;this.deadlines[call.index]=Infinity;
  const synced=this.coherence.flush(call.task.process);
  if(synced<0)return synced;
  this.syscalls++;
  const handler=this.handlers.get(call.number);let result;
  this.tree.caller=call.task;   // the task /proc/self means while this handler runs, and only then
  try{result=handler?handler(call):unsupportedSyscall(this,call.number);}finally{this.tree.caller=null;}
  return result===CONTROL.PARKED&&call.task.blocked&&!call.task.nonInterruptible&&!this.loop.queued[call.index]&&this.signals.hint(call.task)?-4:result;}
 resume(index){
  const task=this.bySlot[index];if(!task||task.dead||!task.blocked)return;const sequence=this.ledger.sequence(index);if(!this.ledger.pending(index,task.serial,sequence))return;
  this.resuming = index;
  try {
   this.loop.release(index, 0); task.blocked = false;
   const call = this.loop.call;
   call.index = index; call.base = this.loop.owners[index].base;
   call.number = this.view.words[call.base + 2] >>> 0;
   call.serial = task.serial; call.sequence = sequence; call.task = task; this.tree.caller = task;
   if (task.selectSets) {
    const {pointers, sets} = task.selectSets;
    for (let n = 0; n < 3; n++) if (pointers[n]) task.mem.copyFrom(pointers[n], sets[n]);
    task.selectSets = null;
   }
   const handler = this.handlers.get(call.number);
   const result = handler ? handler(call) : unsupportedSyscall(this, call.number);
   if (result !== CONTROL.PARKED) {
    this.ioRequests.release(index, task);
    this.loop.finish(index, task.serial, sequence, result);
   }
  } catch (error) {
   this.ioRequests.release(index, task);
   throw error;
  } finally { this.resuming = -1; this.tree.caller = null; }
 }
 park(call,sources,deadline=Infinity,timeout=-110){
  const task=call.task;for(const [source,mask,held] of sources){const status=this.watches.add(task.index,source,mask,held);if(status<0){this.watches.cancel(task.index);return status;}}
  // The I/O pin outlives watches; it grants no guest-memory or native requester authority.
  const description = sources.length === 1 ? sources[0][2] : null;
  let held;
  try {held = description ? this.ioRequests.capture(call, description) : 0;}
  catch (error) {
   this.watches.cancel(task.index); this.ioRequests.release(task.index, task);
   throw error;
  }
  if (held < 0) {this.watches.cancel(task.index); return held;}
  task.blocked = true;
  const status = call.block(1, task.index, deadline, timeout);
  if (status < 0) {
   task.blocked = false; this.watches.cancel(task.index); this.ioRequests.release(task.index, task);
   return status;
  }
  return CONTROL.PARKED;
 }
 consoleFile(fd){const source=new WatchSource();return {kind:'terminal',source,seekable:false,statusFlags:0,reopen:()=>this.consoleFile(fd),read:()=>-11,write:bytes=>{this.ports.console?.write(fd,bytes);return bytes.length;},pollMask:()=>fd===0?0:4,
  stat:()=>({mode:8630,size:0,nlink:1,ino:fd+1,dev:2049,rdev:1280,mtime:[0,0]}),release:()=>{}};}
 openFile(path,flags,mode,cwd,task=null){
  const absolute=path.startsWith('/')?path:(this.tree.path(cwd)==='/'?'':this.tree.path(cwd))+'/'+path;
  if(absolute==='/dev/ntsync')return this.ntsync.device();const basic=this.basicDevices.open(absolute);if(basic)return basic;
  if(absolute==='/dev/mixer')return this.mixerDevices.open(absolute);
  const device=this.ports.devices?.open?.(absolute,flags);if(device!==undefined)return device;
  const resolveFlags=flags&OPEN.PATH?flags&(OPEN.PATH|OPEN.DIRECTORY|OPEN.NOFOLLOW|OPEN.CLOEXEC):flags;   // as openNode reads them
  const named=this.tree.resolve(path,cwd,(resolveFlags&OPEN.NOFOLLOW)===0,(resolveFlags&OPEN.CREAT)!==0),found=typeof named==='object'&&!Object.hasOwn(named,'abs');
  if(found&&named.reopen&&!(flags&OPEN.PATH))return flags&OPEN.DIRECTORY?-20:named.reopen(flags);   // a /proc/PID/fd/N link to an object with no path (a pipe end, the terminal): open it again
  if(found&&named.kind==='char'&&!(flags&OPEN.PATH)){   // a device reached by another name (a link, /dev//null, a relative path)
   const served=this.charServers.get(named);if(served)return served();   // /dev/ntsync and /dev/mixer by another name
   const basicNode=this.basicDevices.openNode(named);if(basicNode)return basicNode;
   return -6;   // a character node no device serves (/dev/tty without a controlling terminal): ENXIO
  }
  const file=openNode(this.tree,path,flags,mode,cwd,named);
  if(typeof file!=='number')file.openedAs=normalPath(absolute);   // /proc/PID/fd/N names the file by the path it was opened by
  return file;
 }
 admitSpecialIo(call, description, write, positional, count) {
  if (typeof description.file.ioAdmission !== 'function') return null;
  // A disarmed timer's fd/count/state admission precedes any buffer access.
  const status = description.file.ioAdmission(write, count, positional);
  if (status === -11 && !(description.flags & OPEN.NONBLOCK)) {
   return this.park(call, [[description.file.source, 1 | 16, description]]);
  }
  return status < 0 ? status : null;
 }
 // A path descriptor never admits scalar data, including an empty transfer.
 ioDescription(call) {
  return this.resuming === call.index ? this.ioRequests.lookup(call) : call.task.process.fds.get(call.i32(0));
 }
 io(call, write, positional) {
  const task = call.task, d = this.ioDescription(call);
  if (!d || (d.flags & OPEN.PATH)) return -9;
  const count = this.uapi.number(call, 2), admission = this.admitSpecialIo(call, d, write, positional, count);
  if (admission !== null) return admission;
  const address = this.uapi.pointer(call, 1);
  const access = d.flags & 3;
  // ordinary descriptor validation precedes zero-count success.
  if ((!positional || count) && (access === (write ? 0 : 1) || access === 3)) return -9;
  if (!positional && !write && d.file.kind === 'dir') return -21;
  if (!count) {
   if (write && d.file.kind === 'socket' && d.file.type !== 1) {
    return d.file.write(task.mem.staging.subarray(0, 0));
   }
   return 0;
  }
  if (positional && !d.file.seekable && !d.file.positional) return -29;   // a pipe, socket or terminal; the memory devices take the call and ignore the offset
  const offset = positional ? this.uapi.number(call, 3, true) : d.offset;
  if (offset < 0 || !Number.isSafeInteger(offset)) return -22;
  const actual = this.transferCount(d.file, write, count, offset);
  // a null data pointer cannot copy bytes; pipe availability still governs waiting.
  if (!positional && address === 0 && actual > 0) {
   if (d.file.kind === 'pipe') {
    const readiness = d.file.pollMask();
    if (write && (readiness & 8)) return -32;
    const unavailable = write ? !(readiness & 4) : d.file.available() === 0;
    if (!write && unavailable && (readiness & 16)) return 0;
    if (unavailable) {
     if (d.flags & OPEN.NONBLOCK) return -11;
     return this.park(call, [[d.file.source, write ? 4 | 8 : 1 | 16, d]]);
    }
   }
   return -14;
  }
  const fault = !task.mem.range(address, actual);
  const faultWrite = write && fault && !positional && typeof d.file.writeFault === 'function';
  if (address < 0 || (fault && write && !faultWrite)) return -14;
  const accessible = fault ? task.mem.admitted(address, actual) : actual;   // the admitted prefix, not the memory end
  if (fault && !write && d.file.seekable && !accessible) return actual ? -14 : 0;
  const progress = write && !positional ? this.progress[task.index] : 0;
  const window = task.mem.window(address + progress, accessible - progress, write ? 'read' : 'write'), bytes = window.bytes;
  if (!write) {
   const status = task.mem.prepareWrite(address, accessible);
   if (status < 0) return status;
  }
  let result;
  if (write) {
   // Ordinary pipe fault capability owns native commit units; other capabilities retain their path.
   result = faultWrite ? d.file.writeFault(bytes, count - progress) :
    d.file.writeAt ? d.file.writeAt(d.flags & OPEN.APPEND ? d.file.size : offset, bytes) : d.file.write(bytes);
  } else {
   result = d.file.readAt ? d.file.readAt(offset, bytes) :
    fault ? d.file.readFault?.(bytes, actual) ?? -14 : d.file.read(bytes);
  }
  if (result === -11) {
   if (d.flags & OPEN.NONBLOCK) return progress || -11;
   return this.park(call, [[d.file.source, write ? 4 | 8 : 1 | 16, d]]);
  }
  if (fault && !write && !d.file.seekable && d.file.faultCopied) {
   window.commit(d.file.faultCopied);
   task.mem.written(address, d.file.faultCopied);
  }
  if (result < 0) { this.progress[task.index] = 0; return progress || result; }
  if (!write && result) {
   window.commit(result);
   task.mem.written(address, result);
   if (d.file.kind === 'file' && offset === 0) {
    task.process.space.registry.identifyPe(task.process.image, address, bytes.subarray(0, result),
     d.file.node?.aliases.values().next().value ?? '');
   }
  }
  if (d.file.seekable && !positional) {
   d.offset = (write && d.flags & OPEN.APPEND ? d.file.size - result : d.offset) + result;
  }
  // A completed fault prefix is a short reply, including for a blocking writer.
  if (write && !faultWrite && !d.file.seekable && !(d.flags & OPEN.NONBLOCK) && progress + result < count) {
   this.progress[task.index] = progress + result;
   return this.park(call, [[d.file.source, 4 | 8, d]]);
  }
  this.progress[task.index] = 0;
  return progress + result;
 }
 vectorIo(call, write, positional) {
  const task = call.task;
  const position = positional ? this.uapi.number(call, 3, true) : 0;
  if (positional && position < 0) return -22;
  const d = this.ioDescription(call);
  if (!d) return -9;
  if (positional && !d.file.seekable && !d.file.positional) return -29;
  const access = d.flags & 3;
  // vector admission validates the descriptor before the vector array.
  if ((d.flags & OPEN.PATH) || access === (write ? 0 : 1) || access === 3) return -9;
  // A newly admitted scalar-only capability must not inherit unqualified vector effects.
  if (typeof d.file.vectorAdmission === 'function') return d.file.vectorAdmission();
  const count = call.u32(2);
  if (count > 1024) return -22;
  if (!count) return 0;
  const resuming = this.resuming === call.index;
  const address = resuming ? task.vectors.table : this.uapi.pointer(call, 1);
  if (!resuming && (address <= 0 || !task.mem.range(address, count * 16))) return -14;
  let total = 0, requested = 0;
  let offset = positional ? position : d.offset;
  if (offset < 0) return -22;
  if (!resuming) {
   task.vectors ??= new VectorSnapshot();
   const status = task.vectors.import(task.mem, address, count);
   if (status < 0) return status;
  }
  requested = task.vectors.total;
  if (!requested) return 0;
  const actual = this.transferCount(d.file, write, requested, offset);
  const accessible = accessibleVectorBytes(task.mem, address, count, actual, task.vectors);
  if (accessible < 0) return accessible;
  if (write && accessible < actual) {
   // Only the pipe capability admits a partially faulting write vector.
   if (!positional && typeof d.file.writeFaultCopy === 'function') {
    return this.vectorWriteFault(call, d, address, count, requested);
   }
   return -14;
  }
  if(accessible<actual)return this.vectorFault(call,d,address,count,offset,actual,accessible,positional);
  if (!write) {
   let left = actual;
   for (let n = 0; n < count && left; n++) {
    task.vectors.vectorShape(address, n, count, task.mem.scratch);
    const used = Math.min(left, task.mem.scratch[1]);
    // An empty element owns no output preparation or permission check.
    if (!used) continue;
    const status = task.mem.prepareWrite(task.mem.scratch[0], used);
    if (status < 0) return status;
    left -= used;
   }
  }
  if (!d.file.seekable) {
   return vectorStreamTransfer(this, call, d, address, count, actual, requested, write);
  }
  return vectorFileTransfer(task, d, address, count, actual, offset, positional, write);
 }
 vectorWriteFault(call, description, address, count, requested) {
  const task = call.task, progress = this.progress[task.index];
  const result = description.file.writeFaultCopy((offset, length, into) =>
   copyVectorRange(task.mem, address, count, progress + offset, length, into, task.vectors), requested - progress);
  if (description.file.faultWriteBlocked && !(description.flags & OPEN.NONBLOCK)) {
   if (result > 0) this.progress[task.index] = progress + result;
   return this.park(call, [[description.file.source, 4 | 8, description]]);
  }
  // A fault prefix is final even for a blocking writer; it must not be copied twice.
  this.progress[task.index] = 0;
  return result < 0 ? progress || result : progress + result;
 }
 vectorFault(call, d, address, count, offset, actual, accessible, positional) {
  const mem = call.task.mem, vectors = call.task.vectors;
  let copied = 0;
  if (d.file.seekable) {
   for (let index = 0; index < count && copied < accessible; index++) {
    vectors.vectorShape(address, index, count, mem.scratch);
    const base = mem.scratch[0], length = Math.min(mem.scratch[1], accessible - copied);
    if (!length) continue;
    const status = mem.prepareWrite(base, length);
    if (status < 0) return copied || status;
    const window = mem.window(base, length, 'write'), got = d.file.readAt(offset + copied, window.bytes);
    if (got < 0) return copied || got;
    if (got > 0) window.commit(got);
    mem.written(base, got); copied += got;
    if (got < length) break;
   }
   if (!positional) d.offset = offset + copied;
   return copied || -14;
  }
  const bytes = mem.staging.subarray(0, accessible);
  const result = d.file.readFault?.(bytes, actual) ?? -14, touched = d.file.faultCopied ?? 0;
  // A failed copy unit may alter output without consuming it; preserve both native observations.
  for (let index = 0; index < count && copied < touched; index++) {
   vectors.vectorShape(address, index, count, mem.scratch);
   const used = Math.min(mem.scratch[1], touched - copied);
   if (used) mem.copyFrom(mem.scratch[0], bytes, copied, used);
   copied += used;
  }
  return result;
 }
 transferCount(file,write,count,offset=0){return write?count:file.kind==='file'?Math.min(count,Math.max(0,file.size-offset)):file.readableBytes?file.readableBytes(count):count;}
 sendfile(call){
  const task=call.task,out=task.process.fds.get(call.i32(0)),input=task.process.fds.get(call.i32(1));if(!out||!input||(out.flags&3)===0||(input.flags&3)===1)return -9;
  if(!input.file.readAt)return -22;if(out.flags&OPEN.APPEND)return -22;const ptr=this.uapi.pointer(call,2);if(ptr<0||ptr&&!task.mem.range(ptr,8))return -14;
  let offset=input.offset;if(ptr){task.mem.pair(ptr,this.uapi.pair);offset=this.uapi.pair[1]*4294967296+this.uapi.pair[0];}if(!Number.isSafeInteger(offset)||offset<0)return -22;
  const size=Math.min(this.uapi.number(call,3),1048576),bytes=task.mem.staging.subarray(0,size),read=input.file.readAt(offset,bytes);if(read<=0)return read;
  const part=bytes.subarray(0,read),written=out.file.writeAt?out.file.writeAt(out.offset,part):out.file.write(part);
  if(written===-11&&!(out.flags&OPEN.NONBLOCK))return this.park(call,[[out.file.source,4|8,out]]);if(written<0)return written;
  if(out.file.seekable)out.offset+=written;if(ptr)this.uapi.writeScalar(task.mem,ptr,offset+written);else input.offset+=written;return written;
 }
 pipe(call,flags){return createPipe(this,call,flags);}
 eventfd(call,flags){if(flags&~(1|OPEN.CLOEXEC|OPEN.NONBLOCK))return -22;const desc=new Description(new EventCounter(call.u32(0),(flags&1)!==0),2|(flags&OPEN.NONBLOCK));
  const fd=call.task.process.fds.install(desc,0,(flags&OPEN.CLOEXEC)!==0);if(fd<0)desc.discard();return fd;}
 poll(call){
  const task=call.task,ptr=this.uapi.pointer(call,0),count=call.u32(1);if(count>65536)return -22;{const prepared=task.mem.prepareWrite(ptr,count*8);if(prepared<0)return prepared;}
  let found=0;const sources=[];for(let n=0;n<count;n++){const at=ptr+n*8,fd=task.mem.i32(at),wanted=windowView(task.mem,at+4,2).getUint16(0,true);let mask=0;
   if(fd>=0){
    const d=task.process.fds.get(fd);
    // Poll reports path handles as POLLNVAL; select retains its separate native behavior.
    mask=d&&!(d.flags&OPEN.PATH)?d.file.pollMask()&(wanted|8|16|32):32;
    if(d&&!mask&&d.file.source)sources.push([d.file.source,wanted|8|16,d]);
   }
   windowStore(task.mem,at+6,2,(b,v)=>v.setUint16(0,mask,true));if(mask)found++;}task.mem.written(ptr,count*8);   // syscalls on VAs
  if(found||call.i32(2)===0){this.deadlines[task.index]=Infinity;return found;}
  if(this.deadlines[task.index]===Infinity&&call.i32(2)>0)this.deadlines[task.index]=this.clock.monotonicNs()+call.i32(2)*1000000;
  return this.park(call,sources,this.deadlines[task.index],0);
 }
 ioctl(call){
  // Path handles are refused before ioctl input/output or status mutation.
  const d=call.task.process.fds.get(call.i32(0));
  if(!d||(d.flags&OPEN.PATH))return -9;
  const op=call.u32(1),ptr=this.uapi.pointer(call,2),mem=call.task.mem;
  if(op===0x5421){const value=mem.u32(ptr);if(value<0)return value;d.flags=value?d.flags|OPEN.NONBLOCK:d.flags&~OPEN.NONBLOCK;return 0;}
  if(op===0x5451)return call.task.process.fds.flags(call.i32(0),2,1);if(op===0x5450)return call.task.process.fds.flags(call.i32(0),2,0);
  if(op===0x541b&&d.file.available)return mem.putU32(ptr,d.file.available());return d.file.ioctl?.(op,ptr,mem,call)??-25;
 }
 dirents(call){
  const d=call.task.process.fds.get(call.i32(0));
  // getdents is data-domain access, even for a path directory.
  if(!d||(d.flags&OPEN.PATH))return -9;
  if(!d.file.directoryEntries)return -20;
  const mem=call.task.mem,ptr=this.uapi.pointer(call,1),count=this.uapi.number(call,2);{const prepared=mem.prepareWrite(ptr,count);if(prepared<0)return prepared;}
  if(!d.directorySnapshot){const listing=d.file.directoryEntries();if(typeof listing==='number')return listing;d.directorySnapshot=listing;}let used=0;
  while(d.offset<d.directorySnapshot.length){const entry=d.directorySnapshot[d.offset],name=this.encoder.encode(entry.name),size=Math.ceil((20+name.length)/8)*8;
   if(size>count-used){mem.written(ptr,used);return used||-22;}windowStore(mem,ptr+used,size,(b,v)=>{b.fill(0);v.setUint16(16,size,true);b[18]=direntType(entry.node.kind);b.set(name,19);});   // syscalls on VAs
   this.uapi.writeScalar(mem,ptr+used,entry.node.ino);this.uapi.writeScalar(mem,ptr+used+8,d.offset+1);used+=size;d.offset++;}
  mem.written(ptr,used);return used;
 }
 installFile(task,file,flags=2,cloexec=false){const d=new Description(file,flags),fd=task.process.fds.install(d,0,cloexec);if(fd<0)d.discard();return fd;}
 memfd(call){const status=checkMemfdName(call.task.mem,this.uapi.pointer(call,0));if(status<0)return status;
  const node=this.tree.node('file',511);node.nlink=0;
  const file=openNode({resolve:()=>node,stat:n=>this.tree.stat(n),changedNode:n=>this.tree.changedNode(n)},'',2,0,this.tree.root);
  const d=new Description(file,2|32768),fd=call.task.process.fds.install(d,0,(call.u32(1)&1)!==0);if(fd<0)d.discard();return fd;}
 enqueue(index){if(this.ready[index])return;this.ready[index]=1;this.readyQueue[this.readyTail]=index;this.readyTail=(this.readyTail+1)%1024;this.readyCount++;}
 pump(){for(let n=0;n<1024;n++){const before=this.loop.passes,result=this.loop.pass();if(!result&&!this.readyCount)break;if(before===this.loop.passes)break;}}
 imageSpace(spec, elf) {return createImageSpace(this, spec, elf);}
 newSpace(maxPages,minPages,join=false,blockAt=-1){   // `join`: a translated 4 GiB image may join an open memory group; `blockAt` (r6): a fork child's block at its parent's address
  // Space identities do not wrap when a pooled physical memory is reused.
  if (this.nextSpace > 4294967295) return -75;
  this.memoryGroups ??= new Set();
  let group = join && maxPages === 65536 ? [...this.memoryGroups].find(g => g.join && g.spaces.size < GROUP_MAX && g.spaces.size > 0) ?? null : null;
  const entry = group ? {memory: group.memory, zero: group.zero} : this.pool.take(maxPages, minPages);
  if (typeof entry === 'number') return entry;
  if (group && minPages * 65536 > entry.memory.buffer.byteLength) { try { entry.memory.grow(minPages - entry.memory.buffer.byteLength / 65536); } catch { return -12; } }
  const space = new AddressSpace({memory: entry.memory, zero: entry.zero ?? undefined, maxPages,
   nowNs: () => this.clock.monotonicNs(), guestPolicy: this.#guestPolicy,
   grow: (memory, pages) => this.ports.memory?.grow ? this.ports.memory.grow(memory, pages) : memory.grow(pages)});
  const block = this.descriptor?.process?.spaceBlock;
  if (!block) return -22;
  const joined = group !== null;   // the space joins its group BEFORE its block is placed, so the placement sees the group's other spaces
  if (!group) { group = new MemoryGroup(entry.memory, space.zero); group.join = join && maxPages === 65536; this.memoryGroups.add(group); }
  space.group = group; group.spaces.add(space); space.layoutShared = group.join === true;   // a joinable group's spaces share one layout rule
  const at = placeBlock(space, blockAt, block.align);   // (memory-group.mjs)   // the block and a translated space's tables after it (sb + 0xE00000, 2 MiB)
  if (block.size > 0xE00000) return -22;   // the tables must not overlap the block
  space.id = this.nextSpace++;
  space.registry = new CodeRegistry({space: space.id, port: this.codeCoherence.portFor(space.id), win64: this.win64});this.codeCoherence.attach(space);
  space.code = (owner, start, bytes, record) => space.registry.map(owner, start, bytes, record);
  space.uncode = (owner, start, length) => space.registry.unmap(owner, start, length);
  space.drop = (owner, start, end) => this.dropCode(space, owner, start, end);
  space.firstWx = (owner, start, end) => this.emit({type: 'first-wx', space: space.id, image: owner, start, end});
  attachExecutableMap(space, new ExecutableMapV2({spaceId: space.id, identities: this.execIdentities,
   replace: (previous, execMap) => this.updateExecMap(space, previous, execMap)}));
  if (at < 0) { this.releaseSpace(space); return at; }
  const mapped = space.mapInternal(0, at, block.size, 3, MAP.FIXED | MAP.ANONYMOUS, '[translator space]', null, 0, true);
  if (mapped < 0) { this.releaseSpace(space); return mapped; }
  space.spaceBlock = at;
  const bytes = new Uint8Array(space.memory.buffer), lock = this.descriptor.process.casLock;
  if (!joined) { bytes.fill(0, lock, lock + 16); space.zero.mark(lock, lock + 16); }   // the group's other spaces may hold the CAS lock
  return space;
 }
 updateExecMap(space, previous, execMap) {
  // New versioned port: 0 means all listed incarnations installed this descriptor at a safe point.
  const workers = this.taskService.workers.leases.filter(lease =>
   lease && lease.space === space && lease.pending && lease.published).map(lease =>
   ({pid: lease.pid, tid: lease.tid, cell: lease.index, generation: lease.generation, serial: lease.serial}));
  if (!workers.length) return 0;
  const update = this.ports.workers?.updateExecMap;
  if (typeof update !== 'function') {
   this.emit({type: 'unsupported', feature: 'exec-map-update', space: space.id});
   return -95;
  }
  return update.call(this.ports.workers,
   {type: 'execmap-update', version: 2, space: space.id, previous, execMap, workers});
 }
 releaseSpace(space,image){
  return releaseSpace(this, space, image);
 }
 dropCode(space,image,start,end){for(const task of this.tasks.values())if(!task.dead&&task.process.space===space){const status=publishDrop(this.view.words,this.loop.owners[task.index].base,start,end);if(status<0)return status;}this.emit({type:'drop',space:space.id,image,start,end});return 0;}
 startProcess(spec){
  if(this.descriptorError)return this.descriptorError;const now=this.clock.monotonicNs();if(now<0)return now;
  const prepared=spec.exec?this.imageLoader.prepare(spec):null;if(typeof prepared==='number')return prepared;
  const process=this.createProcess(spec,prepared,this.initialState);if(typeof process!=='number'){this.initialState=null;this.run.started(process.pid);this.taskService.publishWorker(process.initial);}return process;
 }
 finishBoot(){return this.run.finishBoot();}
 newSource(){return new WatchSource();}
 forkSpace(parent,image){
  const space=this.newSpace(parent.space.maxPages,parent.memory.buffer.byteLength/65536,false,parent.space.spaceBlock ?? -1);   // the child copies its parent's box layout, so its block goes where the parent's is
if(typeof space==='number')return space;const memory=space.memory;space.layoutShared=parent.space.layoutShared===true;/* a fork child keeps its parent's layout rule */
  space.mode32=parent.space.mode32===true;                             // a fork keeps its parent's mode
  const source=new Uint8Array(parent.memory.buffer),destination=new Uint8Array(memory.buffer);
  // a process made by vfork (CLONE_VM without CLONE_THREAD) shares its parent's image but owns its thread block under
  // `blockOwner`; a fork from it copies that block too (re-owned like the rest). Before, the child's thread block was missing in the new space
  // and createThread threw (BusyBox `timeout`: vfork, then fork).
  const owners=new Set([parent.image]);if(parent.blockOwner!==undefined)owners.add(parent.blockOwner);
  space.records.push(...parent.space.records.filter(r=>owners.has(r.owner)||r.owner===0&&r.name==='[kuser]').map(r=>({...r,owner:r.owner===0?0:image})));space.records.sort((a,b)=>a.start-b.start);
  for(const owner of owners)space.inheritGuestVmas(this.#guestPolicy, parent.space, owner, image);
  if(parent.space.va){parent.space.va.clone(space);for(const v of space.va.vmas)if(owners.has(v.owner))v.owner=image;   // the child's VMAs are its own
   if(space.records.some(r=>!r.va&&space.records.some(q=>q.va&&q.start<r.end&&q.end>r.start))){this.releaseSpace(space,image);return -12;}}
  const copiedIdentities = space.execMap.copyPrivateIdentities(space.records);
  if (copiedIdentities < 0) { this.releaseSpace(space, image); return copiedIdentities; }
  for(const record of space.records){if(record.name==='[translator space]')continue;space.zero.clear(record.start,record.end,(start,end)=>{destination.fill(0,start,end);return 0;});for(let index=0;index<parent.space.zero.size;index++){const start=Math.max(record.start,parent.space.zero.starts[index]),end=Math.min(record.end,parent.space.zero.ends[index]);if(end>start){destination.set(source.subarray(start,end),start);space.zero.mark(start,end);}}space.bitmap(record.start,record.end);}
  space.accounting();const registered=space.registry.copyOwner(parent.space.registry,parent.image,image,destination);if(registered<0){space.release(image);space.registry.dispose();this.pool.give(space.memory,space.zero,space.maxPages);return registered;}return space;
 }
 releaseBlocked(index, reason) {
  const task = this.bySlot[index];
  if (!task) return;
  task.blocked = false;
  if (this.resuming !== index) this.ioRequests.release(index, task);
  // Re-drive releases watches with reason0; cancellation must release the saved mask as well.
  if (reason !== 0) this.signals.endEpollMask(task);
 }
 beforeReply(index, serial, sequence, result, flags) {
  const task = this.bySlot[index];
  if (!task || task.dead) return flags; if (task.timeoutBack) writeTimeoutBack(task, sequence, this.clock.monotonicNs());   // the remaining time of select / pselect6 / ppoll (abi/select-timeout.mjs)
  let number = this.view.words[this.loop.owners[index].base + 2] >>> 0;
  if (flags & 1) {
   return number === 15 && !task.returnFault ? flags | this.signals.deliver(task, 0, 15, false, null, true) : flags;
  }
  if (number === CLOCK_REQUEST || number === REALTIME_REQUEST) return flags;
  if (number === INTERRUPT_REQUEST) number = this.view.words[this.loop.owners[index].base + 4] >>> 0;
  const maskedWait = task.epollMask;
  // Success/error restores before delivery; EINTR builds from the temporary handler-time mask.
  if (maskedWait && result !== -4) this.signals.endEpollMask(task);
  const delivered = this.signals.deliver(task, result, number, result === -4);
  if (maskedWait) this.signals.endEpollMask(task);
  return flags | delivered;
 }
 interrupt(task){if(!task.blocked||task.nonInterruptible)return;const sequence=this.ledger.sequence(task.index);this.loop.finish(task.index,task.serial,sequence,this.progress[task.index]||-4);}
 exitProcess(process,code,signal=false){return this.taskService.exitProcess(process,code,signal);}
 // A host reports that a task's Worker will never run another unit. The cell goes back to FREE (ledger closed, cell acknowledged) and the acknowledgement releases
 // the Worker lease, so the slot can host a new task. A cell freed already (clone rollback, poison retirement) or reassigned leaves only the lease to release.
 // Hosts call this, never taskService.workers.gone: a lease released alone leaves the cell STOPPED for the rest of the session.
 workerGone(index,serial,generation){this.#goneReceipt=undefined;const acknowledged=this.loop.workerGone(index,serial),receipt=this.#goneReceipt;this.#goneReceipt=undefined;
  return acknowledged&&receipt===true?true:this.taskService.workers.gone(index,serial,generation);}
 dispose() {
  this.semaphores.clear(); this.run.dispose(); this.loop.stop();
  this.ioRequests.clear();
  // Whole-instance teardown drops each remaining core FS reference exactly once.
  for (const task of this.tasks.values()) {
   if (task.fs) {this.taskService.fs.release(task.fs); task.fs = null;}
  }
  for (const process of this.processes.values()) {
   this.coherence.unregister(process, 0, 4294967296);
   process.fds.closeAll(); process.space.registry?.dispose();
  }
  this.processes.clear(); this.tasks.clear(); this.bySlot.fill(null);
  this.taskService.workers.leases.fill(null); this.loop.call.task = null;
  this.serviceSpace = null; this.intervalOwners.fill(null); this.pool.entries.length = 0;
  this.coherence.processes.clear(); this.coherence.files.clear(); this.coherence.private.clear();
  this.locks.files.clear();
 }
}
