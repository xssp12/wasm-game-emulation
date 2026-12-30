// Reuse only after the worker-write quarantine, with exact maximum-size identity.
export class MemoryPool {
 constructor({nowNs,create=(initial,maximum)=>new WebAssembly.Memory({shared:true,maximum,initial}),capacity=4}={}){
  this.now=nowNs;this.create=create;this.capacity=capacity;this.entries=[];
 }
 give(memory,zero,maxPages){
  if(this.entries.some(entry=>entry.memory===memory))return -16;
  this.entries.push({memory,zero,maxPages,readyAt:this.now()+1500000000});
  while(this.entries.length>this.capacity)this.entries.shift();return 0;
 }
 take(maxPages,minPages){
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>65536||!Number.isInteger(minPages)||minPages<0||minPages>maxPages)return -22;
  const now=this.now();let index=this.entries.findIndex(candidate=>candidate.readyAt<=now&&candidate.maxPages===maxPages);
  if(index>=0){const entry=this.entries[index];try{const pages=entry.memory.buffer.byteLength/65536;
    if(pages<minPages)entry.memory.grow(minPages-pages);
   }catch{return -12;}this.entries.splice(index,1);return entry;}
  try{return {memory:this.create(minPages,maxPages),zero:null,maxPages};}catch{return -12;}
 }
}
