// Unsigned64 counter as two words; imports the core watch-source interface.
import {WatchSource} from '../../core/watch-index.mjs';
const BASE=4294967296;
const load=(bytes,at)=>(bytes[at]|bytes[at+1]<<8|bytes[at+2]<<16|bytes[at+3]<<24)>>>0;
const store=(bytes,at,value)=>{for(let n=0;n<4;n++)bytes[at+n]=value>>>(8*n);};
export class EventCounter {
 constructor(initial=0,semaphore=false){this.low=initial>>>0;this.high=0;this.semaphore=semaphore;this.source=new WatchSource();this.kind='eventfd';this.seekable=false;}
 read(into){
  if(into.length<8)return -22;if(!this.low&&!this.high)return -11;
  store(into,0,this.semaphore?1:this.low);store(into,4,this.semaphore?0:this.high);
  if(this.semaphore){if(this.low)this.low--;else{this.high--;this.low=BASE-1;}}else{this.low=0;this.high=0;}
  // Reads make write space; a remaining semaphore count is not a new IN edge.
  this.source.change(4);return 8;
 }
 write(from){
  if(from.length<8)return -22;const lo=load(from,0),hi=load(from,4);if(lo===BASE-1&&hi===BASE-1)return -22;
  const sum=this.low+lo,low=sum>>>0,high=this.high+hi+Number(sum>=BASE);if(high>=BASE||high===BASE-1&&low===BASE-1)return -11;
  // Writes publish readable data, not a new writable edge.
  this.low=low;this.high=high;this.source.change(1);return 8;
 }
 pollMask(){return 4|((this.low||this.high)?1:0);}
 stat(){return {kind:'eventfd',mode:384,size:0,nlink:1,ino:0,dev:2049,rdev:0,mtime:[0,0]};}
 release(){this.source.change(1|4|16);}
}
