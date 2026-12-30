import {rawWrite, windowStore} from '../core/raw-write.mjs';   // syscalls on VAs
import {UNAME, defaultThreadName} from '../services/vfs/proc-tree.mjs';   // uname's strings are also /proc/sys/kernel's
import {archControl} from '../services/tasks/arch-prctl.mjs';
// Process and scheduler handlers over task, descriptor and CPU services.
export function registerProc(k,put){
 registerPtraceRefusals(k, put);
 registerSchedulerQueryRefusals(k, put);
 registerAffinityAdmission(k, put);
 put(60,c=>{k.taskService.exitThread(c.task,c.i32(0));return -4294967298;});put(231,c=>{k.exitProcess(c.task.process,c.i32(0),false);return -4294967298;});
 put(57,c=>k.taskService.clone(c,0));put(58,c=>k.taskService.clone(c,256|16384));put(56,c=>k.taskService.clone(c,c.u32(0),k.uapi.number(c,1),k.uapi.pointer(c,2),k.uapi.pointer(c,3),k.uapi.number(c,4)));
 put(59,c=>{const path=c.task.mem.string(k.uapi.pointer(c,0));if(typeof path==='number')return path;const arrays=[];
  for(const position of [1,2]){const address=k.uapi.pointer(c,position),values=[];if(address){for(let n=0;n<65536;n++){if(!c.task.mem.range(address+n*8,8))return -14;c.task.mem.pair(address+n*8,k.uapi.pair);const p=k.uapi.pair[1]*4294967296+k.uapi.pair[0];
    if(k.uapi.pair[1]&&!(c.task.process.space.va&&p<140737488351232))return -14;if(!p)break;
    const text=c.task.mem.string(p,131072);if(typeof text==='number')return text===-36?(c.task.mem.range(p,131072)?-7:-14):text;values.push(text);if(n===65535)return -7;}}arrays.push(values);}
  const env={};for(const value of arrays[1]){const at=value.indexOf('=');if(at>=0)env[value.slice(0,at)]=value.slice(at+1);}return k.taskService.exec(c,path,arrays[0],env);});
 put(61,c=>k.taskService.wait4(c));
 put(247,c=>k.taskService.waitid(c));
 put(63,c=>{const ptr=k.uapi.pointer(c,0),mem=c.task.mem;if(!ptr)return -14;
  const fields=UNAME;return rawWrite(mem,ptr,390,()=>windowStore(mem,ptr,390,b=>{b.fill(0);for(let n=0;n<fields.length;n++)b.set(k.encoder.encode(fields[n]),n*65);}));});   // syscalls on VAs
 put(218,c=>{c.task.clearAddress=k.uapi.pointer(c,0);return c.task.tid;});
 put(158,call=>archControl(k,call));
 const groups = k.taskService.groups;
 put(109, c => groups.change(c.task, c.i32(0), c.i32(1)));
 put(112, c => groups.createSession(c.task));
 put(111, c => c.task.process.group);
 put(121, c => groups.query(c.task, c.i32(0), 'group'));
 put(124, c => groups.query(c.task, c.i32(0), 'session'));
 put(309,c=>{const a=k.uapi.pointer(c,0),b=k.uapi.pointer(c,1);if(a&&c.task.mem.putU32(a,0)<0||b&&c.task.mem.putU32(b,0)<0)return -14;return 0;});
 put(140,()=>20);put(324,c=>c.u32(0)===0?0:-22);
 put(273,c=>{
  // reject the complete size before changing the thread registration.
  if(c.lo(1)!==24||c.hi(1)!==0)return -22;
  // Native registration stores even inaccessible heads; exit processing is a separate gate.
  c.task.robustHeadLo=c.lo(0)>>>0;
  c.task.robustHeadHi=c.hi(0)>>>0;
  return 0;
 });
 for(const nr of [24,141,142,144,146,147,148,135])put(nr,()=>0);
 put(157,c=>{const op=c.u32(0),ptr=k.uapi.pointer(c,1);if(op===3)return 1;if([1,4,36,38,0x59616d61].includes(op))return 0;
  if(op===15){const mem=c.task.mem,name=new Uint8Array(16);let length=0;
   for(;length<15;length++){if(!mem.range(ptr+length,1))return -14;const byte=mem.bytes[mem.at(ptr+length,1)];if(!byte)break;name[length]=byte;}
   c.task.comm=name;c.task.name=mem.decoder.decode(name,length);return 0;}
  if(op===16){const mem=c.task.mem,name=c.task.comm??k.encoder.encode(c.task.name??defaultThreadName(c.task.process));return rawWrite(mem,ptr,Math.max(16,name.length),()=>windowStore(mem,ptr,Math.max(16,name.length),b=>{b.fill(0,0,16);b.set(name,0);}));}return -22;});   // syscalls on VAs
}

function registerAffinityAdmission(k, put) {
 put(203, call => {
  const size = call.u32(1), pointer = k.uapi.pointer(call, 2), memory = call.task.mem;
  // The existing CPU-mask ABI admits at most eight input bytes, before resolving pid_t.
  const limit = Math.min(size, 8);
  if (size && (pointer <= 0 || !memory.range(pointer, limit))) return -14;
  const requested = call.i32(0), target = requested === 0 ? call.task : k.tasks.get(requested);
  if (!target) return -3;
  let any = 0;
  const mask = memory.window(pointer, limit, 'read').bytes;   // syscalls on VAs
  for (let at = 0; at < limit; at++) any |= mask[at];
  if (!any) return -22;
  return refuseAffinityMutation(k);
 });
 put(204, call => {
  const size = call.u32(1);
  if (size < 8 || size % 8 !== 0) return -22;
  const selected = call.i32(0), target = selected === 0 ? call.task : k.tasks.get(selected);
  if (!target) return -3;
  const pointer = k.uapi.pointer(call, 2);
  if (pointer <= 0 || !call.task.mem.range(pointer, 8)) return -14;
  k.uapi.writeScalar(call.task.mem, pointer, Math.pow(2, Math.min(32, k.cpus)) - 1);
  return 8;
 });
}

function refuseAffinityMutation(k) {
 const counts = k.unsupportedCounts ??= new Map(), prior = counts.get(203) ?? 0;
 counts.set(203, prior + 1);
 if (prior === 0) k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number: 203,
  feature: 'sched_setaffinity.policy-source'});
 return -38;
}

function registerSchedulerQueryRefusals(k, put) {
 const counts = k.unsupportedCounts ??= new Map();
 for (const number of [143, 145]) {
  put(number, call => {
   // pid_t is the signed low word; negative IDs refuse before any source or output access.
   if (call.i32(0) < 0) return -22;
   const previous = counts.get(number) ?? 0;
   counts.set(number, previous + 1);
   // No original scheduler observation exists: do not synthesize policy, priority or a copy prefix.
   if (!previous) k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number,
    feature: number === 143 ? 'sched_getparam.source' : 'sched_getscheduler.source'});
   return -38;
  });
 }
}

function registerPtraceRefusals(k, put) {
 const counts = k.unsupportedCounts ??= new Map();
 put(101, call => {
  const count = (counts.get(101) ?? 0) + 1;
  counts.set(101, count);
  // Unavailable tracing logs once per number, with a kernel-owned request counter.
  if (count === 1) {
   k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', feature: 'ptrace.state', number: 101});
   k.ports.events?.log?.('warning', 'ptrace tracing state is unavailable');
  }
  const requestLow = call.lo(0), requestHigh = call.hi(0);
  // TRACEME would establish state; admission-only support must never pretend that happened.
  if (!(requestLow | requestHigh)) return -38;
  // pid_t uses the signed low word; target lookup precedes pointer access.
  const target = k.tasks.get(call.i32(1));
  if (!target) return -3;
  if (target !== call.task) return -38;
  // The request is full-width; a high word cannot alias ATTACH or SEIZE.
  if (requestHigh) return -3;
  if (requestLow === 16) return -1;
  if (requestLow === 16902) {
   // Self SEIZE with a nonzero address fails before examining its data pointer.
   if (call.lo(2) || call.hi(2)) return -5;
   return -38;
  }
  // This caller has no owned tracing relationship; register/memory/continuation requests cannot act.
  return -3;
 });
}
