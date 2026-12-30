// a null coordinator takes the original direct path before allocating a callback.
// Descriptor-driven architectural state. Canonical flag access is a supplied port.
import {fromNumber,toSigned} from '../abi/int64.mjs';
import {sharedWorkPort} from './shared-work-port.mjs';
const ARGUMENTS=Object.freeze([7,6,2,10,8,9]);
export class CpuState {
 constructor({memory,guestMemory=memory,threadBlock,descriptor,flags,sharedWork=null}={}){
  if(sharedWork!==null)Object.defineProperty(this,'perform',{
   value:sharedWorkPort(sharedWork),writable:true,configurable:true,enumerable:true});
  this.mem=memory;this.guest=guestMemory;this.tb=threadBlock;    // `mem` is the kernel handle (the CPU block is a kernel record); `guest` admits guest memory only (a frame address and a sigreturn frame are guest-chosen)
  this.descriptor=descriptor;this.cfg=descriptor.cpuState;
  this.base=threadBlock+this.cfg.ctx;this.flags=flags;this.pair=[0,0];
  if(!memory.range(this.base,this.cfg.size))throw new RangeError('CPU state bounds');
  this.view=memory.view;
  // Default instances use the prior small methods; guarded instances keep the unit-aware bodies.
  if(sharedWork!==null)for(const name of Object.keys(GUARDED_CPU))this[name]=GUARDED_CPU[name];
 }
 reg(index,out=this.pair){
  if(!Number.isInteger(index)||index<0||index>15)return -22;
  const p=this.base+this.cfg.gregs+index*8;
  if (this.perform) return this.perform(()=>{
   out[0]=this.view.getUint32(p,true);out[1]=this.view.getUint32(p+4,true);return 0;
  });
   out[0]=this.view.getUint32(p,true);out[1]=this.view.getUint32(p+4,true);return 0;
 }
 setReg(index,lo,hi=0){
  if(!Number.isInteger(index)||index<0||index>15)return -22;
  const p=this.base+this.cfg.gregs+index*8;
  if (this.perform) return this.perform(()=>{
   this.view.setUint32(p,lo,true);this.view.setUint32(p+4,hi,true);return 0;
  });
   this.view.setUint32(p,lo,true);this.view.setUint32(p+4,hi,true);return 0;
 }
 number(index,signed=false){
  this.reg(index,this.pair);return signed?toSigned(...this.pair):this.pair[1]*4294967296+this.pair[0];
 }
 setNumber(index,value){
  const status=fromNumber(value,this.pair);return status<0?status:this.setReg(index,this.pair[0],this.pair[1]);
 }
 rip(out=this.pair){
  if (this.perform) return this.perform(()=>{
   out[0]=this.view.getUint32(this.base+this.cfg.rip,true);
   out[1]=this.view.getUint32(this.base+this.cfg.rip+4,true);return 0;
  });
   out[0]=this.view.getUint32(this.base+this.cfg.rip,true);
   out[1]=this.view.getUint32(this.base+this.cfg.rip+4,true);return 0;
 }
 setRip(lo,hi=0){
  if (this.perform) return this.perform(()=>{
   this.view.setUint32(this.base+this.cfg.rip,lo,true);
   this.view.setUint32(this.base+this.cfg.rip+4,hi,true);
  });
   this.view.setUint32(this.base+this.cfg.rip,lo,true);
   this.view.setUint32(this.base+this.cfg.rip+4,hi,true);
 }
 readBase(kind,out=this.pair){
  if(kind!=='fsBase'&&kind!=='gsBase')return -22;
  // These are original architectural fields from the validated CPU descriptor.
  const at=this.base+this.cfg[kind];
  if (this.perform) return this.perform(()=>{
   out[0]=this.view.getUint32(at,true);out[1]=this.view.getUint32(at+4,true);return 0;
  });
   out[0]=this.view.getUint32(at,true);out[1]=this.view.getUint32(at+4,true);return 0;
 }
 writeBase(kind,lo,hi){
  if(kind!=='fsBase'&&kind!=='gsBase')return -22;
  const at=this.base+this.cfg[kind];
  if (this.perform) return this.perform(()=>{
   this.view.setUint32(at,lo,true);this.view.setUint32(at+4,hi,true);return 0;
  });
   this.view.setUint32(at,lo,true);this.view.setUint32(at+4,hi,true);return 0;
 }
 rflags(){return (this.perform ?
   this.perform(()=>(this.flags.rflagsOf(this)&3285)|514) :
   (this.flags.rflagsOf(this)&3285)|514);}
 setRflags(value){return (this.perform ?
   this.perform(()=>this.flags.setRflags(this,(value&3285)|514)) :
   this.flags.setRflags(this,(value&3285)|514));}
 beginSyscall(number,args,arity=6){
  const regs=ARGUMENTS;this.setNumber(0,number);
  for(let n=0;n<arity;n++)this.setReg(regs[n],args[n*2],args[n*2+1]);
  this.rip();this.setReg(1,(this.pair[0]+2)>>>0,this.pair[1]+Number(this.pair[0]>=4294967294));
  this.setReg(11,this.rflags(),0);
 }
 // 32-bit code: the instruction pointer already stands behind the call, and no other register changes
 get mode32(){return this.view.getUint16(this.base+962,true)===0x23;}
 complete(result){if(this.mode32){this.setReg(0,result>>>0,0);return;}this.setNumber(0,result);this.reg(1);this.setRip(this.pair[0],this.pair[1]);}
 readCall(out){
  if(!out||out.length!==12)return -22;
  if (this.perform) return this.perform(()=>{
   for(let n=0;n<6;n++){
    this.reg(ARGUMENTS[n]);out[n*2]=this.pair[0];out[n*2+1]=this.pair[1];
   }
   this.reg(0);return this.pair[1]?NaN:this.pair[0];
  });
   for(let n=0;n<6;n++){
    this.reg(ARGUMENTS[n]);out[n*2]=this.pair[0];out[n*2+1]=this.pair[1];
   }
   this.reg(0);return this.pair[1]?NaN:this.pair[0];
 }
 writeResult(lo,hi){return this.setReg(0,lo,hi);}
}
const DIRECT_CPU=Object.freeze({
reg:function(index,out=this.pair){if(!Number.isInteger(index)||index<0||index>15)return -22;
 const p=this.base+this.cfg.gregs+index*8;
 out[0]=this.view.getUint32(p,true);
 out[1]=this.view.getUint32(p+4,true);
 return 0;},
setReg:function(index,lo,hi=0){if(!Number.isInteger(index)||index<0||index>15)return -22;
 const p=this.base+this.cfg.gregs+index*8;
 this.view.setUint32(p,lo,true);
 this.view.setUint32(p+4,hi,true);
 return 0;},
rip:function(out=this.pair){out[0]=this.view.getUint32(this.base+this.cfg.rip,true);
 out[1]=this.view.getUint32(this.base+this.cfg.rip+4,true);
 return 0;},
setRip:function(lo,hi=0){this.view.setUint32(this.base+this.cfg.rip,lo,true);
 this.view.setUint32(this.base+this.cfg.rip+4,hi,true);},
readBase:function(kind,out=this.pair){
  if(kind!=='fsBase'&&kind!=='gsBase')return -22;
  // These are original architectural fields from the validated CPU descriptor.
  const at=this.base+this.cfg[kind];
  out[0]=this.view.getUint32(at,true);out[1]=this.view.getUint32(at+4,true);return 0;
 },
writeBase:function(kind,lo,hi){
  if(kind!=='fsBase'&&kind!=='gsBase')return -22;
  const at=this.base+this.cfg[kind];
  this.view.setUint32(at,lo,true);this.view.setUint32(at+4,hi,true);return 0;
 },
rflags:function(){return (this.flags.rflagsOf(this)&3285)|514;},
setRflags:function(value){return this.flags.setRflags(this,(value&3285)|514);},
readCall:function(out){if(!out||out.length!==12)return -22;for(let n=0;n<6;n++){this.reg(ARGUMENTS[n]);
 out[n*2]=this.pair[0];
 out[n*2+1]=this.pair[1];}this.reg(0);
 return this.pair[1]?NaN:this.pair[0];}
});

// Default dispatch retains shared prototype methods; only guarded instances override them.
const GUARDED_CPU=Object.freeze(Object.fromEntries(Object.keys(DIRECT_CPU).map(name=>
 [name,CpuState.prototype[name]])));
for(const [name,value] of Object.entries(DIRECT_CPU))
 Object.defineProperty(CpuState.prototype,name,{value,writable:true,configurable:true});

Object.defineProperty(CpuState.prototype,'perform',{value:null,writable:false,configurable:false});
