// Intrusive watches. The ready port only enqueues; it never runs a handler inline.
export class WatchSource {
 constructor(){this.watchHead=-1;this.index=null;this.listeners=[];}
 change(mask){this.index?.notify(this,mask);for(let n=0;n<this.listeners.length;){const callback=this.listeners[n];callback(mask);if(this.listeners[n]===callback)n++;}}
 listen(callback){this.listeners.push(callback);return callback;}
 unlisten(callback){const at=this.listeners.indexOf(callback);if(at>=0)this.listeners.splice(at,1);}
}
export class WatchIndex {
 constructor({capacity=131072,tasks=1024,ready}={}){
  this.capacity=capacity;this.ready=ready;this.free=new Int32Array(capacity);this.freeCount=capacity;
  this.source=new Array(capacity).fill(null);this.held=new Array(capacity).fill(null);this.task=new Uint32Array(capacity);this.mask=new Uint32Array(capacity);
  this.next=new Int32Array(capacity);this.prev=new Int32Array(capacity);this.taskNext=new Int32Array(capacity);this.taskPrev=new Int32Array(capacity);
  this.head=new Int32Array(tasks).fill(-1);this.seen=new Uint32Array(tasks);this.epoch=0;this.live=0;
  for(let n=0;n<capacity;n++)this.free[n]=capacity-n-1;
 }
 add(task,source,mask,held=null){
  if(!Number.isInteger(task)||task<0||task>=this.head.length||!source||source.index&&source.index!==this)return -22;
  if(!this.freeCount)return -12;if(held){const status=held.retain();if(status<0)return status;}
  const at=this.free[--this.freeCount];this.source[at]=source;this.held[at]=held;this.task[at]=task;this.mask[at]=mask;
  this.prev[at]=-1;this.next[at]=source.watchHead;if(source.watchHead>=0)this.prev[source.watchHead]=at;source.watchHead=at;source.index=this;
  this.taskPrev[at]=-1;this.taskNext[at]=this.head[task];if(this.head[task]>=0)this.taskPrev[this.head[task]]=at;this.head[task]=at;this.live++;return at;
 }
 remove(at){
  const source=this.source[at];if(!source)return false;const previous=this.prev[at],next=this.next[at],task=this.task[at];
  if(previous<0)source.watchHead=next;else this.next[previous]=next;if(next>=0)this.prev[next]=previous;
  const tp=this.taskPrev[at],tn=this.taskNext[at];if(tp<0)this.head[task]=tn;else this.taskNext[tp]=tn;if(tn>=0)this.taskPrev[tn]=tp;
  const held=this.held[at];this.source[at]=null;this.held[at]=null;this.free[this.freeCount++]=at;this.live--;if(source.watchHead<0)source.index=null;held?.release();return true;
 }
 cancel(task){while(this.head[task]>=0)this.remove(this.head[task]);}
 notify(source,mask){
  this.epoch=(this.epoch+1)>>>0;if(!this.epoch){this.seen.fill(0);this.epoch=1;}const epoch=this.epoch;
  for(let at=source.watchHead;at>=0;at=this.next[at])if((this.mask[at]&mask)&&this.seen[this.task[at]]!==epoch){this.seen[this.task[at]]=epoch;this.ready(this.task[at]);}
 }
}
