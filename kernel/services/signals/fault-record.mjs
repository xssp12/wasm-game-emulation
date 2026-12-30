// Reads the fault record. Task/run ownership is checked before touching shared bytes.
const READING=0x40000000,MASK=0x3fffffff;
const failure=field=>({ok:false,code:'FAULT_RECORD_PROTOCOL',errno:71,field});
export class FaultRecordPort {
 constructor({descriptor,owns,exportRecord=(task,record)=>{task.faultRecord=record;},atomics=Atomics}){
  this.descriptor=descriptor;this.owns=owns;this.exportRecord=exportRecord;this.atomics=atomics;this.sequences=new WeakMap();
 }
 read(task){
  const record=this.readRecordV1(task);
  if(!record||record.ok===false)return record;
  return {signal:record.signal,lo:record.lo,hi:record.hi,code:record.code};
 }
 readRecordV1(task){
  if(!task||task.dead||!this.owns(task))return null;
  const cell=this.descriptor?.cells?.faultRecord;if(cell===undefined)return null;
  const offset=typeof cell==='number'?cell:cell?.offset;
  if(!Number.isInteger(offset)||offset<0||offset%4||offset>this.descriptor.threadBlock.size-32||typeof cell==='object'&&cell.size!==32)return failure('cell');
  const at=task.tb+offset,mem=task.kmem;if(!mem.range(at,32))return failure('bounds');
  const a=this.atomics,words=mem.words,index=at/4,sequence=a.load(words,index)>>>0;
  if(!sequence||(sequence&~MASK)!==0)return null;
  if((a.compareExchange(words,index,sequence,READING|sequence)>>>0)!==sequence)return null;
  const view=mem.view,packed=view.getUint32(at+4,true),signal=packed&255,vector=(packed>>>8)&255;
  const record={signal,vector,code:view.getInt32(at+8,true),error:view.getUint32(at+12,true),
   lo:view.getUint32(at+16,true),hi:view.getUint32(at+20,true),ripLo:view.getUint32(at+24,true),ripHi:view.getUint32(at+28,true)};
  if((packed>>>16)!==1)return failure('version');
  if(signal<1||signal>64)return failure('signal');
  if(vector>31&&vector!==255)return failure('vector');
  if(sequence<=(this.sequences.get(task)??0))return failure('sequence');
  this.sequences.set(task,sequence);
  // Keep the exact consumed fields private from mutable export callbacks and task metadata.
  const consumed=Object.freeze({...record});
  this.exportRecord(task,record); // Kernel-owned semantic copy exists before EMPTY.
  a.store(words,index,0);
  return consumed;
 }
}
