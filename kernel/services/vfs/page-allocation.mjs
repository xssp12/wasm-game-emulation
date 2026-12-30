// Allocated page intervals; sparse reservation does not allocate file-byte buffers.
export class PageAllocation {
 constructor(){this.ranges=[];this.size=0;}
 valid(start,end){return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>=start;}
 replace(ranges){this.ranges=ranges;this.size=ranges.reduce((sum,r)=>sum+r[1]-r[0],0);}
 add(start,end){
  if(!this.valid(start,end))return -22;if(start===end)return 0;
  for(const r of this.ranges)if(r[0]<=start&&r[1]>=end)return 0;
  const next=[];let placed=false;
  for(const r of this.ranges){
   if(r[1]<start)next.push(r);
   else if(r[0]>end){if(!placed){next.push([start,end]);placed=true;}next.push(r);}
   else{start=Math.min(start,r[0]);end=Math.max(end,r[1]);}
  }
  if(!placed)next.push([start,end]);this.replace(next);return 0;
 }
 cut(start,end){
  if(!this.valid(start,end))return -22;if(start===end)return 0;
  const next=[];
  for(const r of this.ranges){
   if(r[1]<=start||r[0]>=end)next.push(r);
   else{if(r[0]<start)next.push([r[0],start]);if(r[1]>end)next.push([end,r[1]]);}
  }
  this.replace(next);return 0;
 }
 trim(end){return this.cut(end,Number.MAX_SAFE_INTEGER);}
}
