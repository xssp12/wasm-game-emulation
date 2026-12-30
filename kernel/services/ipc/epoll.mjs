// Persistent interests own descriptor references; readiness owns one bounded intrusive queue.
import {WatchSource} from '../../core/watch-index.mjs';

export class EpollSet {
 constructor(table) {
  this.table=table; this.source=new WatchSource(); this.entries=new Map();
  this.kind='epoll'; this.seekable=false;
  this.head=null; this.tail=null; this.readyCount=0; this.collectEpoch=0;
 }
 enqueue(entry) {
  if(entry.queued)return;
  entry.queued=true; entry.previous=this.tail; entry.next=null;
  if(this.tail)this.tail.next=entry;
  else this.head=entry;
  this.tail=entry; this.readyCount++;
 }
 unlink(entry) {
  if(!entry.queued)return;
  if(entry.previous)entry.previous.next=entry.next;
  else this.head=entry.next;
  if(entry.next)entry.next.previous=entry.previous;
  else this.tail=entry.previous;
  entry.previous=null; entry.next=null; entry.queued=false; this.readyCount--;
 }
 remove(fd) {
  const entry=this.entries.get(fd);
  if(!entry)return false;
  this.unlink(entry); this.entries.delete(fd);
  entry.desc.file.source.unlisten(entry.listener); entry.desc.release();
  return true;
 }
 readiness(entry) {
  // A replaced descriptor incarnation cannot borrow a queued event.
  if(this.table.get(entry.fd)!==entry.desc||this.table.generation[entry.fd]!==entry.generation) {
   this.remove(entry.fd); return 0;
  }
  const ready=entry.desc.file.pollMask()&(entry.events|8|16);
  if(!ready)entry.last=0;
  if(!entry.enabled||!ready) {this.unlink(entry); return 0;}
  return ready;
 }
 changed(entry,mask=entry.events|8|16) {
  if(this.entries.get(entry.fd)!==entry)return;
  const ready=this.readiness(entry);
  // Existing POLLNVAL close broadcasts validate the fd but do not create a data edge for a surviving alias.
  if(!ready||(mask&32)||!(ready&mask))return;
  // A matching notification can retrigger ET without a preceding drain.
  this.enqueue(entry); this.source.change(1);
 }
 ctl(op,fd,events,lo,hi) {
  const description=this.table.get(fd);
  if(!description)return -9;
  const old=this.entries.get(fd);
  if(op===1) {
   if(old)return -17;
   if(!description.file.source)return -1;
   description.retain();
   const entry={fd,desc:description,generation:this.table.generation[fd],events,lo,hi,
    enabled:true,last:0,queued:false,previous:null,next:null,epoch:0,listener:null};
   entry.listener=mask=>this.changed(entry,mask);
   description.file.source.listen(entry.listener); this.entries.set(fd,entry);
   // A ready ADD enters in admission order; duplicate notifications never duplicate the node.
   this.changed(entry); return 0;
  }
  if(op===2)return this.remove(fd)?0:-2;
  if(op===3) {
   if(!old)return -2;
   old.events=events; old.lo=lo; old.hi=hi; old.enabled=true; old.last=0;
   if(this.readiness(old))this.enqueue(old);
   this.source.change(1); return 0;
  }
  return -22;
 }
 nextEpoch() {
  // A bounded counter cannot alias an old unvisited entry when it wraps.
  if(this.collectEpoch===4294967295) {
   for(const entry of this.entries.values())entry.epoch=0;
   this.collectEpoch=0;
  }
  return ++this.collectEpoch;
 }
 collect(maximum,sink) {
  const epoch=this.nextEpoch();
  let count=0,budget=this.readyCount;
  // Each entry is eligible once in this call; a level event requeued at the tail cannot repeat.
  while(budget-->0&&this.head&&count<maximum) {
   const entry=this.head;
   if(entry.epoch===epoch)break;
   entry.epoch=epoch;
   const ready=this.readiness(entry);
   if(!ready)continue;
   const status=sink(ready,entry.lo,entry.hi);
   // A refused following copy stays ahead of earlier completed level entries.
   if(status<0)return count||status;
   this.unlink(entry); entry.last=ready; count++;
   if(entry.events&1073741824)entry.enabled=false;
   if(entry.enabled&&!(entry.events&2147483648))this.enqueue(entry);
  }
  return count;
 }
 pollMask() {
  while(this.head) {
   if(this.readiness(this.head))return 1;
  }
  return 0;
 }
 read(){return -22;}
 write(){return -22;}
 stat(){return {mode:384,size:0,nlink:1,ino:0,dev:2049,rdev:0,mtime:[0,0]};}
 release(){for(const fd of this.entries.keys())this.remove(fd);}
}
