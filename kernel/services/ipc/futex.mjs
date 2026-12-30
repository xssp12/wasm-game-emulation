// Kernel wait queues used by the null-translator driver; local workers use the pacer.
export class FutexQueues {
 constructor(kernel){this.k=kernel;this.memories=new WeakMap();this.waits=new Array(1024).fill(null);kernel.loop.waitKinds[3]={cancel:slot=>this.cancel(slot)};}
 queue(memory,address){let map=this.memories.get(memory);if(!map){map=new Map();this.memories.set(memory,map);}let queue=map.get(address);if(!queue){queue=[];map.set(address,queue);}return queue;}
 cancel(slot){const wait=this.waits[slot];if(!wait)return;const at=wait.queue.indexOf(slot);if(at>=0)wait.queue.splice(at,1);this.waits[slot]=null;if(this.k.bySlot[slot])this.k.bySlot[slot].blocked=false;}
 wake(memory,address,count){const queue=this.queue(memory,address),limit=count<0?Infinity:count;let n=0;
  while(queue.length&&n<limit){const slot=queue[0],task=this.k.bySlot[slot];this.cancel(slot);if(task&&!task.dead){this.k.loop.wake(slot,task.serial,this.k.ledger.sequence(slot),0);n++;}}return n;}
 requeue(memory,address,other,wakeCount,moveCount){
  if(wakeCount<0||moveCount<0)return -22;
  const completed=this.wake(memory,address,wakeCount),source=this.queue(memory,address),count=Math.min(source.length,moveCount);
  if(address===other)return completed+count;
  const target=this.queue(memory,other);for(let n=0;n<count;n++){const slot=source.shift();target.push(slot);this.waits[slot].queue=target;}
  return completed+count;
 }
 wait(call,address,expected,deadline){const task=call.task,mem=task.mem;mem.refresh();if(Atomics.load(mem.words,mem.at(address,4)/4)!==(expected|0))return -11;
  const now=this.k.clock.monotonicNs();if(deadline<=now)return -110;const queue=this.queue(task.process.space,address);/* keyed by the space */queue.push(task.index);this.waits[task.index]={queue};task.blocked=true;
  const result=call.block(3,task.index,deadline===Infinity?now+1000000000:deadline,deadline===Infinity?0:-110);if(result<0){this.cancel(task.index);return result;}return -4294967297;}
}
