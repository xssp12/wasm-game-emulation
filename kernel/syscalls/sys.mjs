// Identity/resource values and entropy through host ports; no system-global state.
import {rawWrite, windowStore} from '../core/raw-write.mjs';   // syscalls on VAs
import {SYSCALLS} from '../abi/syscalls.mjs';
import {resourceLimits, commitResourceLimit} from '../core/resource-limits.mjs';
export function registerSys(k,put){
 const named=(name,fn)=>{const metadata=SYSCALLS.find(s=>s.name===name);if(metadata)put(metadata.nr,fn);};
 const limits=resourceLimits;
 const get=(process,resource)=>limits(process).get(resource)??[4294967295,4294967295,4294967295,4294967295];
 const write=(mem,ptr,value)=>{if(!mem.range(ptr,16))return -14;for(let n=0;n<4;n++)mem.putU32(ptr+n*4,value[n]);return 0;};
 named('getrlimit',c=>write(c.task.mem,k.uapi.pointer(c,1),get(c.task.process,c.i32(0))));
 named('setrlimit',call=>{
  const pointer=k.uapi.pointer(call,1),memory=call.task.mem;
  if(pointer<=0||!memory.range(pointer,16))return -14;
  const value=Array.from({length:4},(_,index)=>memory.u32(pointer+index*4));
  return commitResourceLimit(call.task.process,call.i32(0),value);
 });
 named('prlimit64',c=>{const process=c.u32(0)?k.processes.get(c.u32(0)):c.task.process;if(!process)return -3;const mem=c.task.mem,newPtr=k.uapi.pointer(c,2),oldPtr=k.uapi.pointer(c,3),resource=c.i32(1);
  if(newPtr&&!mem.range(newPtr,16))return -14;const value=get(process,resource),replacement=newPtr?Array.from({length:4},(_,n)=>mem.u32(newPtr+n*4)):null;
  if(replacement){const status=commitResourceLimit(process,resource,replacement);if(status<0)return status;}
  // Native prlimit commits the new words even when copying the old words subsequently faults.
  return oldPtr?write(mem,oldPtr,value):0;});
 named('sysinfo',c=>{const ptr=k.uapi.pointer(c,0),mem=c.task.mem;if(!ptr)return -14;return rawWrite(mem,ptr,112,()=>{windowStore(mem,ptr,112,b=>{b.fill(0);});k.uapi.writeScalar(mem,ptr,Math.floor(k.clock.monotonicNs()/1e9));k.uapi.writeScalar(mem,ptr+32,k.memoryFacts.total);k.uapi.writeScalar(mem,ptr+40,k.memoryFacts.free);windowStore(mem,ptr+80,2,(b,v)=>v.setUint16(0,k.processes.size,true));mem.putU32(ptr+104,1);});});   // syscalls on VAs
 named('getrandom', call => randomOutput(k, call));
 // capability sets. Versions: v1 (0x19980330) one data struct, v2 / v3 two; any other version is
 // answered by writing v3 into the header and -EINVAL (0 when the data pointer is NULL). Each struct: effective, permitted, inheritable.
 const CAP_V3 = 0x20080522, capWords = () => k.uid === 0 ? [0xffffffff, 0x1ff] : [0, 0];   // CAP_LAST_CAP 40
 const capHeader = (mem, header) => {
  if (!header || !mem.range(header, 8)) return {status: -14};
  const version = mem.u32(header), count = version === 0x19980330 ? 1 : version === 0x20071026 || version === CAP_V3 ? 2 : 0;
  if (!count) { const put = mem.putU32(header, CAP_V3); return {status: put < 0 ? put : -22}; }
  return {status: 0, count, pid: mem.u32(header + 4) | 0};
 };
 const capTarget = (task, pid) => pid < 0 ? -22 : pid === 0 || pid === task.tid || pid === task.process.pid || [...k.tasks.values()].some(t => !t.dead && t.tid === pid) ? 0 : -3;
 named('capget', c => {
  const mem = c.task.mem, header = k.uapi.pointer(c, 0), data = k.uapi.pointer(c, 1), head = capHeader(mem, header);
  if (!data || head.status) return !data && head.status === -22 ? 0 : head.status;
  const target = capTarget(c.task, head.pid); if (target < 0) return target;
  if (!mem.range(data, head.count * 12)) return -14;
  const words = capWords();
  for (let n = 0; n < head.count; n++) { for (const [at, value] of [[0, words[n]], [4, words[n]], [8, 0]]) { const put = mem.putU32(data + n * 12 + at, value); if (put < 0) return put; } }
  return 0;
 });
 named('capset', c => {
  const mem = c.task.mem, header = k.uapi.pointer(c, 0), data = k.uapi.pointer(c, 1), head = capHeader(mem, header);
  if (head.status) return head.status;
  if (head.pid !== 0 && head.pid !== c.task.tid) return -1;
  if (!data || !mem.range(data, head.count * 12)) return -14;
  const words = capWords();
  for (let n = 0; n < head.count; n++) {
   const effective = mem.u32(data + n * 12), permitted = mem.u32(data + n * 12 + 4), inheritable = mem.u32(data + n * 12 + 8);
   if ((permitted & ~words[n]) >>> 0 || (effective & ~permitted) >>> 0 || (inheritable & ~words[n]) >>> 0) return -1;
  }
  return 0;
 });
 for (const name of ['setuid', 'setgid']) named(name, call => {
  const id = call.u32(0);
  // All-ones is invalid here; only the re/res APIs admit it as unchanged.
  if (id === 4294967295) return -22;
  return id === (name === 'setuid' ? k.uid : k.gid) ? 0 : -1;
 });
 for(const name of ['setresuid','setresgid','setreuid','setregid'])named(name,c=>{
  const identity=name.endsWith('uid')?k.uid:k.gid,count=name.startsWith('setres')?3:2;
  for(let n=0;n<count;n++){const id=c.u32(n);if(id!==4294967295&&id!==identity)return -1;}return 0;
 });
 named('setfsuid',()=>k.uid);named('setfsgid',()=>k.gid);named('setgroups',()=>-1);
 named('getgroups',c=>c.i32(0)<0?-22:0);
 for (const name of ['getresuid', 'getresgid']) {
  named(name, call => credentialOutputs(k, call, name === 'getresuid' ? k.uid : k.gid));
 }
 // /proc is procfs (PROC_SUPER_MAGIC) with no blocks; every other file is what it was before: the root file system's numbers
 named('statfs',c=>{const text=c.task.mem.string(k.uapi.pointer(c,0)),node=typeof text==='string'&&text?k.tree.resolve(text,text.startsWith('/')?k.tree.root:c.task.fs.cwd):null;return statfs(c,k.uapi.pointer(c,1),node?.synth);});
 named('fstatfs',c=>{const description=c.task.process.fds.get(c.i32(0));return description?statfs(c,k.uapi.pointer(c,1),description.file.node?.synth):-9;});
 function statfs(c,ptr,proc){const mem=c.task.mem;return rawWrite(mem,ptr,120,()=>{windowStore(mem,ptr,120,b=>{b.fill(0);});   // syscalls on VAs
  for(const [offset,value] of proc?[[0,40864],[8,4096],[64,255],[72,4096]]:[[0,61267],[8,4096],[16,16777216],[24,8388608],[32,8388608],[40,1048576],[48,524288],[64,255],[72,4096]])k.uapi.writeScalar(mem,ptr+offset,value);});}
}

function randomOutput(kernel, call) {
 const flags = call.u32(2);
 // Flags are u32; RANDOM and INSECURE conflict even for an empty output.
 if (flags & ~7 || (flags & 6) === 6) return -22;
 const pointer = kernel.uapi.pointer(call, 0);
 const count = Math.min(kernel.uapi.number(call, 1), 1048576);
 const memory = call.task.mem;
 // UserMem permits internal offset0; syscall outputNULL is valid only with count0.
 if (pointer < 0 || pointer === 0 && count > 0 || !memory.range(pointer, count, 'write')) return -14;
 if (count === 0) return 0;
 // The existing host entropy profile/cap stays; readiness and counted partial copies need separate services.
 const bytes = new Uint8Array(count);
 kernel.ports.entropy.fill(bytes);
 const status = memory.copyFrom(pointer, bytes);
 return status < 0 ? status : count;
}

function credentialOutputs(kernel, call, identity) {
 // Required words commit in order; a later fault keeps the earlier words.
 for (let index = 0; index < 3; index++) {
  const pointer = kernel.uapi.pointer(call, index);
  // UserMem also serves internal offset0 fields; required syscall outputs reject NULL explicitly.
  if (pointer <= 0) return -14;
  const status = call.task.mem.putU32(pointer, identity);
  if (status < 0) return status;
 }
 return 0;
}
