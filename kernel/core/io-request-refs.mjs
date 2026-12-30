// A pending scalar/vector call owns its open-file description independently of an FD slot or readiness watch.
// the socket calls that wait also keep their description (connect 42, accept 43 / 288, sendto 44, recvfrom 45, sendmsg 46, recvmsg 47, recvmmsg 299),
// as Linux's fget does: close(2) of the descriptor from another thread does not end a blocked call
const NUMBERS = new Set([0, 1, 17, 18, 19, 20, 42, 43, 44, 45, 46, 47, 288, 295, 296, 299]);

function matches(record, call) {
 return record.task === call.task && record.serial === call.serial && record.sequence === call.sequence &&
  record.generation === call.task.generation && record.number === call.number;
}

export class IoRequestRefs {
 constructor(count = 1024) { this.records = new Array(count).fill(null); }
 capture(call, description) {
  if (!NUMBERS.has(call.number)) return 0;
  const prior = this.records[call.index];
  if (prior) {
   if (!matches(prior, call) || prior.description !== description) {
    throw new TypeError('pending I/O description changed');
   }
   return 0;
  }
  const status = description.retain();
  if (status < 0) return status;
  this.records[call.index] = {description, task: call.task, serial: call.serial,
   sequence: call.sequence, generation: call.task.generation, number: call.number};
  return 0;
 }
 lookup(call) {
  const record = this.records[call.index];
  if (!record || !matches(record, call)) throw new TypeError('pending I/O request identity');
  if (record.description.closed || record.description.refs <= 0) {
   throw new TypeError('pending I/O description retired');
  }
  return record.description;
 }
 release(index, task = null) {
  const record = this.records[index];
  if (!record || task !== null && record.task !== task) return false;
  // Clear before the final release: a capability callback must not see a live, reusable pin.
  this.records[index] = null;
  record.description.release();
  return true;
 }
 clear() { for (let index = 0; index < this.records.length; index++) this.release(index); }
}
