// Nonzero-byte candidates, not resident pages. Caller supplies the byte-clearing port.
export class ZeroMap {
 constructor(capacity=32){
  this.starts=new Float64Array(capacity);this.ends=new Float64Array(capacity);this.size=0;
  this.dirtyBytes=0;this.peak=0;this.chunks=new Uint32Array(2048);this.chunksTouched=0;
 }
 reserve(count){
  if(count<=this.starts.length)return 0;
  try{const length=Math.max(count,this.starts.length*2),a=new Float64Array(length),b=new Float64Array(length);
   a.set(this.starts);b.set(this.ends);this.starts=a;this.ends=b;return 0;}catch{return -12;}
 }
 valid(start,end){return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>=start&&end<=4294967296;}
 prepareMark(start,end){
  if(!this.valid(start,end))return -22;if(start===end)return 0;
  let first=0;while(first<this.size&&this.ends[first]<start)first++;
  if(first<this.size&&this.starts[first]<=start&&this.ends[first]>=end)return 0;
  let last=first,hi=end;while(last<this.size&&this.starts[last]<=hi){hi=Math.max(hi,this.ends[last]);last++;}
  return this.reserve(this.size-(last-first)+1);
 }
 mark(start,end){
  if(!this.valid(start,end))return -22;if(start===end)return 0;
  let first=0;while(first<this.size&&this.ends[first]<start)first++;
  if(first<this.size&&this.starts[first]<=start&&this.ends[first]>=end)return 0;
  let last=first,lo=start,hi=end,removed=0;
  while(last<this.size&&this.starts[last]<=hi){lo=Math.min(lo,this.starts[last]);hi=Math.max(hi,this.ends[last]);removed+=this.ends[last]-this.starts[last];last++;}
  const status=this.reserve(this.size-(last-first)+1);if(status<0)return status;
  const delta=1-(last-first);this.starts.copyWithin(first+1,last,this.size);this.ends.copyWithin(first+1,last,this.size);
  this.starts[first]=lo;this.ends[first]=hi;this.size+=delta;this.dirtyBytes+=hi-lo-removed;this.peak=Math.max(this.peak,this.dirtyBytes);
  for(let chunk=Math.floor(start/65536);chunk<Math.ceil(end/65536);chunk++){
   const index=chunk>>>5,bit=1<<(chunk&31);if(!(this.chunks[index]&bit)){this.chunks[index]|=bit;this.chunksTouched++;}}
  return 0;
 }
 clear(start,end,clearRange){
  if(!this.valid(start,end))return -22;
  const room=this.reserve(this.size+1);if(room<0)return room;let cleared=0;
  for(let index=0;index<this.size;){const lo=Math.max(start,this.starts[index]),hi=Math.min(end,this.ends[index]);
   if(hi<=lo){index++;continue;}const status=clearRange(lo,hi);if(status<0)return status;
   const a=this.starts[index],b=this.ends[index];cleared+=hi-lo;this.dirtyBytes-=hi-lo;
   if(lo===a&&hi===b){this.starts.copyWithin(index,index+1,this.size);this.ends.copyWithin(index,index+1,this.size);this.size--;}
   else if(lo===a){this.starts[index]=hi;index++;}
   else if(hi===b){this.ends[index]=lo;index++;}
   else{this.starts.copyWithin(index+2,index+1,this.size);this.ends.copyWithin(index+2,index+1,this.size);
    this.starts[index+1]=hi;this.ends[index+1]=b;this.ends[index]=lo;this.size++;index+=2;}
  }
  return cleared;
 }
 copyInto(source,destination){
  for(let index=0;index<this.size;index++){const lo=this.starts[index],hi=this.ends[index];destination.set(source.subarray(lo,hi),lo);}
 }
 snapshot(){const out=[];for(let index=0;index<this.size;index++)out.push([this.starts[index],this.ends[index]]);return out;}
}
