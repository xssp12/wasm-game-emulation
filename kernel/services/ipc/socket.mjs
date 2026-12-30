// Local socket queues own passed-description references. Core watch interface only.
import {WatchSource} from '../../core/watch-index.mjs';
const EMPTY=Object.freeze([]),CAPACITY=262144,MESSAGES=4096;
export class LocalSocket {
 constructor(type=1,pid=0,capacity=CAPACITY){
  this.kind='socket';this.type=type;this.pid=pid;this.source=new WatchSource();this.seekable=false;this.peer=null;this.queuedBytes=0;
  this.cap=capacity;this.mask=capacity-1;this.byteStorage=new Uint8Array(capacity);this.byteHead=0;this.byteTail=0;
  this.messageStorage=new Array(MESSAGES);this.freeSlots=new Uint16Array(MESSAGES);   // message records are made when a slot is first used: most sockets never queue more than a few
  this.messageSlots=new Uint16Array(MESSAGES);this.messageHead=0;this.messageTail=0;this.messageCount=0;this.messageFree=MESSAGES;
  for(let n=0;n<MESSAGES;n++)this.freeSlots[n]=MESSAGES-n-1;
  this.result={count:0,packetBytes:0,rights:EMPTY,flags:0,address:null};
  this.listening=false;this.backlog=[];this.closed=false;this.readClosed=false;
  this.writeClosed=false;this.name=null;this.peerName=null;this.owner=0;
 }
 record(slot){return this.messageStorage[slot]??(this.messageStorage[slot]={slot,length:0,rights:EMPTY,address:null,sender:null,charge:0});}
 message(index){return this.record(this.messageSlots[(this.messageHead+index)&(MESSAGES-1)]);}
 // (unix datagrams): deliver one datagram to `target` (a bound datagram socket), with this socket's name as the sender
 sendTo(target,bytes,rights=EMPTY){if(this.writeClosed)return -32;if(target.closed||target.readClosed)return -111;const peer=this.peer;this.peer=target;try{return this.send(bytes,rights);}finally{this.peer=peer;}}
 send(bytes,rights=EMPTY){
  if(this.type===2&&!this.peer){if(!this.target)return -107;return this.sendTo(this.target,bytes,rights);}   // a connected datagram socket
  if(this.writeClosed||this.peer?.closed||this.peer?.readClosed)return -32;if(!this.peer)return -107;if(this.type===1&&!bytes.length)return 0;
  const peer=this.peer,room=peer.cap-peer.queuedBytes;if(!peer.messageFree)return -11;
  const count=this.type===1?Math.min(bytes.length,room):bytes.length;if(this.type!==1&&bytes.length>peer.cap)return -90;if(!count&&bytes.length||count>room)return -11;
  let held=0;for(;held<rights.length;held++){const status=rights[held].retain();if(status<0){for(let n=0;n<held;n++)rights[n].release();return status;}}
  const slot=peer.freeSlots[--peer.messageFree],message=peer.record(slot);message.length=count;message.rights=rights.length?rights.slice():EMPTY;message.address=this.name;
  {const first=Math.min(count,peer.cap-peer.byteTail);peer.byteStorage.set(bytes.subarray(0,first),peer.byteTail);if(count>first)peer.byteStorage.set(bytes.subarray(first,count),0);peer.byteTail=(peer.byteTail+count)&peer.mask;}peer.queuedBytes+=count;   /* two bulk spans */
  peer.messageSlots[peer.messageTail]=slot;peer.messageTail=(peer.messageTail+1)&(MESSAGES-1);peer.messageCount++;peer.source.change(1);return count;
 }
 // loopback inet datagrams: queue one datagram, carrying the sender's address, in THIS socket's receive queue; false (dropped) when it does not fit
 deliver(bytes,address){
  if(this.closed||bytes.length>this.cap-this.queuedBytes||!this.messageFree)return false;
  const slot=this.freeSlots[--this.messageFree],message=this.record(slot);message.length=bytes.length;message.rights=EMPTY;message.address=address;
  const first=Math.min(bytes.length,this.cap-this.byteTail);this.byteStorage.set(bytes.subarray(0,first),this.byteTail);if(bytes.length>first)this.byteStorage.set(bytes.subarray(first),0);
  this.byteTail=(this.byteTail+bytes.length)&this.mask;this.queuedBytes+=bytes.length;
  this.messageSlots[this.messageTail]=slot;this.messageTail=(this.messageTail+1)&(MESSAGES-1);this.messageCount++;this.source.change(1);return true;
 }
 receive(into,peek=false,passRights=false){
  const result=this.result;
  result.count=0;result.packetBytes=0;result.rights=EMPTY;result.flags=0;result.address=null;
  if(this.readClosed&&!this.unix)return result;   // AF_UNIX keeps its queue after shutdown(SHUT_RD) (services/ipc/unix.mjs)
  if(!this.messageCount){
   result.count=this.peer?.closed||this.peer?.writeClosed?0:-11;
   return result;
  }
  if(!into.length&&this.type===1)return result;
  let slot=0,byteAt=this.byteHead;
  while(slot<this.messageCount){
   const message=this.message(slot);
   // A stream read stops before a later message carrying descriptor rights.
   if(result.count&&message.rights.length)break;
   const available=message.length,n=Math.min(available,into.length-result.count);
   if(this.type!==1)result.packetBytes=available;
   {const s=byteAt&this.mask,first=Math.min(n,this.cap-s);into.set(this.byteStorage.subarray(s,s+first),result.count);if(n>first)into.set(this.byteStorage.subarray(0,n-first),result.count+first);}   /* two bulk spans */
   result.count+=n;result.address=message.address;
   const carried=message.rights.length>0;
   if(passRights&&carried)result.rights=message.rights;
   if(this.type!==1&&n<available)result.flags|=32;
   if(!peek){
    if(carried&&!passRights)for(const d of message.rights)d.release();
    if(carried)message.rights=EMPTY;
    // Packets consume the entire message; streams consume only copied bytes.
    const consumed=this.type===1?n:available;
    this.byteHead=(this.byteHead+consumed)&this.mask;byteAt=this.byteHead;
    message.length-=consumed;this.queuedBytes-=consumed;
    if(!message.length){
     this.messageHead=(this.messageHead+1)&(MESSAGES-1);this.messageCount--;
     this.freeSlots[this.messageFree++]=message.slot;message.address=null;this.uncharge(message);
    }else break;
   }else{
    slot++;byteAt=(byteAt+available)&this.mask;
   }
   if(this.type!==1||carried||result.count===into.length)break;
  }
  if(!peek){this.peer?.source.change(4);this.source.change(1);}
  return result;
 }
 read(into){return this.receive(into).count;}
 readFault(into,requested){let consumed=0,copied=0;while(this.messageCount&&consumed<requested){const message=this.message(0),unit=Math.min(message.length,requested-consumed),available=Math.max(0,Math.min(unit,into.length-copied)),part=into.subarray(copied,copied+available);
  this.receive(part,true);copied+=available;if(available<unit)break;const got=this.receive(part).count;consumed+=got;if(this.type!==1||got===0)break;}
  this.faultCopied=copied;return consumed||-14;}
 readableBytes(limit){let size=0;for(let n=0;n<this.messageCount;n++){const msg=this.message(n);if(size&&msg.rights.length)break;size+=msg.length;if(this.type!==1||msg.rights.length||size>=limit)break;}return Math.min(limit,size);}
 write(from){return this.send(from);}
 pollMask(){if(this.listening){const pending=this.backlog.length;return pending===0?0:1;}
  return (this.messageCount||this.readClosed||this.peer?.closed||this.peer?.writeClosed?1:0)|(this.peer?.closed?16|8192:0)|
   (this.peer&&!this.peer.closed&&this.peer.queuedBytes<this.peer.cap&&this.peer.messageFree?4:0);}
 shutdown(how){if(how<0||how>2)return -22;if(how===0||how===2){this.readClosed=true;this.clear();}if(how===1||how===2)this.writeClosed=true;this.source.change(1|4);this.peer?.source.change(1|4|16);return 0;}
 clear(){for(let n=0;n<this.messageCount;n++){const msg=this.message(n);for(const d of msg.rights)d.release();msg.rights=EMPTY;msg.address=null;msg.length=0;this.uncharge(msg);}this.messageCount=0;this.messageHead=0;this.messageTail=0;this.byteHead=0;this.byteTail=0;this.queuedBytes=0;this.messageFree=MESSAGES;for(let n=0;n<MESSAGES;n++)this.freeSlots[n]=MESSAGES-n-1;}
 // AF_UNIX send-buffer accounting (services/ipc/unix.mjs): a message carries the sender and the charge it holds; the charge is given back when the message leaves this queue
 uncharge(message){const sender=message.sender;if(sender){message.sender=null;sender.wmem-=message.charge;message.charge=0;if(!sender.unix||(sender.wmem+1)*4<=sender.sndBuf)sender.source.change(4|8|16);}}   // unix_write_space: a blocked sender wakes when the buffer is a quarter full
 // the ring grows (doubling, up to 16 MiB) when AF_UNIX queues more than it holds; false when it cannot
 grow(need){if(need>16777216)return false;let cap=this.cap;while(cap<need)cap*=2;if(cap===this.cap)return true;const bytes=new Uint8Array(cap),first=Math.min(this.queuedBytes,this.cap-this.byteHead);bytes.set(this.byteStorage.subarray(this.byteHead,this.byteHead+first),0);if(this.queuedBytes>first)bytes.set(this.byteStorage.subarray(0,this.queuedBytes-first),first);this.byteStorage=bytes;this.byteHead=0;this.byteTail=this.queuedBytes&(cap-1);this.cap=cap;this.mask=cap-1;return true;}
 // loopback inet and AF_UNIX sockets alike: bytes waiting, FIOASYNC (only the O_ASYNC flag is kept, no SIGIO is raised), the owner, and the interface list
 readableBytesNow(){let n=0;for(let i=0;i<this.messageCount;i++)n+=this.message(i).length;return n;}
 ioctl(op,ptr,mem,call){
  switch(op){
   case 0x541b:return mem.putU32(ptr,this.type!==2?this.readableBytesNow():(this.messageCount?this.message(0).length:0));   // FIONREAD / SIOCINQ
   case 0x5452:{const on=mem.u32(ptr);if(on<0)return on;const d=call.task.process.fds.get(call.i32(0));d.flags=on?d.flags|8192:d.flags&~8192;return 0;}   // FIOASYNC
   case 0x8901:case 0x8902:{const pid=mem.i32(ptr);if(pid===-14)return -14;this.owner=pid;return 0;}   // FIOSETOWN / SIOCSPGRP
   case 0x8903:case 0x8904:{const o=this.owner|0;return mem.copyFrom(ptr,Uint8Array.of(o&255,(o>>8)&255,(o>>16)&255,(o>>24)&255),0,4);}   // FIOGETOWN / SIOCGPGRP
   case 0x8912:{   // SIOCGIFCONF: the one interface there is, lo = 127.0.0.1 (struct ifconf: int ifc_len, pointer ifc_req)
    if(!mem.range(ptr,16))return -14;
    const length=mem.i32(ptr);mem.pair(ptr+8,mem.scratch);const base=mem.scratch[1]*4294967296+mem.scratch[0];
    if(!base)return mem.putU32(ptr,40);
    if(length<40)return mem.putU32(ptr,0);
    const entry=new Uint8Array(40);entry.set([108,111]);entry[16]=2;entry.set([127,0,0,1],20);
    if(!mem.range(base,40,'write'))return -14;
    const status=mem.copyFrom(base,entry,0,40);if(status<0)return status;
    return mem.putU32(ptr,40);}
   case 0x8910:case 0x8913:case 0x8915:case 0x891b:case 0x8921:case 0x8933:{   // SIOCGIFNAME, -FLAGS, -ADDR, -NETMASK, -MTU, -INDEX of the one interface, lo
    if(!mem.range(ptr,40,'write'))return -14;
    const ifr=new Uint8Array(40);const status=mem.copyTo(ptr,ifr,0,40);if(status<0)return status;
    const view=new DataView(ifr.buffer);
    if(op===0x8910){if(view.getInt32(16,true)!==1)return -19;ifr.fill(0,0,16);ifr.set([108,111]);return mem.copyFrom(ptr,ifr,0,40);}
    if(ifr[0]!==108||ifr[1]!==111||ifr[2]!==0)return -19;
    if(op===0x8933)view.setInt32(16,1,true);
    else if(op===0x8913)view.setInt16(16,0x49,true);   // IFF_UP | IFF_LOOPBACK | IFF_RUNNING
    else if(op===0x8921)view.setInt32(16,65536,true);
    else{ifr.fill(0,16,32);ifr[16]=2;ifr.set(op===0x8915?[127,0,0,1]:[255,0,0,0],20);}
    return mem.copyFrom(ptr,ifr,0,40);}
   default:return -25;
  }
 }
 release(){this.closed=true;this.clear();for(const socket of this.backlog)socket.release();this.backlog.length=0;this.peer?.source.change(1|4|16|8192);this.onClose?.();}
 stat(){return {mode:49663,size:0,nlink:1,ino:0,dev:2049,rdev:0,mtime:[0,0]};}
}
