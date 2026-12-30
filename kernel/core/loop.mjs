// Core-family interfaces: timer expire/add/cancel; lifecycle pass/resume; injected ports.
import { H, C } from '../wire/layout.mjs';
import { KernelCell, OUTCOME } from '../wire/cells.mjs';
import { SubmissionRing, PageRing, ringDoorbell } from '../wire/ring.mjs';
import { generation, phase, PHASE } from '../wire/state.mjs';
import { LEDGER } from '../wire/ledger.mjs';
import { CONTROL, CLOCK_REQUEST, PAGE_EVENT, DIAGNOSTIC } from '../wire/control.mjs';
export { CONTROL } from '../wire/control.mjs';
const NIL = () => 0;
export class Call {
  constructor(loop) { this.loop = loop; this.index = 0; this.base = 0; this.number = 0; this.serial = 0; this.sequence = 0; }
  lo(position) { return this.loop.view.words[this.base + C.args + position * 2] >>> 0; }
  hi(position) { return this.loop.view.words[this.base + C.args + position * 2 + 1] >>> 0; }
  u32(position) { return this.lo(position); }
  i32(position) { return this.lo(position) | 0; }
  block(kind, token, deadline = Infinity, timeoutResult = -110) {
    const loop = this.loop, index = this.index;
    const handle=deadline===Infinity?0:loop.timers?.add(deadline,1,index,this.sequence)??-22;
    if(handle<0)return handle;
    loop.blockedKind[index] = kind; loop.blockedToken[index] = token;
    loop.blockedSerial[index] = this.serial; loop.blockedSequence[index] = this.sequence;
    loop.timerHandles[index]=handle;loop.timeoutResults[index]=timeoutResult;return 0;
  }
}
export class KernelLoop {
  constructor({ view, ledger, pacer, nowNs, dispatch, timers = null, lifecycle = null,
    clockPage = null, hint = NIL, strict = true, event = NIL, stopClock = null, prepareReply=null, released=null, acknowledged=null } = {}) {
    this.view = view; this.ledger = ledger; this.pacer = pacer; this.now = nowNs;
    this.dispatch = dispatch; this.timers = timers; this.lifecycle = lifecycle; this.clockPage = clockPage;
    this.hint = hint; this.strict = strict; this.event = event; this.stopClock = stopClock;this.prepareReply=prepareReply;this.released=released;this.acknowledged=acknowledged;
    this.stopped = false; this.highWater = 0; this.nowNs = 0; this.seen = 0; this.passes = 0;this.serialHistory=new Uint8Array(8192);
    this.owners = Array.from({length:1024},(_,index)=>new KernelCell(view,index));
    this.blockedKind = new Uint32Array(1024); this.blockedToken = new Float64Array(1024);
    this.blockedSerial = new Uint32Array(1024); this.blockedSequence = new Uint32Array(1024);
    this.timerHandles = new Float64Array(1024); this.timeoutResults=new Int32Array(1024).fill(-110); this.ready = new Uint32Array(1024);
    this.queued = new Uint8Array(1024); this.readySerial = new Uint32Array(1024); this.readySequence = new Uint32Array(1024);
    this.readyResult = new Float64Array(1024); this.head = 0; this.tail = 0; this.readyCount = 0;
    this.waitKinds = []; this.sources = []; this.call = new Call(this); this.reported = new Set();
    this.ring = new SubmissionRing(view, Atomics, { nowMs: () => this.pacer.now(), expired: record => { if (record.code === 'CLAIM_STOPPED') this.failClaim(record); } });
    this.page = new PageRing(view); this.timerKinds = [];
    this.timerSink = (kind,index,sequence,deadline) => kind===1 ? this.timeout(index,sequence) : this.timerKinds[kind]?.(index,sequence,deadline);
    if (lifecycle) {
      lifecycle.nowNs = () => { this.nowNs = this.now(); return this.nowNs; };
      lifecycle.timers = timers; lifecycle.timerSink = this.timerSink;
    }
  }
  assign(index, tid, serial) {
    if (!Number.isInteger(index) || index < 0 || index >= 1024) return -22;
    if(!Number.isInteger(serial)||serial<1||serial>65535)return -75;
    const byte=serial>>>3,bit=1<<(serial&7);if(this.serialHistory[byte]&bit)return -22;
    const ledgerBase = index * 8;
    if (serial <= (Atomics.load(this.ledger.words, ledgerBase + 7) >>> 0)) return -22;
    const gen = this.owners[index].assign(tid,serial); if (gen < 0) return gen;
    const status = this.ledger.register(index,serial); if (status < 0) return status;
    this.serialHistory[byte]|=bit;this.highWater = Math.max(this.highWater,index+1); return gen;
  }
  addSource(source) { this.sources.push(source); }
  release(index, reason) {
    const kind = this.blockedKind[index], token = this.blockedToken[index]; this.blockedKind[index] = 0;
    if (this.timerHandles[index]) { this.timers.cancel(this.timerHandles[index]); this.timerHandles[index] = 0; }
    if (kind && this.waitKinds[kind]?.cancel) this.waitKinds[kind].cancel(token,reason);
    if(kind&&this.released)this.released(index,reason);
  }
  finish(index, serial, sequence, result, flags = 0) {
    if (!Number.isSafeInteger(result) || !this.ledger.pending(index,serial,sequence)) return false;
    const owner = this.owners[index], state = Atomics.load(this.view.words,owner.base);
    if (generation(state) !== owner.gen || phase(state) === PHASE.STOPPED) return false;
    if(this.prepareReply)flags=this.prepareReply(index,serial,sequence,result,flags);
    const lo = result >>> 0, hi = Math.floor(result/4294967296) | 0;
    if (!this.ledger.complete(index,serial,sequence,lo,hi)) return false;
    this.release(index,0); owner.setHint(this.hint(index));
    const response = owner.reply(lo,hi,flags,this.nowNs);
    if (response === OUTCOME.PARKED) this.event({code:'PARKED_COMPLETION',index,serial,sequence,result,flags});
    return true;
  }
  workerGone(index, serial, code = LEDGER.WORKER_GONE) {
    if (!Number.isInteger(index) || index < 0 || index >= this.highWater || !Number.isInteger(serial) || serial<1 || serial>65535) return false;
    const owner = this.owners[index]; if (phase(Atomics.load(this.view.words,owner.base))===PHASE.FREE || (this.view.words[owner.base+C.serial]>>>0) !== serial) return false;
    const sequence = this.ledger.sequence(index); this.ledger.fail(index,serial,sequence,code);
    this.release(index,code); owner.stop(); this.ledger.close(index,serial);
    const accepted=owner.acknowledge(serial);if(accepted){Atomics.add(this.view.words,DIAGNOSTIC.workersGone,1);this.acknowledged?.(index,serial,owner.gen);}return accepted;
  }
  requestStop(index,serial){const owner=this.owners[index];if(!owner||(this.view.words[owner.base+C.serial]>>>0)!==serial||phase(Atomics.load(this.view.words,owner.base))===PHASE.FREE)return false;
    this.ledger.fail(index,serial,this.ledger.sequence(index),LEDGER.TASK_EXITED);this.release(index,LEDGER.TASK_EXITED);return owner.stop();}
  failClaim(record) {
    const owner = this.owners[record.cell];
    if (owner?.gen !== record.generation || phase(Atomics.load(this.view.words,owner.base))===PHASE.FREE) return;
    const serial=this.view.words[owner.base+C.serial]>>>0;this.requestStop(record.cell,serial);
    this.event({code:'CLAIM_STOPPED',index:record.cell,generation:record.generation,serial,ticket:record.ticket});
  }
  wake(index, serial, sequence, result) {
    if (!this.ledger.pending(index,serial,sequence)) return false;
    if (!this.queued[index]) { this.queued[index]=1; this.ready[this.tail]=index; this.tail=(this.tail+1)%1024; this.readyCount++; }
    this.readySerial[index]=serial; this.readySequence[index]=sequence; this.readyResult[index]=result;
    ringDoorbell(this.view.words); return true;
  }
  timeout(index, sequence) {
    const serial = this.blockedSerial[index];
    if (this.blockedSequence[index] === sequence) this.finish(index,serial,sequence,this.timeoutResults[index]);
  }
  serve(index) {
    const owner=this.owners[index]; if (owner.take()!==OUTCOME.OK) return false;
    const call=this.call; call.index=index; call.base=owner.base; call.number=this.view.words[owner.base+C.number]>>>0;
    call.serial=this.view.words[owner.base+C.serial]>>>0; call.sequence=this.ledger.sequence(index);
    if (!this.ledger.pending(index,call.serial,call.sequence)) return false;
    let result;
    try { result=call.number===CLOCK_REQUEST?this.nowNs:this.dispatch(call); }
    catch(error) {
      if(this.strict)throw error;
      if(!this.reported.has(call.number)){this.reported.add(call.number);this.event({code:'HANDLER_ERROR',number:call.number,text:String(error)});}
      result=-5; Atomics.add(this.view.words,DIAGNOSTIC.failures,1);
    }
    if(result===CONTROL.PARKED)return true;
    if(result===CONTROL.STOP){this.requestStop(index,call.serial);return true;}
    this.finish(index,call.serial,call.sequence,result===CONTROL.RESUME?0:result,result===CONTROL.RESUME?1:0);return true;
  }
  pass() {
    this.seen=Atomics.load(this.view.words,H.doorbell); this.nowNs=this.now();
    if(!Number.isSafeInteger(this.nowNs)||this.nowNs<0)throw Error('invalid authoritative time');
    if(this.lifecycle)this.lifecycle.pass(this.nowNs/1000000);
    if(this.clockPage)this.clockPage.publish(this.nowNs,this.lifecycle?.epoch??0);
    let count=0,token;
    while((token=this.ring.pop())!==0){if(this.serve(token-1))count++;}
    for(let sourceIndex=0;sourceIndex<this.sources.length;sourceIndex++)this.sources[sourceIndex].pump(this);
    while((token=this.page.pop())!==0)if(token===PAGE_EVENT.WORKER_GONE){
      const index=this.page.argument>>>16,low=this.page.argument&65535,owner=this.owners[index];
      const serial=owner?this.view.words[owner.base+C.serial]>>>0:0;
      if(serial&&serial<=65535&&serial===low)this.workerGone(index,serial);
      else this.event({code:'ACK_REJECTED',index,low});
    }
    const ready=this.readyCount;
    for(let item=0;item<ready;item++){const index=this.ready[this.head];this.head=(this.head+1)%1024;this.readyCount--;this.queued[index]=0;
      this.finish(index,this.readySerial[index],this.readySequence[index],this.readyResult[index]);}
    if(this.timers)this.timers.expire(this.nowNs,this.timerSink);
    this.passes++;Atomics.add(this.view.words,DIAGNOSTIC.passes,1);Atomics.add(this.view.words,DIAGNOSTIC.requests,count);
    return count;
  }
  idle() {
    let milliseconds=1000;
    if(this.timers)milliseconds=Math.max(0,(this.timers.nextDeadline()-this.nowNs)/1000000);
    const hidden=Atomics.load(this.view.words,H.lifecycle)!==0;this.pacer.visibility(hidden===false);
    if(hidden&&milliseconds===1000&&!this.timers?.size)milliseconds=Infinity;
    if(this.ring.stalls)milliseconds=Math.min(milliseconds,Math.max(0,this.ring.stallUntil-this.pacer.now()));
    this.pacer.wait(this.view.words,H.doorbell,this.seen,milliseconds);
  }
  stop() {
    this.clockPage?.stop?.();
    this.stopped=true;Atomics.store(this.view.words,H.stopAll,1);
    for(let index=0;index<this.highWater;index++){
      const serial=this.view.words[this.owners[index].base+C.serial]>>>0;
      if(serial){this.ledger.fail(index,serial,this.ledger.sequence(index),LEDGER.PAGE_GONE);this.release(index,LEDGER.PAGE_GONE);this.owners[index].stop();}
    }
    Atomics.notify(this.view.words,H.lifecycle,Infinity);ringDoorbell(this.view.words);
  }
  run() { try {while(!this.stopped&&!Atomics.load(this.view.words,H.stopAll)){this.pass();if(!this.stopped)this.idle();}}finally{this.stop();} }
}
