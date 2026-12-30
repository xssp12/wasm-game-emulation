// Kernel-private page state. No guest or worker creation descriptor exposes it.
const PAGE=4096,MAPPED=8,WATCH=16,DIRTY=32,PERMISSION=15;
export class PermissionPages {
 constructor(maxBytes,extent,allocate=bytes=>new SharedArrayBuffer(bytes)){
  this.maxBytes=maxBytes;this.extent=0;this.words=null;this.status=0;this.updates=0;this.bytes=0;
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>4294967296||maxBytes%PAGE){this.status=-22;return;}
  try{
   const buffer=allocate(maxBytes/PAGE*4);
   if(!(buffer instanceof SharedArrayBuffer)||buffer.byteLength!==maxBytes/PAGE*4){this.status=-12;return;}
   this.words=new Int32Array(buffer);
  }catch{this.status=-12;return;}
  this.status=this.refresh(extent);
 }
 refresh(extent){
  if(this.status<0)return this.status;
  if(!Number.isSafeInteger(extent)||extent<this.extent||extent>this.maxBytes)return -22;
  this.extent=extent;return 0;
 }
 validPage(page){return Number.isInteger(page)&&page>=0&&page<Math.ceil(this.extent/PAGE);}
 peek(address){
  if(this.status<0)return this.status;
  if(!Number.isSafeInteger(address)||address<0||address>=this.extent)return -14;
  return Atomics.load(this.words,Math.floor(address/PAGE));
 }
 setPage(page,prot,mapped){
  if(this.status<0)return this.status;
  if(!Number.isInteger(page)||page<0||!Number.isInteger(prot)||prot<0||prot>7||typeof mapped!=='boolean')return -22;
  if(!this.validPage(page))return -14;
  const bits=prot|(mapped?MAPPED:0);
  for(;;){
   const previous=Atomics.load(this.words,page),next=(previous&~PERMISSION)|bits;
   if(next===previous)return 0;
   if(Atomics.compareExchange(this.words,page,previous,next)===previous){this.updates++;this.bytes+=4;return 0;}
  }
 }
 watch(page,enabled){
  if(this.status<0)return this.status;
  if(!this.validPage(page))return -14;if(typeof enabled!=='boolean')return -22;
  for(;;){
   const previous=Atomics.load(this.words,page),next=enabled?previous|WATCH:previous&~(WATCH|DIRTY);
   if(next===previous||Atomics.compareExchange(this.words,page,previous,next)===previous)return 0;
  }
 }
 markDirty(page){
  if(this.status<0)return this.status;
  if(!this.validPage(page))return -14;
  for(;;){
   const previous=Atomics.load(this.words,page);
   if(!(previous&WATCH)||previous&DIRTY)return 0;
   if(Atomics.compareExchange(this.words,page,previous,previous|DIRTY)===previous)return 0;
  }
 }
 takeDirty(page){
  if(this.status<0)return this.status;
  if(!this.validPage(page))return -14;
  // Each page has its own atomic observation/reset point; no multi-page snapshot is promised.
  return (Atomics.and(this.words,page,~DIRTY)&DIRTY)?1:0;
 }
}
