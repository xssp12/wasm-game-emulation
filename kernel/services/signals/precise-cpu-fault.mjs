// Closed native #DE/#GP semantics only. Reading the record stays separate.
import {capturePublicationDescriptor,matchesPublicationDescriptor} from '../../core/publication-descriptor.mjs';
const load=Atomics.load;
const protocol=field=>Object.freeze({ok:false,code:'FAULT_RECORD_PROTOCOL',errno:71,field});
const uint=value=>Number.isInteger(value)&&value>=0&&value<=0xffffffff;
function owned(kernel,task) {
 return !!task&&!task.dead&&kernel.bySlot[task.index]===task&&kernel.tasks.get(task.tid)===task&&
  kernel.processes.get(task.process?.pid)===task.process&&!task.process.zombie;
}
function capture(task) {
 const cpu=Object.getOwnPropertyDescriptor(task,'cpu')?.value,mem=task.kmem,process=task.process;
 const buffer=process.memory.buffer,base=cpu?.base,cfg=cpu?.cfg;
 const descriptor=cpu?.descriptor,metadata=descriptor?capturePublicationDescriptor(descriptor):null;
 if(!cpu||!metadata||cpu.mem!==mem||cfg?.size!==1472||!Number.isSafeInteger(base)||base<0||
    base>buffer.byteLength-1472||mem.buffer!==buffer)return null;
 const bytes=new Uint8Array(buffer,base,1472),before=new Uint8Array(1472);
 for(let index=0;index<1472;index++)before[index]=load(bytes,index);
 return {cpu,mem,process,buffer,base,cfg,descriptor,metadata,readRip:cpu.rip,before};
}
function unchanged(kernel,task,original) {
 if(!owned(kernel,task)||task.cpu!==original.cpu||task.kmem!==original.mem||
    task.process!==original.process||task.process.memory.buffer!==original.buffer||
    original.cpu.base!==original.base||original.cpu.cfg!==original.cfg||original.cpu.rip!==original.readRip||
    original.cfg.size!==1472||original.cpu.descriptor!==original.descriptor||
    !matchesPublicationDescriptor(original.metadata))return false;
 const bytes=new Uint8Array(original.buffer,original.base,1472);
 return original.before.every((byte,index)=>byte===load(bytes,index));
}
function data(input) {
 const names=['version','precise','signal','vector','code','error','lo','hi','ripLo','ripHi'];
 if(!input||Object.getPrototypeOf(input)!==Object.prototype)return protocol('record');
 const fields=Object.getOwnPropertyDescriptors(input);
 if(Reflect.ownKeys(fields).length!==names.length||
    !names.every(name=>Object.hasOwn(fields[name]||{},'value')))return protocol('record');
 const value=Object.fromEntries(names.map(name=>[name,fields[name].value]));
 if(value.version!==2||typeof value.precise!=='boolean')return protocol('version');
 if(![4,5,7,8,11].includes(value.signal)||!Number.isInteger(value.vector)||
    value.vector<0||value.vector>31&&value.vector!==255)return protocol('signal/vector');
 if(!Number.isInteger(value.code)||value.code< -2147483648||value.code>2147483647||
    !['error','lo','hi','ripLo','ripHi'].every(name=>uint(value[name])))return protocol('words');
 return value;
}
export function prepareCpuFaultDataV2(kernel,task,input) {
 if(!owned(kernel,task))return protocol('owner');
 let original,value;
 try {
  original=capture(task);if(!original)return protocol('cpu');
  value=data(input);
 }catch{return protocol('record');}
 // Input reflection must not switch the original task/CPU or alter its canonical bytes.
 let stable=false;
 try{stable=unchanged(kernel,task,original);}catch{/* Malformed reflected ownership remains a protocol value. */}
 if(!stable)return protocol('cpu');
 if(value.ok===false)return value;
 if(!value.precise)return Object.freeze({ok:true,...value});
 // As on Linux: #DE names the instruction address; Linux #GP is SIGSEGV/SI_KERNEL with address0.
 const divide=value.signal===8&&value.vector===0&&value.code===1&&value.error===0;
 const protection=value.signal===11&&value.vector===13&&value.code===128&&value.error===0;
 if(!divide&&!protection) {
  return Object.freeze({ok:false,code:'UNBOUND_CPU_FAULT_CLASS',errno:95});
 }
 const rip=new Uint32Array(2);original.readRip.call(original.cpu,rip);
 const addressLow=divide?rip[0]:0,addressHigh=divide?rip[1]:0;
 if(value.ripLo!==rip[0]||value.ripHi!==rip[1]||value.lo!==addressLow||value.hi!==addressHigh) {
  return protocol('rip/address');
 }
 return Object.freeze({ok:true,...value,metadata:Object.freeze({error:0,trap:value.vector,
  faultRecordVersion:2,resumeFlag:true})});
}
