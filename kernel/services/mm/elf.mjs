import {findLow, sharedLayout, BLOCK_SPAN} from './memory-group.mjs';   // (r10: sharedLayout)
// Pure ELF64 planning and staged application. Declared interface: AddressSpace.
import {Utf8Decoder} from '../../abi/utf8.mjs';
import {MAP} from '../../abi/consts.mjs';
const PAGE=4096;
export function parseElf(fileBytes){
 const bytes=fileBytes;
 if(bytes instanceof Uint8Array&&bytes.length>=52&&bytes[0]===127&&bytes[1]===69&&bytes[2]===76&&bytes[3]===70&&bytes[4]===1)return parseElf32(bytes);   // s28
 if(!(bytes instanceof Uint8Array)||bytes.length<64||bytes[0]!==127||bytes[1]!==69||bytes[2]!==76||bytes[3]!==70||bytes[4]!==2||bytes[5]!==1||bytes[6]!==1)return -8;
 const view=new DataView(fileBytes.buffer,fileBytes.byteOffset,fileBytes.byteLength),word=at=>view.getUint32(at,true)+view.getUint32(at+4,true)*4294967296;
 const type=view.getUint16(16,true),machine=view.getUint16(18,true),entry=word(24),phoff=word(32),phent=view.getUint16(54,true),phnum=view.getUint16(56,true);
 if(![2,3].includes(type)||machine!==62||view.getUint32(20,true)!==1||phent!==56||!Number.isSafeInteger(phoff)||phoff+phent*phnum>bytes.length)return -8;
 const loads=[];let interpreter=null,phdrAddress=null;
 for(let n=0;n<phnum;n++){const at=phoff+n*phent,kind=view.getUint32(at,true),flags=view.getUint32(at+4,true),offset=word(at+8),address=word(at+16),filesz=word(at+32),memsz=word(at+40);
  if(kind===6)phdrAddress=address;if(kind!==1&&kind!==3)continue;if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(address)||!Number.isSafeInteger(filesz)||!Number.isSafeInteger(memsz)||offset+filesz>bytes.length)return -8;
  if(kind===1){if(filesz>memsz||address+memsz>140737488351232)return -8;loads.push({offset,address,filesz,memsz,prot:((flags&4)?1:0)|((flags&2)?2:0)|((flags&1)?4:0)});}   // 47 bits
  else{if(filesz<2||filesz>4096)return -8;const data=bytes.subarray(offset,offset+filesz),end=data.indexOf(0);if(end<0||data[filesz-1]!==0)return -8;interpreter=new Utf8Decoder().decode(data,end);}}
 const metadata=[],shoff=word(40),shent=view.getUint16(58,true),shnum=view.getUint16(60,true),strings=view.getUint16(62,true);
 if(shnum){if(shent!==64||!Number.isSafeInteger(shoff)||shoff+shnum*shent>bytes.length||strings>=shnum)return -8;
  const stringHeader=shoff+strings*shent,stringStart=word(stringHeader+24),stringLength=word(stringHeader+32);if(stringStart+stringLength>bytes.length)return -8;
  const decoder=new Utf8Decoder();for(let n=0;n<shnum;n++){const at=shoff+n*shent,nameIndex=view.getUint32(at,true);if(nameIndex>=stringLength)continue;
   const nameBytes=bytes.subarray(stringStart+nameIndex,stringStart+stringLength),zero=nameBytes.indexOf(0);if(zero<0)return -8;const name=decoder.decode(nameBytes,zero);if(name!=='.eh_frame'&&name!=='.eh_frame_hdr')continue;
   const address=word(at+16),offset=word(at+24),length=word(at+32);if(!Number.isSafeInteger(address)||address+length>140737488351232||offset+length>bytes.length)return -8;/* 47 bits */metadata.push({kind:'elf'+name,address,bytes:bytes.slice(offset,offset+length)});}}
 if(!loads.length)return -8;return {type,entry,phoff,phent,phnum,loads,interpreter,metadata,phdrAddress};
}
// ELFCLASS32 / EM_386, little-endian, version 1, 32-byte program headers: the ELF64 plan's shape with `bits: 32`. No unwind
// metadata is read (it is registered for 64-bit code only).
function parseElf32(bytes){
 const {buffer:store,byteOffset:start,byteLength:size}=bytes,view=new DataView(store,start,size),u32=at=>view.getUint32(at,true);
 if(bytes[5]!==1||bytes[6]!==1)return -8;
 const type=view.getUint16(16,true),machine=view.getUint16(18,true),entry=u32(24),phoff=u32(28),phent=view.getUint16(42,true),phnum=view.getUint16(44,true);
 if(![2,3].includes(type)||machine!==3||u32(20)!==1||phent!==32||phoff+phent*phnum>bytes.length)return -8;
 const loads=[];let interpreter=null,phdrAddress=null;
 for(let n=0;n<phnum;n++){const at=phoff+n*phent,kind=u32(at),offset=u32(at+4),address=u32(at+8),filesz=u32(at+16),memsz=u32(at+20),flags=u32(at+24);
  if(kind===6)phdrAddress=address;if(kind!==1&&kind!==3)continue;if(offset+filesz>bytes.length)return -8;
  if(kind===1){if(filesz>memsz||address+memsz>4294967296)return -8;loads.push({offset,address,filesz,memsz,prot:((flags&4)?1:0)|((flags&2)?2:0)|((flags&1)?4:0)});}
  else{if(filesz<2||filesz>4096)return -8;const data=bytes.subarray(offset,offset+filesz),end=data.indexOf(0);if(end<0||data[filesz-1]!==0)return -8;interpreter=new Utf8Decoder().decode(data,end);}}
 if(!loads.length)return -8;return {type,entry,phoff,phent,phnum,loads,interpreter,metadata:[],phdrAddress,bits:32};
}
export function placeElf(elf,space,preferred=4194304){
 const low=Math.min(...elf.loads.map(s=>Math.floor(s.address/PAGE)*PAGE)),high=Math.max(...elf.loads.map(s=>Math.ceil((s.address+s.memsz)/PAGE)*PAGE));
 const vs=space.va??space;   // the VA layer of a translated space
 let base=elf.type===3?preferred:0;if(elf.type===3&&(!(sharedLayout(space)?space.va.free(base+low,base+high)&&(base+high<=268435456||base+low>=268435456+BLOCK_SPAN):space.free(base+low,base+high))||base+high>space.limit)){const found=findLow(space,high-low,65536);if(found<0)return found;base=found-low;}
 const segments=elf.loads.map(s=>({...s,address:s.address+base,start:Math.floor((s.address+base)/PAGE)*PAGE,end:Math.ceil((s.address+base+s.memsz)/PAGE)*PAGE}));
 if(segments.some(s=>s.start<65536||s.end>vs.limit||!vs.free(s.start,s.end)||s.end<=4294967296&&!(sharedLayout(space)||space.group&&space.group.spaces.size>1)&&!space.free(s.start,s.end)))return -12;/* in a shared memory a low image needs only its VA range free (r4: it may be non-identity) */   // a low segment needs its box range free (identity), a high one the VA range
 const containing=elf.loads.find(s=>s.offset<=elf.phoff&&s.offset+s.filesz>=elf.phoff+elf.phent*elf.phnum),phdr=elf.phdrAddress??(containing?containing.address+elf.phoff-containing.offset:0);
 return {elf,base,imageBase:base+low,imageSize:high-low,entry:elf.entry+base,segments,brk:Math.ceil((high+base)/PAGE)*PAGE,phdr:base+phdr};
}
export function applyElf(plan, space, owner, bytes, name, check = null) {
 const ranges = [];let nonIdentity = false;
 for (const s of [...plan.segments].sort((a,b) => a.start - b.start)) {
  const last = ranges.at(-1);
  if (last && last.end >= s.start) last.end = Math.max(last.end, s.end);
  else ranges.push({start:s.start, end:s.end});
 }
 for (const r of ranges) {
  // in a translated space the segment is a VA mapping with contents (read-write until its protection below)
  const result = space.va ? space.va.map(owner, r.start, r.end - r.start, 3, MAP.FIXED | MAP.ANONYMOUS, name) : space.map(owner, r.start, r.end - r.start, 0, MAP.FIXED | MAP.ANONYMOUS, name);
  if (result < 0) return result;
  // a low image stays identity-placed (the loader chooses low VAs by the box's free space); a high one is never identity
  if (space.va) for (let at = r.start; at < r.end && at < 4294967296; at += 1048576 - at % 1048576) if (!space.va.identity(at)) { if (sharedLayout(space) || space.group && space.group.spaces.size > 1) { nonIdentity = true; continue; } return -12; }   // in a shared memory another process may hold the low chunk (an image can have one fixed address in every process); the image runs non-identity like a high one
 }
 const target = new Uint8Array(space.memory.buffer);
 for (const s of plan.segments) {
  // The bound image loader owns WRITE; a caught zero-preparation poison cannot reach raw stores.
  const prefix = s.address - s.start, fileStart = Math.max(0, s.offset - prefix);
  if (space.va) {   // VA -> box piece by piece (a chunk's box chunk need not be its own)
   const pieces = space.va.boxRanges(s.start, s.end - s.start);if (!pieces) return -12;
   for (const [at, n] of pieces) {const marked = space.zero.mark(at, at + n);check?.();if (marked < 0) return marked;}
   const image = new Uint8Array(s.end - s.start), from = s.address - (s.offset - fileStart) - s.start;
   image.set(bytes.subarray(fileStart, s.offset + s.filesz), from);
   let done = 0;for (const [at, n] of pieces) {const lo = Math.max(done, from), hi = Math.min(done + n, s.address + s.memsz - s.start);if (hi > lo) target.set(image.subarray(lo, hi), at + lo - done);done += n;}
  } else {
  const marked = space.zero.mark(s.start, s.end);check?.();if (marked < 0) return marked;
  target.set(bytes.subarray(fileStart, s.offset + s.filesz), s.address - (s.offset - fileStart));
  target.fill(0, s.address + s.filesz, s.address + s.memsz);
  }
  const protectedRange = (space.va ?? space).protect(owner, s.start, s.end - s.start, s.prot);
  if (protectedRange < 0) return protectedRange;
  for (const r of space.records) {
   if (r.start >= s.start && r.end <= s.end) {r.name = name;r.offset = fileStart + r.start - s.start;}
  }
 }
 for (const meta of plan.elf.metadata) {
  if (space.va && (plan.imageBase + plan.imageSize > 4294967296 || nonIdentity)) continue;   // a non-identity low image's unwind sections are not registered either (the registry is box-keyed)
    // limit: a high image's unwind sections are not registered (the registry is 32-bit)
  const status = space.registry?.mapMeta(owner, meta.kind, plan.base + meta.address, meta.bytes,
   plan.imageBase, plan.imageSize) ?? -95;
  if (status < 0) return status;
 }
 return 0;
}
