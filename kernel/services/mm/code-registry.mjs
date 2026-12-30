// Copies and image attribution for the translator seam. No translator implementation.
export class CodeRegistry {
 #storeRows = Object.freeze([]);
 storeRanges() {return this.#storeRows;}
 #storeSnapshot() {
  // Only original registration/retirement publishes code spans; public ranges are never an admission input.
  this.#storeRows = Object.freeze(this.ranges.map(row => Object.freeze({
   owner: row.owner, start: row.start, end: row.end
  })));
 }
 constructor({space=0,port={},win64=[]}={}){this.space=space;this.port=port;this.win64=new Set(win64.map(name=>name.toLowerCase()));this.images=[];this.ranges=[];this.metadata=[];this.generation=0;}
 hint(owner,start,end){return this.images.find(image=>image.owner===owner&&image.start<=start&&image.end>=end)?.hint??0;}
 identifyPe(owner,base,bytes,name){
  if(bytes.length<64||bytes[0]!==77||bytes[1]!==90)return -8;const {buffer,byteOffset,byteLength}=bytes,v=new DataView(buffer,byteOffset,byteLength),at=v.getUint32(60,true);
  if(at>bytes.length-24||v.getUint32(at,true)!==17744)return -8;const optional=at+24,size=v.getUint16(at+20,true);if(size<112||optional+size>bytes.length||v.getUint16(optional,true)!==523)return -8;
  const length=v.getUint32(optional+56,true);if(!length||base+length>4294967296)return -8;
  const image={owner,start:base,end:base+length,hint:this.win64.has(name.split('/').at(-1).toLowerCase())?1:0};
  this.images=this.images.filter(old=>old.owner!==owner||old.start!==base);this.images.push(image);const count=v.getUint32(optional+108,true);
  if(count>3&&size>=144){const rva=v.getUint32(optional+136,true),n=v.getUint32(optional+140,true);image.exception={start:base+rva,length:n};}
  return 0;
 }
 map(owner,start,bytes,record={}){
  const end = start + bytes.length, hint = this.hint(owner, start, end), copy = new Uint8Array(bytes);
  const status = typeof this.port.mapCode === 'function' ?
   this.port.mapCode(this.space, start, bytes.length, hint, copy.slice()) : 0;
  if (!Number.isInteger(status) || status > 0) return -5;
  if (status < 0) return status;
  const replaced = this.ranges.some(row => row.owner === owner && row.start < end && row.end > start);
  if (replaced) this.metadata = this.outsideOwner(owner, start, end);
  this.removeRanges(owner, start, end);
  this.ranges.push({owner, start, end, hint, bytes: copy});
  this.ranges.sort((a, b) => a.start - b.start || a.owner - b.owner);
  this.generation++;
  this.#storeSnapshot();
  return 0;
 }
 removeRanges(owner,start,end){const next=[];for(const r of this.ranges){if(r.owner!==owner||r.start>=end||r.end<=start){next.push(r);continue;}if(r.start<start)next.push({...r,end:start,bytes:r.bytes.slice(0,start-r.start)});if(r.end>end)next.push({...r,start:end,bytes:r.bytes.slice(end-r.start)});}this.ranges=next;}
 outsideOwner(owner,start,end){return this.metadata.filter(meta=>meta.owner!==owner||meta.imageBase>=end||meta.imageBase+meta.imageSize<=start);}
 unmap(owner, start, length) {
  const end = start + length;
  const result = typeof this.port.unmapCode === 'function' ?
   this.port.unmapCode(this.space, start, length) : 0;
  if (!Number.isInteger(result) || result > 0) return -5;
  if (result < 0) return result;
  this.removeRanges(owner, start, end);
  this.metadata = this.outsideOwner(owner, start, end);
  this.generation++;
  this.#storeSnapshot();
  return 0;
 }
 retireMetadata(owner,start,length){
  if(!this.metadata.length)return 0;const end=start+length,next=this.outsideOwner(owner,start,end);if(next.length===this.metadata.length)return 0;
  const result=typeof this.port.unmapCode==='function'?this.port.unmapCode(this.space,start,length):0;if(typeof result!=='number'||result>0)return -5;if(!Number.isInteger(result))return -5;if(result<0)return result;this.metadata=next;return 0;
 }
 mapMeta(owner,kind,base,bytes,imageBase,imageSize){
  if(typeof this.port.mapMeta!=='function')return -95;
  if(!(bytes instanceof Uint8Array)||!Number.isSafeInteger(base)||base>=4294967296||!Number.isSafeInteger(imageBase)||!Number.isSafeInteger(imageSize)||imageBase<0||imageSize<=0||imageBase+imageSize>4294967296||base<imageBase||base+bytes.length>imageBase+imageSize)return -22;
  const start=base,end=base+bytes.length,copy=new Uint8Array(bytes),status=this.port.mapMeta(this.space,kind,base,copy.slice(),imageBase,imageSize);
  if(typeof status!=='number'||status>0)return -5;if(!Number.isInteger(status))return -5;if(status<0)return status;
  const index=this.metadata.findIndex(meta=>meta.kind===kind&&meta.base===base),record={owner,kind,base,bytes:copy,start,end,imageBase,imageSize};
  if(index<0)this.metadata.push(record);else this.metadata[index]=record;return 0;
 }
 notifyWrite(start,end,memory){
  for(const r of this.ranges){const lo=Math.max(start,r.start),hi=Math.min(end,r.end);if(hi<=lo)continue;r.bytes.set(memory.subarray(lo,hi),lo-r.start);this.generation++;this.port.notifyWrite?.(lo,hi);this.port.patchCode?.(this.space,lo,memory.slice(lo,hi));}
 }
 replay(port=this.port){
  for(const r of this.ranges){const result=typeof port.mapCode==='function'?port.mapCode(this.space,r.start,r.end-r.start,r.hint,r.bytes.slice()):0;if(typeof result!=='number'||result>0)return -5;if(!Number.isInteger(result))return -5;if(result<0)return result;}
  for(const m of this.metadata){const result=typeof port.mapMeta==='function'?port.mapMeta(this.space,m.kind,m.base,m.bytes.slice(),m.imageBase,m.imageSize):-95;if(typeof result!=='number'||result>0)return -5;if(!Number.isInteger(result))return -5;if(result<0)return result;}return 0;
 }
 copyOwner(source,owner,nextOwner,memoryBytes=null){
  this.images = source.images.filter(row => row.owner === owner).map(row => ({...row, owner: nextOwner,
   exception: row.exception ? {...row.exception} : undefined}));
  this.ranges = source.ranges.filter(row => row.owner === owner).map(row => ({...row, owner: nextOwner,
   bytes: memoryBytes ? memoryBytes.slice(row.start, row.end) : new Uint8Array(row.bytes)}));
  this.metadata = source.metadata.filter(row => row.owner === owner).map(row => ({...row,
   owner: nextOwner, bytes: new Uint8Array(row.bytes)}));
  const result = this.replay();
  this.#storeSnapshot();
  return result;
 }
 dispose() {
  if (this.closed) return;
  this.closed = true;
  this.ranges.length = 0;
  this.images.length = 0;
  this.metadata.length = 0;
  this.#storeSnapshot();
  this.port.dropSpace?.(this.space);
 }
}
