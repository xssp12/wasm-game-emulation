// Per-process interval state; timer heap and signal-delivery ports are injected.
// expired() uses the authoritative sample from the pass; never a worker clock.
export class IntervalTimers {
 constructor({capacity=1024,heap,kind,deliver=()=>{}}={}){
  if(!Number.isInteger(capacity)||capacity<1||capacity>65536||!heap||!Number.isInteger(kind))throw new TypeError('interval configuration');
  this.capacity=capacity;this.heap=heap;this.kind=kind;this.deliver=deliver;
  this.handles=new Float64Array(capacity);this.deadlines=new Float64Array(capacity);
  this.periods=new Float64Array(capacity);this.generations=new Uint32Array(capacity);this.errors=new Int32Array(capacity);
 }
 valid(slot){return Number.isInteger(slot)&&slot>=0&&slot<this.capacity;}
 set(slot,initialNs,periodNs,nowNs){
  if(!this.valid(slot)||!Number.isSafeInteger(initialNs)||initialNs<0||!Number.isSafeInteger(periodNs)||periodNs<0||!Number.isSafeInteger(nowNs)||nowNs<0)return -22;
  if(this.generations[slot]===4294967295)return -75;
  const next=nowNs+initialNs;if(!Number.isSafeInteger(next))return -75;
  const gen=this.generations[slot]+1;
  // Reserve before changing old state: an allocation failure is a full rollback.
  const handle=initialNs?this.heap.add(next,this.kind,slot,gen):0;if(handle<0)return handle;
  if(this.handles[slot])this.heap.cancel(this.handles[slot]);
  this.handles[slot]=handle;this.generations[slot]=gen;this.periods[slot]=periodNs;
  this.deadlines[slot]=initialNs?next:0;this.errors[slot]=0;return 0;
 }
 remaining(slot,nowNs,out){
  if(!this.valid(slot)||!Number.isSafeInteger(nowNs)||nowNs<0||!out||out.length<2)return -22;
  out[0]=this.handles[slot]?Math.max(0,this.deadlines[slot]-nowNs):0;out[1]=this.periods[slot];return 0;
 }
 expired(slot,gen,deadline,nowNs){
  if(!this.valid(slot)||this.generations[slot]!==gen||!this.handles[slot])return false;
  if(!Number.isSafeInteger(nowNs)||nowNs<deadline)return false;
  const period=this.periods[slot],overrun=period?Math.floor((nowNs-deadline)/period):0;
  this.handles[slot]=0;
  if(period){const next=deadline+(overrun+1)*period;
   const handle=Number.isSafeInteger(next)?this.heap.add(next,this.kind,slot,gen):-75;
   if(handle>0){this.handles[slot]=handle;this.deadlines[slot]=next;}else{this.deadlines[slot]=0;this.errors[slot]=handle;}
  }else this.deadlines[slot]=0;
  this.deliver(slot,overrun,deadline);return true;
 }
}
