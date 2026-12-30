// Boot selection and run completion; injected map, timer heap and host sinks.
export class RunLifecycle {
 constructor({processes,heap,nowNs,exit,event,failure,kind=3}){
  this.processes=processes;this.heap=heap;this.nowNs=nowNs;this.exit=exit;this.event=event;this.failure=failure;this.kind=kind;
  this.initPid=0;this.initStatus=null;this.initExitNs=0;this.code=0;this.bootDone=false;this.done=false;this.timer=0;this.epoch=0;
 }
 started(pid){if(this.bootDone||this.done)return false;this.initPid=pid;this.initStatus=null;this.initExitNs=0;this.epoch++;return true;}
 finishBoot(){if(!this.initPid)return -22;this.bootDone=true;return this.check();}
 exited(pid,status){
  if(this.done)return 0;
  if(pid===this.initPid){this.initStatus=status;this.initExitNs=this.nowNs();this.code=status&127?128+(status&127):(status>>>8)&255;}
  return this.check();
 }
 check(){
  if(!this.bootDone||this.done||this.initStatus===null)return 0;
  let live=false;for(const process of this.processes.values())if(!process.zombie){live=true;break;}
  if(!live){this.complete('last-live-exit',[]);return 0;}
  if(!this.timer){
   const deadline=this.initExitNs+30000000000;
   if(this.nowNs()>=deadline){this.timeout();return 0;}
   const handle=this.heap.add(deadline,this.kind,this.initPid,this.epoch);
   if(handle<0){this.done=true;this.failure({code:127,failurePhase:'GUEST_RUNTIME',errno:-handle,message:'run survivor deadline could not be scheduled'});return handle;}
   this.timer=handle;
  }
  return 0;
 }
 expired(pid,epoch){
  if(this.done||!this.timer||pid!==this.initPid||epoch!==this.epoch)return false;
  this.timer=0;this.timeout();return true;
 }
 timeout(){
  const survivors=[];
  for(const process of this.processes.values())if(!process.zombie)survivors.push(process.pid);
  this.event({type:'run-survivors',pids:survivors});this.complete('survivor-timeout',survivors);
 }
 complete(reason,survivors){
  if(this.done)return;this.done=true;if(this.timer)this.heap.cancel(this.timer);this.timer=0;
  this.exit({code:this.code,initPid:this.initPid,reason,survivors});
 }
 dispose(){if(this.timer)this.heap.cancel(this.timer);this.timer=0;this.done=true;}
}
