// Validate consumed descriptor fields before allocating or publishing a task.
import {checkChainDescriptor} from './chain-descriptor.mjs';
const integer=(v,max)=>Number.isInteger(v)&&v>=0&&v<=max;
const power=v=>Number.isInteger(v)&&v>0&&(v&(v-1))===0;
export function guestVmaRanges(descriptor) {
 const block = descriptor?.threadBlock, declaration = block?.guestVmas;
 if (declaration === undefined) return Object.freeze([]);
 if (!declaration || declaration.version !== 1 || !Array.isArray(declaration.ranges)) {
  throw new TypeError('guest VMA descriptor version');
 }
 const cpu = descriptor.cpuState, rows = [];
 for (const input of declaration.ranges) {
  const {offset, length, prot, kind} = input;
  if (!Number.isInteger(offset) || offset < 4096 || offset % 4096 ||
      !Number.isInteger(length) || length <= 0 || length % 4096 || offset + length > block.size ||
      !Number.isInteger(prot) || prot < 0 || prot > 3 || !['tls', 'fs'].includes(kind) ||
      offset < cpu.ctx + cpu.size && offset + length > cpu.ctx ||
      rows.some(row => row.offset < offset + length && row.offset + row.length > offset)) {
   throw new TypeError('guest VMA descriptor interval');
  }
  rows.push(Object.freeze({offset, length, prot, kind}));
 }
 rows.sort((a, b) => a.offset - b.offset);
 return Object.freeze(rows);
}
export function consumeDescriptor(d){
 if(!d||typeof d!=='object'||!d.cpuState||!d.threadBlock||!d.process)return -22;
 const cpu={...d.cpuState},block={...d.threadBlock},process={...d.process},space={...process.spaceBlock};
 if(cpu.offsets!==undefined){
  if(!cpu.offsets||typeof cpu.offsets!=='object'||Array.isArray(cpu.offsets))return -22;
  for(const [name,value] of Object.entries(cpu.offsets)){if(Object.hasOwn(cpu,name)&&cpu[name]!==value)return -22;cpu[name]=value;}
 }
 if(process.offsets!==undefined){
  if(!process.offsets||typeof process.offsets!=='object'||Array.isArray(process.offsets))return -22;
  if(space.offsets){for(const [name,value] of Object.entries(process.offsets))if(Object.hasOwn(space.offsets,name)&&space.offsets[name]!==value)return -22;}
  space.offsets={...process.offsets,...space.offsets};
 }
 process.spaceBlock=space;
 for(const name of ['copyOnClone','clearOnFork','zeroOnCreate']){
  const ranges=block[name];if(!Array.isArray(ranges))return -22;const out=[];
  for(const range of ranges){
   if(Array.isArray(range)){if(range.length!==2)return -22;out.push({offset:range[0],length:range[1]});}
   else if(range&&typeof range==='object')out.push({...range});else return -22;
  }
  block[name]=out;
 }
 return {...d,cpuState:cpu,threadBlock:block,process};
}
export function validateDescriptor(d){
 d=consumeDescriptor(d);if(typeof d==='number')return d;
 if(!d||(d.version!==1&&d.version!==2))return -22;const cpu=d.cpuState,block=d.threadBlock,process=d.process;
 if(!cpu||!block||!process||!integer(block.size,16777216)||!block.size||block.size%4096||!integer(cpu.size,block.size)||!power(cpu.align)||cpu.align>65536||!integer(cpu.ctx,block.size-cpu.size)||cpu.ctx%cpu.align)return -22;
 const occupied=[];for(const [key,width] of [['gregs',128],['rip',8],['xmm',256],['mxcsr',4],['fsBase',8],['gsBase',8]]){
  const at=cpu[key];if(!integer(at,cpu.size-width)||occupied.some(r=>r[0]<at+width&&r[1]>at))return -22;occupied.push([at,at+width]);}
 for(const name of ['copyOnClone','clearOnFork','zeroOnCreate']){const list=block[name];if(!Array.isArray(list))return -22;const ranges=[];for(const range of list){const {offset,length}=range;if(!integer(length,block.size)||!integer(offset,block.size-length)||ranges.some(r=>r[0]<offset+length&&r[1]>offset))return -22;ranges.push([offset,offset+length]);}}
 if(!integer(process.casLock,65520)||process.casLock%16||process.wxBitmapBytes!==131072)return -22;const space=process.spaceBlock;
 if(!space||!integer(space.size,268435456)||space.size<4096||!power(space.align)||space.align<4096||space.align>65536||!space.offsets||typeof space.offsets!=='object')return -22;
 for(const offset of Object.values(space.offsets))if(!integer(offset,space.size-1))return -22;
 try {guestVmaRanges(d);} catch {return -22;}
 if(checkChainDescriptor(d)!==0)return -22;
 return 0;
}
