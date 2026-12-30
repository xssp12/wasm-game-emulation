// a null coordinator takes the original direct path before allocating a callback.
// Nonblocking client for the real wire; ledger admission belongs to the injected actor.
import { ThreadCell, OUTCOME } from '../wire/cells.mjs';
import { SubmissionRing } from '../wire/ring.mjs';
import { PHASE } from '../wire/state.mjs';
import { LEDGER } from '../wire/ledger.mjs';
import { createThreadHelperSharedWorkV1, sharedHelperUnit, sharedHelperWait } from '../wire/shared-helper-work.mjs';
export class RequestClient {
  constructor({ view, index, generation, serial, ledger, sharedWork = null } = {}) {
    if(sharedWork!==null)Object.defineProperty(this,'sharedWork',{
      value:createThreadHelperSharedWorkV1(sharedWork),writable:true,configurable:true,enumerable:true});
    this.view = view; this.index = index; this.serial = serial; this.ledger = ledger;
    const ring = new SubmissionRing(view, Atomics, { sharedWork: this.sharedWork });
    this.endpoint = new ThreadCell(view, index, generation, ring, Atomics, { sharedWork: this.sharedWork });
    this.args = new Uint32Array(12); this.pending = false; this.published = false;
    this.number = 0; this.sequence = 0;
    // Null instances avoid wrapper forwarding; guarded entry checks remain intact.
    if(this.sharedWork)for(const [name,value] of Object.entries(GUARDED_CLIENT))this[name]=value;
  }
  submit(number, args) {
    return (this.sharedWork ?
   sharedHelperWait(this.sharedWork, () => this.submitOutside(number, args)) :
   this.submitOutside(number, args));
  }
  submitOutside(number, args) {
    if (this.pending) return -16;
    const state = Atomics.load(this.view.words, this.endpoint.base);
    if ((state & 15) === PHASE.STOPPED || (state & 15) === PHASE.FREE) return -125;
    this.args.set(args); this.number = number;
    this.sequence = (this.sharedWork ?
   sharedHelperUnit(this.sharedWork, () => this.ledger.issue(this.index, this.serial)) :
   this.ledger.issue(this.index, this.serial));
    if (this.sequence < 0) return this.sequence;
    this.pending = true;
    const status = this.endpoint.publish(number, this.args, state);
    this.published = status === OUTCOME.OK;
    if (status < 0) this.failAdmission();
    return status;
  }
  failAdmission() {
    (this.sharedWork ? sharedHelperUnit(this.sharedWork, () =>
      this.ledger.fail(this.index, this.serial, this.sequence, LEDGER.ADMISSION_FAILED)) :
   this.ledger.fail(this.index, this.serial, this.sequence, LEDGER.ADMISSION_FAILED));
    this.pending = false;
  }
  consume(observed = null) {
    return (this.sharedWork ?
   sharedHelperWait(this.sharedWork, () => this.consumeOutside(observed)) :
   this.consumeOutside(observed));
  }
  consumeOutside(observed) {
    if (!this.pending) return OUTCOME.BUSY;
    const state = observed ?? Atomics.load(this.view.words, this.endpoint.base);
    if ((state & 15) === PHASE.STOPPED || (state & 15) === PHASE.FREE || (state >>> 4) !== this.endpoint.gen) {
      this.pending = false; this.published = false; return OUTCOME.STOP;
    }
    if (!this.published) {
      const status = this.endpoint.publish(this.number, this.args);
      if (status !== OUTCOME.OK) {
        if (status < 0) this.failAdmission();
        return status;
      }
      this.published = true;
    }
    const status = this.endpoint.consume(state);
    if (status !== OUTCOME.BUSY) { this.pending = false; this.published = false; }
    return status;
  }
}

const DIRECT_CLIENT=Object.freeze({
 submit(number,args){
  if(this.pending)return -16;const state=Atomics.load(this.view.words,this.endpoint.base);if((state&15)===PHASE.STOPPED||(state&15)===PHASE.FREE)return -125;
  this.args.set(args);this.number=number;this.sequence=this.ledger.issue(this.index,this.serial);if(this.sequence<0)return this.sequence;
  this.pending=true;const status=this.endpoint.publish(number,this.args,state);this.published=status===OUTCOME.OK;if(status<0){this.ledger.fail(this.index,this.serial,this.sequence,LEDGER.ADMISSION_FAILED);this.pending=false;}return status;
 },
 consume(observed=null){
  if(!this.pending)return OUTCOME.BUSY;const state=observed??Atomics.load(this.view.words,this.endpoint.base);
  if((state&15)===PHASE.STOPPED||(state&15)===PHASE.FREE||(state>>>4)!==this.endpoint.gen){this.pending=false;this.published=false;return OUTCOME.STOP;}
  if(!this.published){const status=this.endpoint.publish(this.number,this.args);if(status!==OUTCOME.OK){if(status<0){this.ledger.fail(this.index,this.serial,this.sequence,LEDGER.ADMISSION_FAILED);this.pending=false;}return status;}this.published=true;}
  const status=this.endpoint.consume(state);if(status!==OUTCOME.BUSY){this.pending=false;this.published=false;}return status;
 }
});
const GUARDED_CLIENT=Object.freeze(Object.fromEntries(Object.keys(DIRECT_CLIENT).map(name=>
 [name,RequestClient.prototype[name]])));
for(const [name,value] of Object.entries(DIRECT_CLIENT))
 Object.defineProperty(RequestClient.prototype,name,{value,writable:true,configurable:true});

Object.defineProperty(RequestClient.prototype,'sharedWork',{value:null,writable:false,configurable:false});
