// Fixed scalar argument helpers and generated UAPI writers; base ABI imports only.
import {fromNumber,toSigned} from '../abi/int64.mjs';
import {createLayouts} from '../abi/layout.mjs';
const STATX_TIMES = Object.freeze([64, 96, 112]);
export class Uapi {
 constructor(){this.layouts=createLayouts();this.pair=[0,0];
  this.statxBytes=new Uint8Array(256);this.statxView=new DataView(this.statxBytes.buffer);
  this.statFields={st_dev:[0,0],st_ino:[0,0],st_nlink:[0,0],st_mode:0,st_uid:0,st_gid:0,st_rdev:[0,0],st_size:[0,0],st_blksize:[4096,0],st_blocks:[0,0]};
  for(const part of ['st_atim','st_mtim','st_ctim']){this.statFields[part+'.tv_sec']=[0,0];this.statFields[part+'.tv_nsec']=[0,0];}
 }
 number(call,index,signed=false){const lo=call.lo(index),hi=call.hi(index);return signed?toSigned(lo,hi):hi*4294967296+lo;}
 pointer(call,index){const hi=call.hi(index);if(!hi)return call.lo(index);const at=hi*4294967296+call.lo(index);return call.task?.process?.space?.va&&at<140737488351232?at:-14;}
 writeScalar(memory,address,value){if(!memory.range(address,8))return -14;fromNumber(value,this.pair);return memory.putPair(address,this.pair);}
 stat(memory,address,record){
  // Native stat output is a write; the declarative codec alone only checks backing extent.
  if(address<=0)return -14;
  const prepared=memory.prepareWrite(address,144);if(prepared<0)return prepared;
  const s=record,source=this.statFields,blocks=s.blocks??8*Math.ceil(s.size/4096);
  source.st_dev[0]=s.dev??2049;source.st_ino[0]=s.ino??1;source.st_nlink[0]=s.nlink??1;
  source.st_mode=s.mode;source.st_uid=s.uid??1000;source.st_gid=s.gid??1000;source.st_rdev[0]=s.rdev??0;
  source.st_size[0]=s.size>>>0;source.st_size[1]=Math.floor(s.size/4294967296);
  source.st_blocks[0]=blocks>>>0;source.st_blocks[1]=Math.floor(blocks/4294967296);
  for(const part of ['st_atim','st_mtim','st_ctim']){source[part+'.tv_sec'][0]=(s.mtime?.[0]??0)>>>0;source[part+'.tv_nsec'][0]=(s.mtime?.[1]??0)>>>0;}
  memory.refresh();const window=memory.window(address,144,'write'),status=this.layouts.stat.write(window.bytes,0,source);   // syscalls on VAs
  if(status===0){window.commit(144);memory.written(address,144);}return status;
 }
 statxPair(offset, value) {
  const status = fromNumber(value, this.pair);
  if (status < 0) return status;
  this.statxView.setUint32(offset, this.pair[0], true);
  this.statxView.setUint32(offset + 4, this.pair[1], true);
  return 0;
 }
 statx(memory, address, record) {
  const format = this.statxView;
  this.statxBytes.fill(0);
  format.setUint32(0, 2047, true);
  format.setUint32(4, 4096, true);
  format.setUint32(16, record.nlink ?? 1, true);
  format.setUint32(20, record.uid ?? 1000, true);
  format.setUint32(24, record.gid ?? 1000, true);
  format.setUint16(28, record.mode, true);
  let status = this.statxPair(32, record.ino ?? 1);
  if (status < 0) return status;
  status = this.statxPair(40, record.size);
  if (status < 0) return status;
  status = this.statxPair(48, record.blocks ?? 8 * Math.ceil(record.size / 4096));
  if (status < 0) return status;
  for (const offset of STATX_TIMES) {
   status = this.statxPair(offset, record.mtime?.[0] ?? 0);
   if (status < 0) return status;
   format.setUint32(offset + 8, record.mtime?.[1] ?? 0, true);
  }
  const device = record.dev ?? 2049, special = record.rdev ?? 0;
  format.setUint32(128, (special >>> 8) & 4095, true);
  format.setUint32(132, special & 255, true);
  format.setUint32(136, (device >>> 8) & 4095, true);
  format.setUint32(140, device & 255, true);
  // Only BASIC_STATS is declared; optional fields remain zero rather than guessed.
  return memory.copyFrom(address, this.statxBytes);
 }
}
