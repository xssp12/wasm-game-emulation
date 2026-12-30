// Basic byte-device capabilities; entropy operates on private staging memory.
// The memory-class devices of Linux (major 1): null 3, zero 5, full 7, random 8, urandom 9. Their file semantics, as Linux's
// drivers/char/mem.c and random.c give them: they are not streams, so pread and pwrite work and ignore the offset; lseek never fails
// and never moves anything (null, zero and full answer 0 for every whence; random and urandom answer the file position, which this
// capability does not keep: 0). /dev/full reads as zeros and every write fails with ENOSPC.
import {WatchSource} from '../../core/watch-index.mjs';
const NULL = 3, ZERO = 5, FULL = 7, RANDOM = 8, URANDOM = 9;
const BY_PATH = new Map([['/dev/null', NULL], ['/dev/zero', ZERO], ['/dev/full', FULL], ['/dev/random', RANDOM], ['/dev/urandom', URANDOM]]);
const MINORS = new Set(BY_PATH.values()), PATH_OF = new Map([...BY_PATH].map(([path, minor]) => [minor, path]));
export const deviceNumber = minor => 256 + minor;   // the old dev_t encoding the Tree and the stat records use: major 1 << 8 | minor
export const BASIC_DEVICE_NODES = [...BY_PATH].map(([path, minor]) => [path, deviceNumber(minor)]);
export class BasicDevices {
 constructor(kernel){this.k=kernel;this.random=new Uint8Array(65536);}
 open(path){const minor=BY_PATH.get(path);return minor===undefined?undefined:this.device(minor);}
 // the device a character node of major 1 names, by its rdev (a path that reaches /dev/null by another name opens the same device)
 openNode(node){return node?.kind==='char'&&(node.rdev>>8)===1&&MINORS.has(node.rdev&255)?this.device(node.rdev&255):undefined;}
 device(minor){
  const source=new WatchSource(),device=this,entropy=minor===RANDOM||minor===URANDOM;
  return {kind:'char',source,seekable:false,positional:true,statusFlags:32768,procPath:PATH_OF.get(minor),   // procPath: what /proc/PID/fd/N reads as
   read(into){
    if(minor===NULL)return 0;
    if(!entropy){into.fill(0);return into.length;}
    const count=Math.min(into.length,65536),bytes=device.random.subarray(0,count);device.k.ports.entropy.fill(bytes);into.set(bytes);return count;
   },
   write:from=>minor===FULL?-28:from.length,
   seek:()=>0,
   pollMask:()=>5,
   stat:()=>({mode:8630,size:0,nlink:1,ino:0,dev:2049,rdev:deviceNumber(minor),mtime:[0,0]}),
   release:()=>{}};
 }
}
