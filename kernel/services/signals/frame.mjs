// Linux x86-64 frame fields; architectural access through CpuState.
import {kernelToFrame,frameToKernel} from '../mm/frame-memory.mjs';   // guest accesses through fmem (frame-memory.mjs)
const REGISTERS=Object.freeze([8,9,10,11,12,13,14,15,7,6,5,3,2,0,1,4]);
// All three #DE captures pack CS/GS/FS/SS into four u16 fields, including SS in the high word.
const DE_FRAME_V2=Object.freeze({signal:8,code:1,trap:0,error:0,resumeFlag:true,
 segmentLow:51,segmentHigh:2818048});
// Six fresh MOVAPS alignment faults use the same default-long-mode packed segment fields.
const GP_FRAME_V2=Object.freeze({signal:11,code:128,trap:13,error:0,resumeFlag:true,
 segmentLow:51,segmentHigh:2818048});
function nativeFramePolicyV2(info) {
 const fields=['signal','code','trap','error','resumeFlag'];
 if(fields.every(name=>info[name]===DE_FRAME_V2[name]))return DE_FRAME_V2;
 if((info.addressLo??info.address??0)!==0||(info.addressHi??0)!==0)return null;
 return fields.every(name=>info[name]===GP_FRAME_V2[name])?GP_FRAME_V2:null;
}
export class SignalFrame {
 constructor(){this.pair=[0,0];this.mask=[0,0];this.uc=0;this.info=0;this.fp=0;this.frame=0;this.restored=false;this.fpBytes=512;}
 // a subclass with an XSAVE area writes it after the legacy image and resets its state at handler entry (fpBytes is the FP state's size)
 saveExtended(){}
 resetExtended(){}
 write64(mem,at,low,high=0){mem.view.setUint32(at,low,true);mem.view.setUint32(at+4,high,true);}
 build(cpu,{handler,restorer,flags,mask},info,{alternate={sp:0,size:0,flags:2},blocked=[0,0],deliveryMask=blocked,result=0,number=0,restart=false,fault=false,preserveCpu=false}={}){
  const v2Fault=fault&&info.faultRecordVersion===2;
  // V2 carries an explicit native fault-class policy; no implicit RF/vector/error default is admitted.
  if(v2Fault&&(typeof info.resumeFlag!=='boolean'||![info.error,info.trap].every(value=>
   Number.isInteger(value)&&value>=0&&value<=0xffffffff)))return -22;
  const nativePolicy=v2Fault?nativeFramePolicyV2(info):null;
  // An unqualified fault class must not inherit a fabricated native frame-value policy.
  if(v2Fault&&!nativePolicy)return -95;
  const faultAddress=info.signal===11||fault&&info.signal===8||fault&&info.signal===4&&info.trap===6||fault&&info.signal===5&&(info.trap===3||info.trap===1)||v2Fault;   // SIGTRAP too   // SIGILL (#UD) carries si_addr, err and trapno
  const kmem=cpu.mem,mem=cpu.fmem??kmem,oldSp=cpu.number(4);let top=oldSp-128;
  if(flags&0x08000000&&!(alternate.flags&2)&&!(oldSp>=alternate.sp&&oldSp<alternate.sp+alternate.size))top=alternate.sp+alternate.size;
  const fp=Math.floor((top-this.fpBytes)/64)*64,si=Math.floor((fp-128)/16)*16,uc=Math.floor((si-936)/16)*16,frame=uc-8;
  if(!mem.range(frame,top-frame))return -14;const guest=cpu.guest??mem,prepared=guest.prepareWrite(frame,top-frame);if(prepared<0)return prepared;   // WRITE admission by the guest-pointer handle and the prepare hook before the first store
  mem.bytes.fill(0,frame,top);mem.view.setUint16(fp,895,true);
  mem.putU32(fp+24,kmem.u32(cpu.base+cpu.cfg.mxcsr));mem.putU32(fp+28,65535);kernelToFrame(cpu,cpu.base+cpu.cfg.xmm,fp+160,256);this.saveExtended(cpu,fp,uc);
  mem.putU32(si,info.signal);mem.putU32(si+8,info.code??0);
  if(faultAddress)this.write64(mem,si+16,info.addressLo??info.address??0,info.addressHi??0);
  else{mem.putU32(si+16,info.sender??0);mem.putU32(si+20,info.uid??1000);}
  this.write64(mem,uc+16,alternate.sp,Math.floor(alternate.sp/4294967296));mem.putU32(uc+24,alternate.flags);this.write64(mem,uc+32,alternate.size,Math.floor(alternate.size/4294967296));
  for(let n=0;n<16;n++){cpu.reg(REGISTERS[n],this.pair);this.write64(mem,uc+40+n*8,this.pair[0],this.pair[1]);}
  cpu.rip(this.pair);if(!fault&&!preserveCpu){cpu.reg(1,this.pair);if(restart){if(this.pair[0]<2)this.pair[1]=(this.pair[1]-1)>>>0;this.pair[0]=(this.pair[0]-2)>>>0;}}
  this.write64(mem,uc+40+16*8,this.pair[0],this.pair[1]);
  this.write64(mem,uc+40+17*8,cpu.rflags()|(fault&&faultAddress&&(info.resumeFlag??true)?65536:0));
  if(v2Fault)this.write64(mem,uc+40+18*8,nativePolicy.segmentLow,nativePolicy.segmentHigh);
  else this.write64(mem,uc+40+18*8,51,fault?2818048:0);   // a fault frame (SIGSEGV, SIGILL) packs SS above CS as Linux does (seen: 0x2b000000000033)
  if(!fault&&!preserveCpu){const high=Math.floor((restart?number:result)/4294967296),low=((restart?number:result)-high*4294967296)>>>0;this.write64(mem,uc+40+13*8,low,high>>>0);}
  if(faultAddress){
   this.write64(mem,uc+40+19*8,info.error??(info.mapped?21:20));
   this.write64(mem,uc+40+20*8,info.trap??14);
   // #DE has no page-fault CR2 provenance; retain the zero-filled slot used by the native reference.
   if(info.signal===11)this.write64(mem,uc+40+22*8,info.addressLo??info.address??0,info.addressHi??0);
   else if(info.signal===4&&info.trap===6||info.signal===5)this.write64(mem,uc+40+22*8,info.cr2Lo??0,info.cr2Hi??0);   // SIGTRAP as SIGILL   // SIGILL: the thread's last page-fault address
  }
  this.write64(mem,uc+40+23*8,fp>>>0,Math.floor(fp/4294967296));this.write64(mem,uc+296,blocked[0],blocked[1]);
  kmem.putU32(cpu.base+cpu.cfg.mxcsr,8064);kmem.bytes.fill(0,cpu.base+cpu.cfg.xmm,cpu.base+cpu.cfg.xmm+256);this.resetExtended(cpu);
  this.write64(mem,frame,restorer[0],restorer[1]);cpu.setNumber(4,frame);cpu.setNumber(7,info.signal);cpu.setNumber(6,si);cpu.setNumber(2,uc);cpu.setNumber(0,0);cpu.setRip(handler[0],handler[1]);cpu.setRflags(cpu.rflags()&~1024);
  const word=info.signal<=32?0:1,bit=1<<((info.signal-1)&31);this.mask[0]=(deliveryMask[0]|mask[0])>>>0;this.mask[1]=(deliveryMask[1]|mask[1])>>>0;
  if(!(flags&0x40000000))this.mask[word]|=bit;this.mask[0]&=~262400;this.uc=uc;this.info=si;this.fp=fp;this.frame=frame;guest.written(frame,top-frame);return 0;
 }
 restore(cpu){
  this.restored=false;const kmem=cpu.mem,mem=cpu.fmem??kmem,guest=cpu.guest??mem,uc=cpu.number(4);if(!uc||!guest.range(uc,304))return -14;
  mem.pair(uc+40+23*8,this.pair);const fp=cpu.fmem?this.pair[1]*4294967296+this.pair[0]:this.pair[0],fpHigh=cpu.fmem?0:this.pair[1];   // a translated space's fpregs may be above 4 GiB
  mem.pair(uc+296,this.mask);this.mask[0]&=~262400;
  for(let n=0;n<16;n++){mem.pair(uc+40+n*8,this.pair);cpu.setReg(REGISTERS[n],this.pair[0],this.pair[1]);}
  mem.pair(uc+40+16*8,this.pair);cpu.setRip(this.pair[0],this.pair[1]);cpu.setRflags(mem.u32(uc+40+17*8));
  this.restored=true;kmem.bytes.fill(0,cpu.base+cpu.cfg.xmm,cpu.base+cpu.cfg.xmm+256);kmem.putU32(cpu.base+cpu.cfg.mxcsr,8064);
  if(fpHigh||fp&&((fp&15)||!guest.range(fp,512)||(mem.u32(fp+24)&4294901760))){cpu.setNumber(0,0);return -14;}
  if(fp){frameToKernel(cpu,fp+160,cpu.base+cpu.cfg.xmm,256);kmem.putU32(cpu.base+cpu.cfg.mxcsr,mem.u32(fp+24));}return 0;
 }
}
