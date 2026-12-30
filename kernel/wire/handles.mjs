// Versioned shared-handle envelope.
import {validClockHandle} from './clock-page.mjs';
export const HANDLE_REVISION=2;
const SIZES=Object.freeze({control:141568,ledger:32768,inputSab:5128,ttySab:4112,audioSab:512});
export function validateKernelHandles(value){
 if(value===null||typeof value!=='object'||value.op!=='ksab'||value.layoutRevision!==HANDLE_REVISION)return -22;
 // Clock-page content freshness/version is a reader concern; declared capability geometry is cold admission.
 if (value.clockPage !== undefined && !validClockHandle(value.clockPage)) return -22;
 for(const [name,size] of Object.entries(SIZES)){
  const buffer=value[name];if(!(buffer instanceof SharedArrayBuffer)||buffer.byteLength!==size)return -22;
 }
 const words=new Int32Array(value.control);
 if(Atomics.load(words,1)!==0x4243324b||Atomics.load(words,2)!==2||Atomics.load(words,4)!==1024||Atomics.load(words,5)!==2048)return -22;
 return 0;
}
export function createKernelHandles(control,ledger,clockPage){
 const value={op:'ksab',layoutRevision:HANDLE_REVISION,control,ledger,inputSab:new SharedArrayBuffer(5128),ttySab:new SharedArrayBuffer(4112),audioSab:new SharedArrayBuffer(512)};
 if(clockPage!==undefined)value.clockPage=clockPage;
 const status=validateKernelHandles(value);return status<0?status:Object.freeze(value);
}
