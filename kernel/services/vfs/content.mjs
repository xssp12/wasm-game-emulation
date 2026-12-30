// Sparse private content and immutable host-backed reads; no descriptor or path policy.
import {PageAllocation} from './page-allocation.mjs';
const CHUNK=65536;
function allocationArgs(mode,offset,length){if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<=0||!Number.isSafeInteger(offset+length))return -22;return [0,1,3].includes(mode)?0:-95;}
export class MemoryContent {
 constructor(bytes=null){this.chunks=new Map();this.pages=new PageAllocation();this.size=0;if(bytes)this.writeAt(0,bytes);}
 get blocks(){return this.pages.size*8;}
 readAt(offset,into){
  if(!Number.isSafeInteger(offset)||offset<0)return -22;const count=Math.max(0,Math.min(into.length,this.size-offset));into.fill(0,0,count);
  let done=0;while(done<count){const at=offset+done,index=Math.floor(at/CHUNK),inside=at%CHUNK,n=Math.min(count-done,CHUNK-inside),bytes=this.chunks.get(index);
   if(bytes)into.set(bytes.subarray(inside,inside+n),done);done+=n;}return count;
 }
 writeAt(offset,from){
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(offset+from.length))return -22;
  let done=0;try{while(done<from.length){const at=offset+done,index=Math.floor(at/CHUNK),inside=at%CHUNK,n=Math.min(from.length-done,CHUNK-inside);let bytes=this.chunks.get(index);
   if(!bytes){bytes=new Uint8Array(CHUNK);this.chunks.set(index,bytes);}bytes.set(from.subarray(done,done+n),inside);this.pages.add(Math.floor(at/4096),Math.ceil((at+n)/4096));done+=n;this.size=Math.max(this.size,offset+done);}}
  catch{return done||-12;}return done;
 }
 truncate(size){
  if(!Number.isSafeInteger(size)||size<0)return -22;
  if(size<=this.size)this.pages.trim(Math.ceil(size/4096));
  if(size<this.size){for(const index of this.chunks.keys())if(index*CHUNK>=size)this.chunks.delete(index);
   const bytes=this.chunks.get(Math.floor(size/CHUNK));if(bytes&&size%CHUNK)bytes.fill(0,size%CHUNK);}
  this.size=size;return 0;
 }
 allocate(mode,offset,length){
  const checked=allocationArgs(mode,offset,length);if(checked<0)return checked;const end=offset+length;
  try{
   if(mode!==3){this.pages.add(Math.floor(offset/4096),Math.ceil(end/4096));if(mode===0)this.size=Math.max(this.size,end);return 0;}
   const first=Math.ceil(offset/4096),after=Math.floor(end/4096);if(after>first)this.pages.cut(first,after);
   for(const [index,bytes] of this.chunks){const base=index*CHUNK,lo=Math.max(base,offset),hi=Math.min(base+CHUNK,end);if(hi<=lo)continue;
    if(lo===base&&hi===base+CHUNK)this.chunks.delete(index);else bytes.fill(0,lo-base,hi-base);}
   return 0;
  }catch{return -12;}
 }
}
export class RemoteContent {
 constructor(path,size,port){this.path=path;this.size=size;this.port=port;this.private=null;this.cached=null;}
 get blocks(){return this.private?this.private.blocks:8*Math.ceil(this.size/4096);}
 readAt(offset,into){
  if(!Number.isSafeInteger(offset)||offset<0)return -22;if(this.private)return this.private.readAt(offset,into);
  const count=Math.max(0,Math.min(into.length,this.size-offset));if(!count)return 0;
  if(this.size<=CHUNK){if(!this.cached){const bytes=this.port.readWhole(this.path);if(!(bytes instanceof Uint8Array)||bytes.length!==this.size)return -5;this.cached=bytes;}
   into.set(this.cached.subarray(offset,offset+count));return count;}
  const actual=this.port.readRange(this.path,offset,count,into);return actual===count?count:-5;
 }
 materialize(){
  if(this.private)return 0;const bytes=this.cached??this.port.readWhole(this.path);if(!(bytes instanceof Uint8Array)||bytes.length!==this.size)return -5;
  const next=new MemoryContent();const copied=next.writeAt(0,bytes);if(copied!==bytes.length)return copied<0?copied:-12;this.private=next;this.cached=null;return 0;
 }
 writeAt(offset,bytes){const status=this.materialize();if(status<0)return status;const wrote=this.private.writeAt(offset,bytes);this.size=this.private.size;return wrote;}
 truncate(size){if(size===0){this.private=new MemoryContent();this.cached=null;this.size=0;return 0;}const status=this.materialize();if(status<0)return status;
  const result=this.private.truncate(size);this.size=this.private.size;return result;}
 allocate(mode,offset,length){const checked=allocationArgs(mode,offset,length);if(checked<0)return checked;const status=this.materialize();if(status<0)return status;
  const result=this.private.allocate(mode,offset,length);this.size=this.private.size;return result;}
}
