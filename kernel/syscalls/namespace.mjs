// Namespace variants resolve dirfd only for relative paths; core tree owns mutations.
import {SYSCALLS} from '../abi/syscalls.mjs';
import {Description} from '../core/fdtable.mjs';
import {registerXattrs} from './xattrs.mjs';
import {OPEN} from '../abi/consts.mjs';
function readlinkAt(k, call, resolvePath) {
 // bufsiz is signed32 and admitted before pathname/descriptor inspection.
 const size=call.i32(3);
 if(size<=0)return -22;
 const address=k.uapi.pointer(call,1);
 if(address<=0)return -14;
 const text=call.task.mem.string(address);
 if(typeof text==='number')return text;
 let node;
 if(text===''){
  // Empty-path readlinkat inspects the original descriptor inode, without directory resolution.
  const description=call.task.process.fds.get(call.i32(0));
  if(!description)return -9;
  node=description.file.node;
  if(!node||node.kind!=='symlink')return -2;
 }else{
  const dirfd=call.i32(0),held=text.startsWith('/')||dirfd===-100?null:k.directory(call.task,dirfd);
  if(held&&typeof held!=='number'&&held.synth)node=k.tree.resolve(text,held,false);   // /proc: from the held directory (a reaped process's is ESRCH)
  else{
   const name=resolvePath(call,dirfd,1);
   if(typeof name==='number')return name;
   node=k.tree.resolve(name,k.tree.root,false);
  }
  if(typeof node==='number')return node;
  if(node.kind!=='symlink')return -22;
 }
 const bytes=k.encoder.encode(node.target),length=Math.min(bytes.length,size),pointer=k.uapi.pointer(call,2);
 if(pointer<=0)return -14;
 const memory=call.task.mem;
 memory.refresh();
 const accessible=memory.admitted(pointer,length,'write');
 // A fault copies its writable prefix but still returns EFAULT; the target is unchanged.
 if(accessible){
  const copied=memory.copyFrom(pointer,bytes,0,accessible);
  if(copied<0)return copied;
 }
 return accessible<length?-14:length;
}
export function registerNamespace(k,put){
 const install=(name,handler)=>put(SYSCALLS.find(s=>s.name===name).nr,handler);
 const path = (c, dirfd, index) => {
  const text = c.task.mem.string(k.uapi.pointer(c, index));
  if (typeof text === 'number' || text.startsWith('/')) return text;
  const base = dirfd === -100 ? c.task.fs.cwd : k.directory(c.task, dirfd);
  return typeof base === 'number' ? base : (k.tree.path(base) === '/' ? '' : k.tree.path(base)) + '/' + text;
 };
 install('mkdirat', c => {
  const name = path(c, c.i32(0), 1);
  if (typeof name === 'number') return name;
  const node = k.tree.create(name, 'dir', c.u32(2) & ~c.task.fs.umask);
  return typeof node === 'number' ? node : 0;
 });
 install('symlinkat',c=>{const target=c.task.mem.string(k.uapi.pointer(c,0)),name=path(c,c.i32(1),2);if(typeof target==='number')return target;if(typeof name==='number')return name;const node=k.tree.create(name,'symlink',511,k.tree.root,target);return typeof node==='number'?node:0;});
 install('readlinkat',c=>readlinkAt(k,c,path));
 for(const [name,noreplace] of [['renameat',false],['renameat2',true]])install(name,c=>{const a=path(c,c.i32(0),1),b=path(c,c.i32(2),3);return typeof a==='number'?a:typeof b==='number'?b:k.tree.rename(a,b,k.tree.root,noreplace&&(c.u32(4)&1)!==0);});
 install('link',c=>{const a=path(c,-100,0),b=path(c,-100,1);return typeof a==='number'?a:typeof b==='number'?b:k.tree.link(a,b);});
 install('linkat',c=>{const a=path(c,c.i32(0),1),b=path(c,c.i32(2),3);return typeof a==='number'?a:typeof b==='number'?b:k.tree.link(a,b);});
 install('creat',c=>{
  // NULL is not a guest string, and an empty name fails before resolution.
  const address=k.uapi.pointer(c,0);
  if(address<=0)return -14;
  const name=c.task.mem.string(address);
  if(typeof name==='number')return name;
  if(name==='')return -2;
  const file=k.openFile(name,64|512|1,c.u32(1)&~c.task.fs.umask,c.task.fs.cwd);
  return typeof file==='number'?file:k.installFile(c.task,file,1|32768);
 });
 const chmod=(node,mode)=>{if(typeof node==='number')return node;if(node.synth)return -1;node.mode=mode&4095;k.tree.changedNode(node);return 0;};
 install('chmod',c=>{const name=path(c,-100,0);return typeof name==='number'?name:chmod(k.tree.resolve(name),c.u32(1));});
 // Path-only references carry metadata lookup, not metadata mutation authority.
 install('fchmod',c=>{
  const d=c.task.process.fds.get(c.i32(0));
  if(!d||(d.flags&OPEN.PATH))return -9;
  return d.file.node?chmod(d.file.node,c.u32(1)):0;
 });
 install('fchmodat',c=>{const name=path(c,c.i32(0),1);return typeof name==='number'?name:chmod(k.tree.resolve(name),c.u32(2));});
 install('truncate',c=>{const name=path(c,-100,0);if(typeof name==='number')return name;const node=k.tree.resolve(name);if(typeof node==='number')return node;if(!node.content)return -21;
  const status=node.content.truncate(k.uapi.number(c,1,true));if(status===0)k.tree.changedNode(node);return status;});
 registerAccess(k, put);
 install('fchown',c=>{
  const d=c.task.process.fds.get(c.i32(0));
  return !d||(d.flags&OPEN.PATH)?-9:0;
 });
 for(const name of ['chown','lchown','fchownat','utime','utimes'])install(name,()=>0);
 registerXattrs(k,put);
 install('fallocate',c=>{const d=c.task.process.fds.get(c.i32(0));if(!d||(d.flags&3)===0)return -9;return d.file.allocate?.(c.i32(1),k.uapi.number(c,2,true),k.uapi.number(c,3,true))??-95;});
 install('utimensat',c=>{const ptr=k.uapi.pointer(c,2);if(ptr&&!c.task.mem.range(ptr,32))return -14;let node;
  // NULL selects the descriptor inode, except AT_FDCWD still requires a pathname.
  if(c.lo(1)===0&&c.hi(1)===0&&c.i32(0)!==-100&&c.u32(3)===0){
   const description=c.task.process.fds.get(c.i32(0));
   if(!description||(description.flags&OPEN.PATH))return -9;
   node=description.file.node;
   if(!node){
    k.emit({type:'unsupported',code:'UNIMPLEMENTED',number:280,feature:'utimensat.non-inode-descriptor'});
    return -38;
   }
  }else{
   const name=path(c,c.i32(0),1);if(typeof name==='number')return name;
   node=k.tree.resolve(name,k.tree.root,(c.u32(3)&256)===0);if(typeof node==='number')return node;
  }
  if(node.synth)return 0;   // /proc takes a time change and keeps nothing, as procfs's setattr does; the stored tree must not count it as a mutation
  if(ptr){c.task.mem.pair(ptr+24,k.uapi.pair);const ns=k.uapi.pair[0];if(ns===1073741822)return 0;
   if(ns!==1073741823){c.task.mem.pair(ptr+16,k.uapi.pair);node.mtime=[k.uapi.pair[0],ns];node.dirty=true;node.writeSeq++;k.tree.mutationSeq++;for(const alias of node.aliases)k.tree.changed.add(alias);return 0;}}
  k.tree.changedNode(node);return 0;});
}

// Access admission uses the requesting task's original filesystem starting point.
const AT_FDCWD = -100;
const NOFOLLOW = 256, EFFECTIVE_IDS = 512, EMPTY_PATH = 4096;
function registerAccess(kernel, put) {
 for (const number of [21, 269, 439]) {
  const nameIndex = number === 21 ? 0 : 1, modeIndex = number === 21 ? 1 : 2;
  const search = node => ownerMode(kernel, node, 1, number);
  put(number, call => {
   const dirfd = number === 21 ? AT_FDCWD : call.i32(0);
   const mode = call.u32(modeIndex);
   if (mode & ~7) return -22;
   // Raw faccessat has no fourth argument; only faccessat2 admits flags.
   const flags = number === 439 ? call.u32(3) : 0;
   if (flags & ~(NOFOLLOW | EFFECTIVE_IDS | EMPTY_PATH)) return -22;
   const pointer = kernel.uapi.pointer(call, nameIndex);
   if (pointer <= 0) return -14;
   const name = call.task.mem.string(pointer);
   if (typeof name === 'number') return name;
   let node;
   if (name === '') {
    if (!(flags & EMPTY_PATH)) return -2;
    if (dirfd === AT_FDCWD) node = call.task.fs.cwd;
    else {
     const description = call.task.process.fds.get(dirfd);
     if (!description) return -9;
     node = description.file.node;
     if (!node) return missingOwnerSource(kernel, number);
    }
   } else {
    // Keep the real starting directory: reconstructing an absolute path adds unrelated ancestors.
    const base = name.startsWith('/') ? call.task.fs.root :
     dirfd === AT_FDCWD ? call.task.fs.cwd : kernel.directory(call.task, dirfd);
    if (typeof base === 'number') return base;
    node = kernel.tree.resolve(name, base, !(flags & NOFOLLOW), false, search);
    if (typeof node === 'number') return node;
   }
   return ownerMode(kernel, node, mode, number);
  });
 }
}
function ownerMode(kernel, node, mode, number) {
 if (mode === 0) return 0;
 // The current text Tree has one configured owner; this is not a Linux inode-credential service.
 if (kernel.uid === 0 || kernel.tree.uid !== kernel.uid) return missingOwnerSource(kernel, number);
 const allowed = (node.mode >>> 6) & 7;
 return mode & ~allowed ? -13 : 0;
}
function missingOwnerSource(kernel, number) {
 const counts = kernel.unsupportedCounts ??= new Map(), prior = counts.get(number) ?? 0;
 counts.set(number, prior + 1);
 if (prior === 0) kernel.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number,
  feature: 'access.owner-credentials'});
 return -38;
}
