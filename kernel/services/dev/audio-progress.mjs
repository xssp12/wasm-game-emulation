// Stable completion snapshots and native stream accounting. No outside dependencies.
const WIDTH=Object.freeze({8:1,16:2,4096:4,16384:4,32768:3});
const word=value=>Number.isInteger(value)&&value>=0&&value<=4294967295;
const before=(lo,hi,otherLo,otherHi)=>hi<otherHi||hi===otherHi&&lo<otherLo;
function remainder(lo,hi,divisor){return ((hi%divisor)*(4294967296%divisor)+lo%divisor)%divisor;}
export class AudioProgressReader {
 constructor(buffer,atomics=Atomics){
  if(!(buffer instanceof SharedArrayBuffer)||buffer.byteLength!==512)throw new TypeError('audio record storage');
  this.words=new Int32Array(buffer);this.atomics=atomics;this.scratch=new Uint32Array(10);
 }
 read(index,out){
  if(!Number.isInteger(index)||index<0||index>=8||!(out instanceof Uint32Array)||out.length<10||out.buffer===this.words.buffer||out.buffer===this.scratch.buffer)return -22;
  const base=index*16,sequence=this.atomics.load(this.words,base);if(sequence&1)return 0;
  const status=this.atomics.load(this.words,base+1);if(status===0)return 0;
  this.scratch[0]=status;for(let at=1;at<10;at++)this.scratch[at]=this.atomics.load(this.words,base+at+1);
  let reserved=0;for(let at=11;at<16;at++)reserved|=this.atomics.load(this.words,base+at);
  if(sequence!==this.atomics.load(this.words,base))return 0;
  if(status<1||status>5||reserved!==0)return -71;
  out.set(this.scratch);return 1;
 }
}
export class AudioProgressState {
 constructor({streamLo,streamHi=0,epochLo,epochHi=0,format=16,channels=2}){
  this.valid=word(streamLo)&&word(streamHi)&&(streamLo!==0||streamHi!==0)&&word(epochLo)&&word(epochHi)&&Number.isInteger(channels)&&channels>=1&&channels<=8&&word(format)&&WIDTH[format]!==undefined;
  this.streamLo=streamLo;this.streamHi=streamHi;this.epochLo=epochLo;this.epochHi=epochHi;this.format=format;this.frameBytes=(WIDTH[format]??0)*channels;
  this.submitted=new Uint32Array(2);this.acknowledged=new Uint32Array(2);this.completed=new Uint32Array(2);
  this.generation=0;this.seen=false;this.interrupted=false;this.failed=false;this.nativeCounters=true;
 }
 setSubmitted(lo,hi){
  if(!this.valid||!word(lo)||!word(hi)||before(lo,hi,this.submitted[0],this.submitted[1]))return -22;
  if(this.failed)return -5;this.submitted[0]=lo;this.submitted[1]=hi;return 0;
 }
 reject(){this.failed=true;return -71;}
 apply(record){
  if(!this.valid||!(record instanceof Uint32Array)||record.length<10)return -22;
  if(record[1]!==this.epochLo||record[2]!==this.epochHi||record[3]!==this.streamLo||record[4]!==this.streamHi)return 0;
  if(this.failed)return -5;
  const status=record[0],al=record[5],ah=record[6],cl=record[7],ch=record[8],generation=record[9];
  if(status<1||status>5)return this.reject();
  const sl=this.submitted[0],sh=this.submitted[1],fresh=!this.seen||generation!==this.generation;
  if(fresh){
   const rest=this.format===32768?0:remainder(sl,sh,this.frameBytes),bl=(sl-rest)>>>0,bh=(sh-(sl<rest?1:0))>>>0;
   if(al!==bl||ah!==bh||cl!==bl||ch!==bh)return this.reject();
  }else if(status!==4){
   if(before(al,ah,this.acknowledged[0],this.acknowledged[1])||before(cl,ch,this.completed[0],this.completed[1])||before(sl,sh,al,ah)||before(al,ah,cl,ch)||this.format!==32768&&remainder(cl,ch,this.frameBytes)!==0)return this.reject();
  }
  this.acknowledged[0]=al;this.acknowledged[1]=ah;this.completed[0]=cl;this.completed[1]=ch;this.generation=generation;this.seen=true;
  this.interrupted=status===5;this.nativeCounters=status!==4;
  if(status===2||status===3){this.failed=true;return -5;}return 1;
 }
 writeStatus(){return !this.valid?-22:this.failed?-5:this.interrupted?-11:0;}
}
