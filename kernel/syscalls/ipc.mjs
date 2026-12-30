// AF_UNIX handlers use capability objects, bounded queues and the fd ownership table.
import {UnixNet,UnixSocket,PENDING,parseName,STREAM,DGRAM,SEQPACKET} from '../services/ipc/unix.mjs';
import {setOption,getOption,TIMEOUT_OPTIONS} from '../services/ipc/unix-options.mjs';
import {Description} from '../core/fdtable.mjs';
import {OPEN} from '../abi/consts.mjs';
import {Pipe} from '../services/ipc/pipe.mjs';
import {registerInet} from './inet.mjs';

export function createPipe(k,call,flags){
 if(flags&~(OPEN.CLOEXEC|OPEN.NONBLOCK))return -22;
 // Both slots must fit before output admission; a failed pair publishes neither end.
 const capacity=call.task.process.fds.available(2);if(capacity<0)return capacity;
 const ptr=k.uapi.pointer(call,0),mem=call.task.mem;
 // Root copy rule: reject unwritable output before installing either end of the pair.
 if(ptr<=0||!mem.range(ptr,8,'write'))return -14;
 const prepared=mem.prepareWrite(ptr,8);if(prepared<0)return prepared;
 const pipe=new Pipe(),fds=call.task.process.fds,cloexec=(flags&OPEN.CLOEXEC)!==0;
 const incoming=new Description(pipe.end(true),flags&OPEN.NONBLOCK);
 const outgoing=new Description(pipe.end(false),1|(flags&OPEN.NONBLOCK));
 const read=fds.install(incoming,0,cloexec);
 if(read<0){incoming.discard();outgoing.discard();return read;}
 const write=fds.install(outgoing,0,cloexec);
 if(write<0){fds.close(read);outgoing.discard();return write;}
 mem.putU32(ptr,read);mem.putU32(ptr+4,write);return 0;
}

export function registerIpc(k,put){
 const net=k.network=new UnixNet();
 const MSG_PEEK=2,MSG_TRUNC=32,MSG_DONTWAIT=64;
 const cred=c=>({pid:c.task.process.pid,uid:k.uid,gid:k.gid});
 // The description the call works on: a call that woke from a wait finds the one it pinned (the descriptor may be closed meanwhile).
 const get=c=>{const d=k.ioDescription(c);return !d?-9:!d.file.receive?-88:d;};
 const nonblocking=(d,flags=0)=>(d.flags&OPEN.NONBLOCK)!==0||(flags&MSG_DONTWAIT)!==0;
 // -- guest memory
 const readBytes=(c,ptr,length)=>{const mem=c.task.mem;if(length<0||length>128)return -22;if(length&&!mem.range(ptr,length))return -14;
  return length?mem.window(ptr,length,'read').bytes.slice():new Uint8Array(0);};
 // a sockaddr_un from the guest -> parsed name (with the directory a relative path starts from) or a negative errno
 const nameAt=(c,ptr,length)=>{const raw=readBytes(c,ptr,length);if(typeof raw==='number')return raw;const name=parseName(raw);if(typeof name==='number')return name;name.cwd=c.task.fs.cwd;return name;};
 k.socketAddressAt=(c,ptr,length)=>nameAt(c,ptr,length);   // sendmsg's msg_name
 // an address output (accept, getsockname, getpeername, recvfrom): the buffer gets min(capacity, length) bytes, the length word the real length
 const writeAddress=(c,ptrIndex,lenIndex,bytes)=>{const mem=c.task.mem,ptr=k.uapi.pointer(c,ptrIndex),lengthPtr=k.uapi.pointer(c,lenIndex);if(!ptr)return 0;if(!lengthPtr||!mem.range(lengthPtr,4))return -14;
  const capacity=mem.i32(lengthPtr);if(capacity<0)return -22;const count=Math.min(capacity,bytes.length);if(!mem.range(ptr,count))return -14;mem.copyFrom(ptr,bytes,0,count);mem.putU32(lengthPtr,bytes.length);return 0;};
 // -- waiting: park a socket wait with its SO_RCVTIMEO / SO_SNDTIMEO deadline (set once per call, kept across resumes);
 // EAGAIN when it passes, as Linux's sock_rcvtimeo / sock_sndtimeo
 k.socketPark=(c,d,mask,send,expiry=-11,source=d.file.source)=>{const ns=(send?d.file.sndTimeoNs:d.file.rcvTimeoNs)??0,i=c.task.index;   // expiry: the result when the timeout passes (a receive that already moved bytes reports them)
  if(ns<0)return -11;   // a negative timeval was set: Linux keeps a timeout of 0, which never waits
  if(ns>0&&k.deadlines[i]===Infinity)k.deadlines[i]=k.clock.monotonicNs()+ns;return ns>0?k.park(c,[[source,mask,d]],k.deadlines[i],expiry):k.park(c,[[source,mask,d]]);};

 // -- socket(2) / socketpair(2)
 const make=c=>{   // -> the socket type (1, 2, 5) or a negative errno
  const raw=c.u32(1),kind=raw&15,protocol=c.i32(2);
  if(raw&~(15|OPEN.NONBLOCK|OPEN.CLOEXEC))return -22;
  if(c.i32(0)!==1)return -97;
  if(protocol!==0&&protocol!==1)return -93;   // PF_UNIX itself is the one protocol number besides 0
  return kind===1?STREAM:kind===2||kind===3?DGRAM:kind===5?SEQPACKET:-94;};   // SOCK_RAW is a datagram socket here, as in unix_create
 put(41,c=>{const type=make(c);if(type<0)return type;const socket=new UnixSocket(net,type,cred(c));
  const fd=k.installFile(c.task,socket,2|(c.u32(1)&OPEN.NONBLOCK),(c.u32(1)&OPEN.CLOEXEC)!==0);if(fd<0)socket.release();return fd;});
 put(53,c=>{const type=make(c);if(type<0)return type;const ptr=k.uapi.pointer(c,3);if(!c.task.mem.range(ptr,8))return -14;const sockets=net.pair(type,cred(c)),fds=c.task.process.fds;
  const a=k.installFile(c.task,sockets[0],2|(c.u32(1)&OPEN.NONBLOCK),(c.u32(1)&OPEN.CLOEXEC)!==0);if(a<0){sockets[0].release();sockets[1].release();return a;}
  const b=k.installFile(c.task,sockets[1],2|(c.u32(1)&OPEN.NONBLOCK),(c.u32(1)&OPEN.CLOEXEC)!==0);if(b<0){fds.close(a);sockets[1].release();return b;}c.task.mem.putU32(ptr,a);c.task.mem.putU32(ptr+4,b);return 0;});

 // -- names
 // bind(2): a length of sa_family_t alone asks for a generated abstract name; a filesystem name makes a socket node (EADDRINUSE when the path exists)
 put(49,c=>{const d=get(c);if(typeof d==='number')return d;const socket=d.file,length=c.i32(2);
  const raw=readBytes(c,k.uapi.pointer(c,1),length);if(typeof raw==='number')return raw;
  if(length===2&&(raw[0]|raw[1]<<8)===1)return net.autobind(socket);
  const name=parseName(raw);if(typeof name==='number')return name;
  if(name.abstract)return net.bindAbstract(socket,name);
  const cwd=c.task.fs.cwd;
  if(socket.name){   // already named: the path is looked at first (EADDRINUSE when it exists, the parent's errors), then EINVAL
   const existing=k.tree.resolve(name.path,cwd);if(typeof existing==='object')return -98;
   const place=k.tree.parentPlace(name.path,cwd);return typeof place==='number'?place:-22;}
  const node=k.tree.create(name.path,'socket',socket.mode&~c.task.fs.umask,cwd);if(typeof node==='number')return node===-17?-98:node;
  return net.bindNode(socket,node,name);});
 put(50,c=>{const d=get(c);if(typeof d==='number')return d;const result=net.listen(d.file,c.i32(1));if(result===0)k.emit({type:'socketListening',pid:c.task.process.pid});return result;});
 put(42,c=>{const d=get(c);if(typeof d==='number')return d;const socket=d.file,length=c.i32(2),ptr=k.uapi.pointer(c,1);
  const raw=readBytes(c,ptr,length);if(typeof raw==='number')return raw;
  if(socket.type===DGRAM&&length>=2&&(raw[0]|raw[1]<<8)===0)return net.disconnect(socket);   // AF_UNSPEC dissolves the association
  const name=parseName(raw);if(typeof name==='number')return name;
  if(socket.passcred&&!socket.name)net.autobind(socket);
  const other=net.find(name,socket.type,k.tree,c.task.fs.cwd);if(typeof other==='number')return other;
  if(socket.type===DGRAM)return net.connectDgram(socket,other);
  const status=net.connect(socket,other,nonblocking(d));
  return status===PENDING?k.socketPark(c,d,1|4|8|16,true,-11,other.source):status;});
 const accept=(c,flags)=>{if(flags&~(OPEN.NONBLOCK|OPEN.CLOEXEC))return -22;const d=get(c);if(typeof d==='number')return d;const socket=d.file;
  if(socket.type===DGRAM)return -95;if(socket.state!=='listen')return -22;
  const server=net.accept(socket);if(typeof server==='number')return server===-11&&!nonblocking(d)?k.socketPark(c,d,1|16,false):server;   // SO_RCVTIMEO
  const error=writeAddress(c,1,2,server.peer?.name??new Uint8Array([1,0]));if(error<0){server.release();return error;}
  const fd=k.installFile(c.task,server,2|(flags&OPEN.NONBLOCK),(flags&OPEN.CLOEXEC)!==0);if(fd<0)server.release();return fd;};
 put(43,c=>accept(c,0));put(288,c=>accept(c,c.u32(3)));put(48,c=>{const d=get(c);return typeof d==='number'?d:d.file.shutdown(c.i32(1));});
 put(51,c=>{const d=get(c);return typeof d==='number'?d:writeAddress(c,1,2,d.file.name??new Uint8Array([1,0]));});
 put(52,c=>{const d=get(c);return typeof d==='number'?d:!d.file.peer?-107:writeAddress(c,1,2,d.file.peer.name??new Uint8Array([1,0]));});
 // (unix datagrams): the socket a sendto / sendmsg name designates, or the errno (ENOENT without the path, ECONNREFUSED unbound, EPROTOTYPE)
 k.datagramTarget=name=>net.find(name,DGRAM,k.tree,name.cwd);

 // -- data
 // sending: a stream waits until everything is queued (progress is kept across the retries of one call); a packet is never partial
 const sendData=(c,d,bytes,flags,target,allowPark=true)=>{const socket=d.file,index=c.task.index;
  if(socket.type!==STREAM){const status=target?socket.sendTo(target,bytes):socket.send(bytes);
   return status===-11&&allowPark&&!nonblocking(d,flags)?k.socketPark(c,d,4|8|16,true):status;}   // SO_SNDTIMEO
  const progress=k.progress[index],status=socket.send(bytes.subarray(progress));
  if(status===-11)return nonblocking(d,flags)?progress||-11:allowPark?k.socketPark(c,d,4|8|16,true,progress||-11):-11;
  if(status<0){k.progress[index]=0;return progress||status;}
  if(allowPark&&!nonblocking(d,flags)&&progress+status<bytes.length){k.progress[index]=progress+status;return k.socketPark(c,d,4|8|16,true,progress+status);}
  k.progress[index]=0;return progress+status;};
 put(44,c=>{const d=get(c);if(typeof d==='number')return d;const socket=d.file,mem=c.task.mem,ptr=k.uapi.pointer(c,1),count=k.uapi.number(c,2),flags=c.u32(3);
  if(!mem.range(ptr,count))return -14;
  let target=null;const namePtr=k.uapi.pointer(c,4),nameLength=c.u32(5);
  if(namePtr&&nameLength){
   if(socket.type===STREAM)return socket.state==='established'?-106:-95;   // a stream is connected or it is not: an address does not help
   if(socket.type===DGRAM){const name=nameAt(c,namePtr,nameLength);if(typeof name==='number')return name;
    if(socket.passcred&&!socket.name)net.autobind(socket);
    target=net.find(name,DGRAM,k.tree,c.task.fs.cwd);if(typeof target==='number')return target;}}   // a connected seqpacket socket ignores the address
  return sendData(c,d,mem.window(ptr,count,'read').bytes,flags,target);});
 // receiving (recvfrom and, with a timeout set, read): the data, then the sender's address when asked for. MSG_WAITALL on a stream keeps what has arrived
 // in k.progress and waits for the rest (a timeout or an end of file reports the part).
 const receiveInto=(c,d,flags,named)=>{const socket=d.file,mem=c.task.mem,count=k.uapi.number(c,2),index=c.task.index;
  const waitall=socket.type===STREAM&&(flags&256)!==0&&(flags&MSG_PEEK)===0,progress=waitall?k.progress[index]:0,ptr=k.uapi.pointer(c,1)+progress;
  const actual=socket.readableBytes(count-progress);if(!mem.range(ptr,actual))return -14;
  const lengthPtr=named?k.uapi.pointer(c,5):0;if(named&&k.uapi.pointer(c,4)&&(!lengthPtr||!mem.range(lengthPtr,4)))return -14;
  const prepared=mem.prepareWrite(ptr,actual);if(prepared<0)return prepared;
  const window=mem.window(ptr,actual,'write'),result=socket.receive(window.bytes,(flags&MSG_PEEK)!==0,false);   // MSG_TRUNC on a unix stream is ignored: the bytes are copied (unlike TCP)
  if(result.count>0){window.commit(result.count);mem.written(ptr,result.count);}
  if(result.count===-11&&!nonblocking(d,flags)){k.progress[index]=progress;return k.socketPark(c,d,1|16,false,progress||-11);}   // SO_RCVTIMEO
  if(result.count<0){k.progress[index]=0;return progress||result.count;}
  if(named){const sender=writeAddress(c,4,5,result.address??new Uint8Array(0));if(sender<0)return sender;}
  if(waitall&&result.count>0&&progress+result.count<count&&!nonblocking(d,flags)){k.progress[index]=progress+result.count;return receiveInto(c,d,flags,named);}   // read on: an end of file reports the part, -11 parks above (park() waits for a later change only)
  k.progress[index]=0;
  return (flags&MSG_TRUNC)&&socket.type!==STREAM?result.packetBytes:progress+result.count;};
 put(45,c=>{const d=get(c);return typeof d==='number'?d:receiveInto(c,d,c.u32(3),true);});
 // read(2) / write(2) of a socket that has a receive / send timeout: the generic descriptor path would wait without a deadline
 for(const [number,writing] of [[0,false],[1,true]]){
  const previous=k.handlers.get(number);
  put(number,c=>{const d=k.ioDescription(c),f=d?.file;
   if(!(f instanceof UnixSocket)||!(writing?f.sndTimeoNs:f.rcvTimeoNs)||(d.flags&OPEN.PATH)||((d.flags&3)===(writing?0:1)))return previous(c);
   if(!writing)return receiveInto(c,d,0,false);
   const mem=c.task.mem,ptr=k.uapi.pointer(c,1),count=k.uapi.number(c,2);
   return mem.range(ptr,count)?sendData(c,d,mem.window(ptr,count,'read').bytes,0,null):-14;});}

 // -- options (services/ipc/unix-options.mjs holds the rules; this is the memory side). The inet handlers (syscalls/inet.mjs) send only the timeouts here.
 put(54,c=>{const d=get(c);if(typeof d==='number')return d;const level=c.i32(1),name=c.i32(2),length=c.u32(4),mem=c.task.mem,ptr=k.uapi.pointer(c,3);
  if(c.i32(4)<0||length>65536)return -22;
  if(!(d.file instanceof UnixSocket)&&!(level===1&&name in TIMEOUT_OPTIONS))return -92;
  const bytes=new Uint8Array(Math.max(length,16));if(length&&!mem.range(ptr,length))return -14;if(length)mem.copyTo(ptr,bytes,0,length);
  return setOption(d.file,level,name,bytes,length);});
 put(55,c=>{const d=get(c);if(typeof d==='number')return d;const level=c.i32(1),name=c.i32(2),mem=c.task.mem,ptr=k.uapi.pointer(c,3),lengthPtr=k.uapi.pointer(c,4);
  if(level!==1)return -95;
  if(!lengthPtr||!mem.range(lengthPtr,4))return -14;const capacity=mem.i32(lengthPtr);if(capacity<0)return -22;
  if(!(d.file instanceof UnixSocket)&&!(name in TIMEOUT_OPTIONS))return -92;
  const got=getOption(d.file,level,name,capacity);if(typeof got==='number')return got;
  const n=got.bytes.length;if(n&&!mem.range(ptr,n))return -14;if(n)mem.copyFrom(ptr,got.bytes,0,n);return mem.putU32(lengthPtr,n);});
 registerInet(k,put,{writeAddress});   // loopback AF_INET / AF_INET6 (syscalls/inet.mjs) wraps the handlers above
}
