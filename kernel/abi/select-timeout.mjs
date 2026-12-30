// the remaining-time write-back of select (23), pselect6 (270) and ppoll (271), as Linux's poll_select_finish does it.
// A handler that has accepted a timeout ARMS its task with the call's end time; the reply of that call, whatever its result (a ready descriptor, an expired wait, an error after the timeout was
// accepted, a signal), WRITES the remaining time back. A zero timeout is never updated. A word of the timeout in memory the guest cannot write keeps its bytes and the call keeps its result (native Linux: a
// record in a read-only page is unchanged, one that straddles into it is written up to the fault). The end time of a parked call survives its re-runs (keyed by the call's sequence). Two reads of the clock that bracket a call never
// coincide on a real CPU, so the elapsed time is at least one nanosecond. A timeout whose end time is not a safe integer of nanoseconds is not armed (a gap).
const BILLION = 1000000000;
// `fraction` is the nanoseconds per unit of the second word of the timeout record (1000 for select's microseconds, 1 for a timespec); `clock` is read only when a record is made.
export function armTimeoutBack(task, sequence, pointer, fraction, timeoutNs, clock) {
  if (task.timeoutBack && task.timeoutBack.sequence === sequence) return;
  task.timeoutBack = null;
  if (!pointer || pointer < 0 || !(timeoutNs > 0) || timeoutNs === Infinity) return;
  const start = clock.monotonicNs();
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(start + timeoutNs)) return;
  task.timeoutBack = {sequence, pointer, fraction, start, end: start + timeoutNs};
}
export function writeTimeoutBack(task, sequence, nowNs) {
  const record = task.timeoutBack;
  if (!record) return;
  task.timeoutBack = null;
  if (record.sequence !== sequence || !Number.isSafeInteger(nowNs) || nowNs < 0) return;
  const remaining = Math.max(0, record.end - Math.max(nowNs, record.start + 1));
  const seconds = Math.floor(remaining / BILLION), nanoseconds = remaining - seconds * BILLION;
  // The two words are stored one after the other and a failed store is ignored, like Linux's copy_to_user, which copies up to the fault: a record whose second word lies in a page the guest cannot write
  // keeps that word (and the call its result).
  const memory = task.mem;
  memory.putPair(record.pointer, [seconds >>> 0, Math.floor(seconds / 4294967296)]);
  memory.putPair(record.pointer + 8, [Math.floor(nanoseconds / record.fraction) >>> 0, 0]);
}
