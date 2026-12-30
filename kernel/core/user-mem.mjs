// a null coordinator takes the original direct path before allocating a callback.
// Guest views share one bounds policy; mapping permissions remain a separate gate.
import {Utf8Decoder} from '../abi/utf8.mjs';
import {sharedWorkPort,sharedWaitPort} from './shared-work-port.mjs';
const COPY_CHUNK=4096;
const WORD_BASE=4294967296;
const word=value=>Number.isInteger(value)&&value>=0&&value<WORD_BASE;
export class UserMem {
 #guarded = false;
 static #guardedMethods;
 #writer = null;
 #validateWriter = null;
 #writing = 0;
 bindWriter(writer, validate) {
  if (typeof writer !== 'function' || typeof validate !== 'function' ||
      this.#writer && (this.#writer !== writer || this.#validateWriter !== validate)) {
   throw new TypeError('original memory writer already bound');
  }
  this.#writer = writer;this.#validateWriter = validate;
 }
 #transaction(action) {
  return this.#writer(() => {
   (this.#guarded ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
   // One original codec invocation holds admission through its final invalidation callback.
   this.#writing++;
   try {return action();}
   finally {this.#writing--;}
  });
 }
 constructor(memory,notifyWrite=null,prepareWrite=null,checkAccess=null,sharedWork=null){
  this.#guarded=sharedWork!==null;
  if(sharedWork!==null){
   Object.defineProperty(this,'perform',{value:sharedWorkPort(sharedWork),writable:true,configurable:true,enumerable:true});
   Object.defineProperty(this,'outside',{value:sharedWaitPort(sharedWork),writable:true,configurable:true,enumerable:true});
  }
  if(this.#guarded)for(const [name,value] of Object.entries(UserMem.#guardedMethods))this[name]=value;
  const buffer=memory instanceof SharedArrayBuffer?memory:memory?.buffer;
  if(!(buffer instanceof SharedArrayBuffer)||buffer.byteLength>WORD_BASE)throw new TypeError('shared guest memory');
  this.memory=memory instanceof SharedArrayBuffer?null:memory;this.buffer=null;this.generation=0;this.notify=notifyWrite;this.prepareHook=prepareWrite;
  if(checkAccess!==null&&typeof checkAccess!=='function')throw new TypeError('guest access policy');
  this.checkAccess=checkAccess;
  this.staging=new Uint8Array(1048576);this.decoder=new Utf8Decoder();this.scratch=[0,0];this.refresh(buffer);
 }
 refresh(buffer=this.memory?this.memory.buffer:this.buffer){
  if(buffer!==this.buffer||this.growable&&this.byteLimit!==buffer.byteLength){this.generation++;this.buffer=buffer;this.byteLimit=buffer.byteLength;this.growable=buffer.growable===true;this.bytes=new Uint8Array(buffer);this.view=new DataView(buffer);this.words=new Int32Array(buffer);}
 }
 checkRange(address,length,direction='read',generation=null){
  this.refresh();
  if(direction!=='read'&&direction!=='write')return -22;
  if(generation!==null&&generation!==this.generation)return -14;
  if(!Number.isSafeInteger(address)||address<0||!Number.isSafeInteger(length)||length<0||address>this.byteLimit-length)return -14;
  // Core guest views also require a current mapping; standalone codecs keep the bounds-only policy.
  return length&&this.checkAccess?(this.perform ?
   this.perform(()=>this.checkAccess(address,length,direction)) :
   this.checkAccess(address,length,direction)):0;
 }
 range(address,length,direction='read'){return this.checkRange(address,length,direction)===0;}
 // the box address of a guest range (here the same) and a byte window over it (here the guest bytes themselves; a translated
 // space's handle may give a bounce buffer, copied back by `commit(count)`).
 at(address,length=1){return address;}
 window(address,length){return {bytes:this.bytes.subarray(address,address+length),commit(){}};}
 // the length of the leading part of [address, address+length) that the admission accepts in `direction` (page steps: records are page-aligned). The partial-copy paths of the I/O calls use it instead of the memory end.
 admitted(address,length,direction='read'){
  if(!Number.isSafeInteger(address)||address<0||!Number.isSafeInteger(length)||length<=0)return 0;
  let done=0;
  while(done<length){const at=address+done,step=Math.min(length-done,4096-at%4096);if(this.checkRange(at,step,direction)!==0)break;done+=step;}
  return done;
 }
 u32(address){return this.range(address,4)?this.view.getUint32(address,true):-14;}
 i32(address){return this.range(address,4)?this.view.getInt32(address,true):-14;}
 putU32(address, value) {
  if (this.#writer && !this.#writing) return this.#transaction(() => this.putU32(address, value));
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if (!this.range(address, 4, 'write')) return -14;
  const status = this.prepareWrite(address, 4);if (status < 0) return status;
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if (this.perform) return this.perform(()=>{this.view.setUint32(address,
   value,
   true);this.written(address,
   4);return 0;});
this.view.setUint32(address,value,true);this.written(address,4);return 0;
 }
 pair(address,out){
  if(!this.range(address,8))return -14;if(!out||out.length<2)return -22;
  if (this.perform) return this.perform(()=>{
   out[0]=this.view.getUint32(address,true);out[1]=this.view.getUint32(address+4,true);return 0;
  });
   out[0]=this.view.getUint32(address,true);out[1]=this.view.getUint32(address+4,true);return 0;
 }
 putPair(address, words) {
  if (this.#writer && !this.#writing) return this.#transaction(() => this.putPair(address, words));
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if (!this.range(address, 8, 'write')) return -14;
  if (!words || words.length < 2 || !word(words[0]) || !word(words[1])) return -22;
  const status = this.prepareWrite(address, 8);if (status < 0) return status;
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if (this.perform) return this.perform(()=>{
   this.view.setUint32(address,words[0],true);this.view.setUint32(address+4,words[1],true);
   this.written(address,8);return 0;
  });
   this.view.setUint32(address,words[0],true);this.view.setUint32(address+4,words[1],true);
   this.written(address,8);return 0;
 }
 copyTo(address,destination,offset=0,length=destination?.length??0){
  if(!this.outside||length<=COPY_CHUNK)return this.copyToOutside(address,destination,offset,length);
  return this.outside(()=>this.copyToOutside(address,destination,offset,length));
 }
 copyToOutside(address,destination,offset,length){
  if (!(destination instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 || offset > destination.length - length) return -22;
  if (!this.range(address, length, 'read')) return -14;
  const alias = destination.buffer === this.buffer, at = destination.byteOffset + offset;
  if (alias && this.#writer && !this.#writing) {
   return this.#transaction(() => this.copyTo(address, destination, offset, length));
  }
  if (alias && this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if (alias) {const status = this.prepareWrite(at, length);if (status < 0) return status;}
  // Preparation callbacks may catch an uncertain nested mutation; check again before the first byte store.
  if (alias && this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  // Overlapping guest copy-out must preserve source bytes before its destination stores.
  this.copyChunks(this.bytes,address,destination,offset,length,alias&&at>address&&at<address+length);
  if (alias) this.written(at, length);return 0;
 }
 copyFrom(address,source,offset=0,length=source?.length??0){
  if(!this.outside||length<=COPY_CHUNK)return this.copyFromOutside(address,source,offset,length);
  return this.outside(()=>this.copyFromOutside(address,source,offset,length));
 }
 copyFromOutside(address,source,offset,length){
  if (this.#writer && !this.#writing) {
   return this.#transaction(() => this.copyFrom(address, source, offset, length));
  }
  // A caught nested error may poison admission while this codec's outer call remains on stack.
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if (!(source instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 || offset > source.length - length) return -22;
  if (!this.range(address, length, 'write')) return -14;
  if (source.buffer === this.buffer) return this.copyTo(source.byteOffset + offset, this.bytes, address, length);
  const status = this.prepareWrite(address, length);if (status < 0) return status;
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  this.copyChunks(source,offset,this.bytes,address,length,false);
  this.written(address, length);return 0;
 }
 copyChunks(source,from,destination,to,length,backward){
  // one TypedArray copy per 4,096-byte piece, each inside `perform`; backward pieces stay backward (an overlapping copy)
  for(let done=0;done<length;done+=COPY_CHUNK){
   const count=Math.min(COPY_CHUNK,length-done),start=backward?length-done-count:done;
   if (this.perform) this.perform(()=>{destination.set(source.subarray(from+start,from+start+count),to+start);});
   else destination.set(source.subarray(from+start,from+start+count),to+start);
  }
 }
 written(address, length) {
  // Notification never retroactively admits raw stores; the caller must already hold the whole WRITE.
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  if(length&&this.notify)(this.perform ?
   this.perform(()=>this.notify(address,address+length,this.bytes)) :
   this.notify(address,address+length,this.bytes));
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
 }
 prepareWrite(address, length) {
  // A short automatic hold here would end before the bulk caller's byte stores.
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  const status = this.checkRange(address, length, 'write');if (status < 0) return status;
  const result=length&&this.prepareHook?(this.perform ?
   this.perform(()=>this.prepareHook(address,address+length)) :
   this.prepareHook(address,address+length))??0:0;
  if (this.#writer) (this.perform ? this.perform(()=>this.#validateWriter()) : this.#validateWriter());
  return result;
 }
 string(address,limit=4096){
  if(!this.range(address,1))return -14;
  if(!Number.isInteger(limit)||limit<1||limit>this.staging.length)return -22;
  const count=Math.min(limit,this.byteLimit-address);
  for (let n = 0; n < count; n++) {
   // K-SPEC mapping units are 4KiB: validate each new page before looking for its first terminator.
   if(n&&(address+n)%4096===0&&!this.range(address+n,1))return -14;
   const value = this.bytes[address + n];
   // A leading Unicode mark is part of the C-string, including relative filenames.
   if (value === 0) return this.decoder.decode(this.staging, n, true);
   this.staging[n] = value;
  }
  return -36;
 }
 vectorShape(address,index,count,out){
  if(!Number.isInteger(count)||count<0||count>1024||!Number.isInteger(index)||index<0||index>=count||!out||out.length<2)return -22;
  if(!this.range(address,count*16))return -14;
  const at=address+index*16,base=this.view.getUint32(at+4,true)*WORD_BASE+this.view.getUint32(at,true),low=this.view.getUint32(at+8,true),high=this.view.getUint32(at+12,true);
  const length=high*WORD_BASE+low;if(!Number.isSafeInteger(length))return -22;
  if (this.perform) return this.perform(()=>{out[0]=base;out[1]=length;return 0;});
out[0]=base;out[1]=length;return 0;
 }
 vector(address,index,count,out){const status=this.vectorShape(address,index,count,out);return status<0?status:this.range(out[0],out[1])?0:-14;}
 vectors(address,count){
  if(!Number.isInteger(count)||count<0||count>1024)return -22;
  if(!count)return 0;if(!this.range(address,count*16))return -14;
  for(let index=0;index<count;index++){const status=this.vector(address,index,count,this.scratch);if(status<0)return status;}
  return 0;
 }

 // Default methods have no actor-port lookup. Private writer fields remain the same owner.
 static {
  const direct={
 checkRange(address,length,direction='read',generation=null){
  this.refresh();
  if(direction!=='read'&&direction!=='write')return -22;
  if(generation!==null&&generation!==this.generation)return -14;
  if(!Number.isSafeInteger(address)||address<0||!Number.isSafeInteger(length)||length<0||address>this.byteLimit-length)return -14;
  // Core guest views also require a current mapping; standalone codecs keep the bounds-only policy.
  return length&&this.checkAccess?this.checkAccess(address,length,direction):0;
 },
 putU32(address, value) {
  if (this.#writer && !this.#writing) return this.#transaction(() => this.putU32(address, value));
  if (this.#writer) this.#validateWriter();
  if (!this.range(address, 4, 'write')) return -14;
  const status = this.prepareWrite(address, 4);if (status < 0) return status;
  if (this.#writer) this.#validateWriter();
  this.view.setUint32(address, value, true);this.written(address, 4);return 0;
 },
 pair(address,out){
  if(!this.range(address,8))return -14;if(!out||out.length<2)return -22;
  out[0]=this.view.getUint32(address,true);out[1]=this.view.getUint32(address+4,true);return 0;
 },
 putPair(address, words) {
  if (this.#writer && !this.#writing) return this.#transaction(() => this.putPair(address, words));
  if (this.#writer) this.#validateWriter();
  if (!this.range(address, 8, 'write')) return -14;
  if (!words || words.length < 2 || !word(words[0]) || !word(words[1])) return -22;
  const status = this.prepareWrite(address, 8);if (status < 0) return status;
  if (this.#writer) this.#validateWriter();
  this.view.setUint32(address, words[0], true);this.view.setUint32(address + 4, words[1], true);
  this.written(address, 8);return 0;
 },
 copyTo(address, destination, offset = 0, length = destination?.length ?? 0) {
  if (!(destination instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 || offset > destination.length - length) return -22;
  if (!this.range(address, length, 'read')) return -14;
  const alias = destination.buffer === this.buffer, at = destination.byteOffset + offset;
  if (alias && this.#writer && !this.#writing) {
   return this.#transaction(() => this.copyTo(address, destination, offset, length));
  }
  if (alias && this.#writer) this.#validateWriter();
  if (alias) {const status = this.prepareWrite(at, length);if (status < 0) return status;}
  // Preparation callbacks may catch an uncertain nested mutation; check again before the first byte store.
  if (alias && this.#writer) this.#validateWriter();
  // Overlapping guest copy-out must preserve source bytes before its destination stores.
  destination.set(this.bytes.subarray(address, address + length), offset);   // one bulk copy (an overlapping copy-out keeps its source: `set` copies through a temporary)
  if (alias) this.written(at, length);return 0;
 },
 copyFrom(address, source, offset = 0, length = source?.length ?? 0) {
  if (this.#writer && !this.#writing) {
   return this.#transaction(() => this.copyFrom(address, source, offset, length));
  }
  // A caught nested error may poison admission while this codec's outer call remains on stack.
  if (this.#writer) this.#validateWriter();
  if (!(source instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 || offset > source.length - length) return -22;
  if (!this.range(address, length, 'write')) return -14;
  if (source.buffer === this.buffer) return this.copyTo(source.byteOffset + offset, this.bytes, address, length);
  const status = this.prepareWrite(address, length);if (status < 0) return status;
  if (this.#writer) this.#validateWriter();
  this.bytes.set(source.subarray(offset, offset + length), address);   // one bulk copy
  this.written(address, length);return 0;
 },
 written(address, length) {
  // Notification never retroactively admits raw stores; the caller must already hold the whole WRITE.
  if (this.#writer) this.#validateWriter();
  if (length) this.notify?.(address, address + length, this.bytes);
  if (this.#writer) this.#validateWriter();
 },
 prepareWrite(address, length) {
  // A short automatic hold here would end before the bulk caller's byte stores.
  if (this.#writer) this.#validateWriter();
  const status = this.checkRange(address, length, 'write');if (status < 0) return status;
  const result = length ? this.prepareHook?.(address, address + length) ?? 0 : 0;
  if (this.#writer) this.#validateWriter();
  return result;
 },
 vectorShape(address,index,count,out){
  if(!Number.isInteger(count)||count<0||count>1024||!Number.isInteger(index)||index<0||index>=count||!out||out.length<2)return -22;
  if(!this.range(address,count*16))return -14;
  const at=address+index*16,base=this.view.getUint32(at+4,true)*WORD_BASE+this.view.getUint32(at,true),low=this.view.getUint32(at+8,true),high=this.view.getUint32(at+12,true);
  const length=high*WORD_BASE+low;if(!Number.isSafeInteger(length))return -22;
  out[0]=base;out[1]=length;return 0;
 },
 copyToOutside(address, destination, offset = 0, length = destination?.length ?? 0) {
  if (!(destination instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 || offset > destination.length - length) return -22;
  if (!this.range(address, length, 'read')) return -14;
  const alias = destination.buffer === this.buffer, at = destination.byteOffset + offset;
  if (alias && this.#writer && !this.#writing) {
   return this.#transaction(() => this.copyTo(address, destination, offset, length));
  }
  if (alias && this.#writer) this.#validateWriter();
  if (alias) {const status = this.prepareWrite(at, length);if (status < 0) return status;}
  // Preparation callbacks may catch an uncertain nested mutation; check again before the first byte store.
  if (alias && this.#writer) this.#validateWriter();
  // Overlapping guest copy-out must preserve source bytes before its destination stores.
  destination.set(this.bytes.subarray(address, address + length), offset);   // one bulk copy (an overlapping copy-out keeps its source: `set` copies through a temporary)
  if (alias) this.written(at, length);return 0;
 },
 copyFromOutside(address, source, offset = 0, length = source?.length ?? 0) {
  if (this.#writer && !this.#writing) {
   return this.#transaction(() => this.copyFrom(address, source, offset, length));
  }
  // A caught nested error may poison admission while this codec's outer call remains on stack.
  if (this.#writer) this.#validateWriter();
  if (!(source instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 || offset > source.length - length) return -22;
  if (!this.range(address, length, 'write')) return -14;
  if (source.buffer === this.buffer) return this.copyTo(source.byteOffset + offset, this.bytes, address, length);
  const status = this.prepareWrite(address, length);if (status < 0) return status;
  if (this.#writer) this.#validateWriter();
  this.bytes.set(source.subarray(offset, offset + length), address);   // one bulk copy
  this.written(address, length);return 0;
 },
 copyChunks(source,from,destination,to,length,backward){
  destination.set(source.subarray(from,from+length),to);   // one bulk copy
 }
  };
  this.#guardedMethods=Object.freeze(Object.fromEntries(Object.keys(direct).map(name=>
   [name,this.prototype[name]])));
  for(const [name,value] of Object.entries(direct))
   Object.defineProperty(this.prototype,name,{value,writable:true,configurable:true});
 }
}

for(const name of ['perform','outside'])
 Object.defineProperty(UserMem.prototype,name,{value:null,writable:false,configurable:false});
