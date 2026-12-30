// Thin file handlers; declared group helpers through injected kernel context/Uapi.
import {Description} from '../core/fdtable.mjs';
import {openNode} from '../services/vfs/open-file.mjs';
import {OPEN} from '../abi/consts.mjs';
function registerStatx(k, put, cwd) {
 const refuse = () => {
  const counts = k.unsupportedCounts ??= new Map(), previous = counts.get(332) ?? 0;
  counts.set(332, previous + 1);
  if (!previous) k.emit({type: 'unsupported', code: 'UNIMPLEMENTED',
   feature: 'statx.copy.partial', number: 332});
  return -38;
 };
 put(332, c => {
  const flags = c.u32(2), empty = flags & 4096;
  if (flags & ~(256 | 2048 | 4096 | 8192 | 16384) || (flags & 24576) === 24576) return -22;
  if (c.u32(3) & 2147483648) return -22;
  const pathname = k.uapi.pointer(c, 1);
  if (pathname < 0 || (pathname === 0 && !empty)) return -14;
  const name = pathname === 0 ? '' : c.task.mem.string(pathname);
  if (typeof name === 'number') return name;
  const fd = c.i32(0);
  let record;
  if (name === '') {
   if (!empty) return -2;
   if (fd === -100) record = k.tree.stat(c.task.fs.cwd);
   else {
    const description = c.task.process.fds.get(fd);
    if (!description) return -9;
    record = description.file.stat();
   }
  } else {
   const base = name.startsWith('/') ? c.task.fs.root : cwd(c, fd);
   if (typeof base === 'number') return base;
   const node = k.tree.resolve(name, base, (flags & 256) === 0);
   if (typeof node === 'number') return node;
   record = k.tree.stat(node);
  }
  const output = k.uapi.pointer(c, 4), memory = c.task.mem;
  if (output <= 0) return -14;
  if (!memory.range(output, 256, 'write')) return memory.range(output, 1, 'write') ? refuse() : -14;
  return k.uapi.statx(memory, output, record);
 });
}
// Stat handlers share only the supplied decoder and directory resolver; registration remains cold.
function registerStats(k, put, path, cwd) {
 const stat = (c, nameIndex, outIndex, follow, df = -100) => {
  const name = path(c, nameIndex);
  if (typeof name === 'number') return name;
  const base = name.startsWith('/') ? c.task.fs.root : cwd(c, df);
  if (typeof base === 'number') return base;
  const node = k.tree.resolve(name, base, follow);
  return typeof node === 'number' ? node :
   k.uapi.stat(c.task.mem, k.uapi.pointer(c, outIndex), k.tree.stat(node));
 };
 put(4, c => stat(c, 0, 1, true));
 put(6, c => stat(c, 0, 1, false));
 put(5, c => {
  const d = c.task.process.fds.get(c.i32(0));
  return d ? k.uapi.stat(c.task.mem, k.uapi.pointer(c, 1), d.file.stat()) : -9;
 });
 put(262, c => {
  const flags = c.u32(3), empty = flags & 4096;
  // unsupported flags fail before any pathname or output access.
  if (flags & ~(256 | 2048 | 4096)) return -22;
  const address = k.uapi.pointer(c, 1);
  if (address < 0 || (address === 0 && !empty)) return -14;
  // Native Linux permits a null pathname with AT_EMPTY_PATH; it is not read from guest memory.
  const name = address === 0 ? '' : c.task.mem.string(address);
  if (typeof name === 'number') return name;
  const fd = c.i32(0);
  let record;
  if (name === '') {
   // An empty pathname without AT_EMPTY_PATH gives ENOENT before consulting dirfd.
   if (!empty) return -2;
   if (fd === -100) record = k.tree.stat(c.task.fs.cwd);
   else {
    const d = c.task.process.fds.get(fd);
    if (!d) return -9;
    record = d.file.stat();
   }
  } else {
   // Absolute paths ignore dirfd; relative paths require a directory or AT_FDCWD.
   const base = name.startsWith('/') ? c.task.fs.root : cwd(c, fd);
   if (typeof base === 'number') return base;
   const node = k.tree.resolve(name, base, (flags & 256) === 0);
   if (typeof node === 'number') return node;
   record = k.tree.stat(node);
  }
  // Resolution errors precede output faults, and a null stat destination is never writable.
  const output = k.uapi.pointer(c, 2);
  if (output <= 0) return -14;
  return k.uapi.stat(c.task.mem, output, record);
 });
}
export function registerFs(k,put){
 const path=(c,index)=>{const address=k.uapi.pointer(c,index);return address<0?address:c.task.mem.string(address);};
 const cwd=(c,fd)=>fd===-100?c.task.fs.cwd:k.directory(c.task,fd);
 const open=(c,df,p,f,m)=>{
  const name = path(c, p);
  if (typeof name === 'number') return name;
  // Capacity precedes pathname lookup, creation or truncation effects.
  const capacity = c.task.process.fds.available();
  if (capacity < 0) return capacity;
  const base = name.startsWith('/') ? c.task.fs.root : cwd(c, df);
  if (typeof base === 'number') return base;
  // Creation observes the same live FS context as scalar mask exchanges.
  const flags = c.u32(f), mode = c.u32(m) & ~c.task.fs.umask;
  const file = k.openFile(name, flags, mode, base, c.task);   // /proc needs the caller
  if (typeof file === 'number') return file;
  const statusFlags = flags & OPEN.PATH ? flags & (OPEN.PATH | OPEN.DIRECTORY | OPEN.NOFOLLOW) :
   flags & ~(OPEN.CLOEXEC | OPEN.CREAT | OPEN.EXCL | OPEN.TRUNC) | (file.statusFlags ?? 0);
  const desc = new Description(file, statusFlags);
  const fd = c.task.process.fds.install(desc, 0, (flags & OPEN.CLOEXEC) !== 0);
  if (fd < 0) desc.discard();
  return fd;
 };
 put(2,c=>open(c,-100,0,1,2));put(257,c=>open(c,c.i32(0),1,2,3));put(3,c=>c.task.process.fds.close(c.i32(0)));
 put(32,c=>c.task.process.fds.dup(c.i32(0)));put(33,c=>c.task.process.fds.replace(c.i32(0),c.i32(1)));
 put(292,c=>{const flags=c.u32(2);return flags&~OPEN.CLOEXEC?-22:c.task.process.fds.replace(c.i32(0),c.i32(1),(flags&OPEN.CLOEXEC)!==0,false);});
 put(72,c=>{const command=c.i32(1),description=c.task.process.fds.get(c.i32(0));
  // O_PATH only admits duplication, descriptor flags and status inspection.
  if(description&&(description.flags&OPEN.PATH)&&![0,1,2,3,1030].includes(command))return -9;
  if([0,1,2,3,4,1030].includes(command))return c.task.process.fds.flags(c.i32(0),command,c.i32(2));
  if(!c.task.process.fds.get(c.i32(0)))return -9;if([1024,1031,1032].includes(command))return 65536;if([8,9,10,11,15,16,1033,1034].includes(command))return 0;return k.locksCall?.(c)??-22;});
 put(436,c=>c.task.process.fds.closeRange(c.u32(0),c.u32(1),c.u32(2)));
 put(0,c=>k.io(c,false,false));put(1,c=>k.io(c,true,false));put(17,c=>k.io(c,false,true));put(18,c=>k.io(c,true,true));
 put(19,c=>k.vectorIo(c,false,false));put(20,c=>k.vectorIo(c,true,false));put(295,c=>k.vectorIo(c,false,true));put(296,c=>k.vectorIo(c,true,true));
 put(8, c => {
  const d = c.task.process.fds.get(c.i32(0));
  if (!d) return -9;
  // Seek is data-domain access even when its offset is zero.
  if (d.flags & OPEN.PATH) return -9;
  // An anon-inode seek capability validates whence and ignores the offset.
  if (typeof d.file.seek === 'function') return d.file.seek(c.i32(2));
  if (!d.file.seekable) return -29;
  const off = k.uapi.number(c, 1, true), whence = c.i32(2);
  if (!Number.isSafeInteger(off) || whence < 0 || whence > 2 || whence === 2 && d.file.seekEndInvalid) return -22;
  const value = off + (whence === 1 ? d.offset : whence === 2 ? d.file.size : 0);
  if (value < 0 || !Number.isSafeInteger(value)) return -22;
  d.offset = value;
  if (value === 0) d.directorySnapshot = null;
  return value;
 });
 registerStats(k, put, path, cwd);
 registerStatx(k, put, cwd);
 registerPathMutations(k, put, path);
 registerDirectoryState(k, put, path);
 put(77,c=>{
  const d=c.task.process.fds.get(c.i32(0));
  if(!d||(d.flags&OPEN.PATH))return -9;
  if((d.flags&3)===0)return -22;
  return d.file.truncate?.(k.uapi.number(c,1,true))??-22;
 });
 put(16,c=>k.ioctl(c));
 put(217,c=>k.dirents(c));put(319,c=>k.memfd(c));
 put(40,c=>k.sendfile(c));put(73,()=>0);
 for(const number of [74,75,221])put(number,c=>{
  // Path-only handles do not authorize flush/advice operations.
  const description=c.task.process.fds.get(c.i32(0));
  return !description||(description.flags&OPEN.PATH)?-9:0;
 });
 for(const number of [162,285])put(number,()=>0);
}


function registerPathMutations(k, put, path) {
 put(87, c => {
  const name = path(c, 0);
  return typeof name === 'number' ? name : k.tree.unlink(name, c.task.fs.cwd);
 });
 put(263, c => {
  const flags = c.u32(2);
  // Only AT_REMOVEDIR is admitted, before pathname or directory access.
  if (flags & ~512) return -22;
  const name = path(c, 1), base = c.i32(0) === -100 ? c.task.fs.cwd : k.directory(c.task, c.i32(0));
  return typeof name === 'number' ? name : typeof base === 'number' ? base :
   k.tree.unlink(name, base, (flags & 512) !== 0);
 });
 put(83, c => {
  const name = path(c, 0);
  if (typeof name === 'number') return name;
  const node = k.tree.create(name, 'dir', c.u32(1) & ~c.task.fs.umask, c.task.fs.cwd);
  return typeof node === 'number' ? node : 0;
 });
 put(84, c => {
  const name = path(c, 0);
  return typeof name === 'number' ? name : k.tree.unlink(name, c.task.fs.cwd, true);
 });
 put(82, c => {
  const from = path(c, 0), to = path(c, 1);
  return typeof from === 'number' ? from : typeof to === 'number' ? to : k.tree.rename(from, to, c.task.fs.cwd);
 });
 put(88, c => {
  const target = path(c, 0), name = path(c, 1);
  if (typeof target === 'number') return target;
  if (typeof name === 'number') return name;
  const node = k.tree.create(name, 'symlink', 511, c.task.fs.cwd, target);
  return typeof node === 'number' ? node : 0;
 });
 put(89, c => {
  const name = path(c, 0);
  if (typeof name === 'number') return name;
  const node = k.tree.resolve(name, c.task.fs.cwd, false);
  if (typeof node === 'number') return node;
  if (node.kind !== 'symlink') return -22;
  const bytes = k.encoder.encode(node.target), count = Math.min(bytes.length, k.uapi.number(c, 2));
  const pointer = k.uapi.pointer(c, 1);
  return c.task.mem.copyFrom(pointer, bytes, 0, count) < 0 ? -14 : count;
 });
}

function registerDirectoryState(k, put, path) {
 put(80, c => {
  const name = path(c, 0);
  if (typeof name === 'number') return name;
  const node = k.tree.resolve(name, c.task.fs.cwd);
  if (typeof node === 'number') return node;
  if (node.kind !== 'dir') return -20;
  c.task.fs.cwd = node;
  return 0;
 });
 put(81, c => {
  const directory = k.directory(c.task, c.i32(0));
  if (typeof directory === 'number') return directory;
  c.task.fs.cwd = directory;
  return 0;
 });
 put(79, c => {
  const directory = c.task.fs.cwd, name = k.tree.path(directory);
  // A recycled pathname cannot stand for a held directory inode.
  const again = k.tree.resolve(name);
  if (again !== directory && !(directory.synth && again.ino === directory.ino)) return -2;   // /proc nodes are made anew at each lookup: the same inode is the same directory
  const bytes = k.encoder.encode(name + '\0'), size = k.uapi.number(c, 1), pointer = k.uapi.pointer(c, 0);
  if (size < bytes.length) return -34;
  if (!pointer || !c.task.mem.range(pointer, bytes.length)) return -14;
  const copied = c.task.mem.copyFrom(pointer, bytes);
  return copied < 0 ? copied : bytes.length;
 });
 put(95, c => k.taskService.fs.exchange(c.task.fs, c.u32(0) & 511));
 put(272, c => {
  // Zero, CLONE_FS and a high word are answered as Linux does; the other flags are not there.
  if (c.hi(0) === 0 && c.lo(0) === 0) return 0;
  if (c.hi(0) === 0 && c.lo(0) === 512) return k.taskService.fs.detach(c.task);
  const count = (k.unsupportedCounts.get(272) ?? 0) + 1;
  k.unsupportedCounts.set(272, count);
  if (count === 1) k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number: 272, feature: 'unshare.policy'});
  return c.hi(0) ? -22 : -38;
 });
}
