// Pure initial-stack image in Linux's x86-64 layout, absolute guest pointers and bounded payloads.
// From the top down: 8 zero bytes, the exec path, the environment strings, the argument strings. Linux copies the three groups in that order and each group from its LAST string to its
// first, so inside a group the strings ascend in vector order (argv[0] lowest, the environment right above the arguments, the exec path last). Below them, with no stack randomisation, the
// next 16-byte boundary at or below the lowest argument string, then the platform string, the 16 random bytes, and under them the argc, argv, envp and auxiliary words at a 16-byte aligned stack pointer.
// The auxiliary entries are the caller's `aux` (in the caller's order: the loader gives the registered Linux order of set 152) followed by AT_RANDOM, AT_EXECFN, AT_PLATFORM and AT_NULL, which close the native vector in that order.
import {Utf8Encoder} from '../../abi/utf8.mjs';
// `bits` 32 is the i386 image: 4-byte words, AT_PLATFORM "i686" (the 64-bit image is unchanged).
export function stackImage({top,argv,env,execfn,aux,random,maxBytes=8388608,bits=64}){
 const size=bits===32?4:8;
 const encoder=new Utf8Encoder(),strings=[];let at=top-8;
 const push=text=>{const bytes=encoder.encode(text+'\0');if(typeof bytes==='number')return bytes;if(bytes.length>131072)return -7;at-=bytes.length;strings.push({address:at,bytes});return at;};
 const group=texts=>{const pointers=new Array(texts.length);for(let index=texts.length-1;index>=0;index--){const address=push(texts[index]);if(address<0)return address;pointers[index]=address;}return pointers;};
 const exec=push(execfn);if(exec<0)return -7;
 const envPointers=group(env);if(typeof envPointers==='number')return envPointers;
 const argvPointers=group(argv);if(typeof argvPointers==='number')return argvPointers;
 at=Math.floor(at/16)*16;
 const platformBytes=bits===32?Uint8Array.from([105,54,56,54,0]):Uint8Array.from([120,56,54,95,54,52,0]);
 at-=platformBytes.length;const platform=at;strings.push({address:at,bytes:platformBytes});
 at-=16;const randomAddress=at;strings.push({address:at,bytes:random});
 const vector=aux.concat([[25,randomAddress],[31,exec],[15,platform],[0,0]]),words=1+argv.length+1+env.length+1+vector.length*2;
 const sp=Math.floor((at-words*size)/16)*16,length=top-sp;if(length>maxBytes||sp<0)return -7;
 let bytes;try{bytes=new Uint8Array(length);}catch{return -12;}const view=new DataView(bytes.buffer);
 for(const string of strings)bytes.set(string.bytes,string.address-sp);
 let offset=0;const word=size===4?value=>{view.setUint32(offset,value>>>0,true);offset+=4;}:value=>{view.setUint32(offset,value>>>0,true);view.setUint32(offset+4,Math.floor(value/4294967296)>>>0,true);offset+=8;};
 word(argv.length);for(const pointer of argvPointers)word(pointer);word(0);for(const pointer of envPointers)word(pointer);word(0);
 for(const [key,value] of vector){word(key);word(value);}return {bytes,sp,top,argv:argvPointers,env:envPointers,exec,platform,random:randomAddress};
}
