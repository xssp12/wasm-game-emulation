// Owner custody only: no fetch, memory borrow, writer guard or execution permission.
export class SourceOwnerError extends Error {
 constructor(code) {
  super('source owner: ' + code); this.name = 'SourceOwnerError'; this.code = code;
 }
}

export class SourceOwners {
 #readFences = new WeakMap();
 constructor(kernel, workers) {
  this.kernel = kernel; this.workers = workers;
  this.tasks = new WeakMap(); this.tokens = new WeakMap();
 }
 currentTask(task) {
  if (!task || typeof task !== 'object') return false;
  const kernel = this.kernel, process = task.process;
  const lease = this.workers.leases[task.index];
  return !!process && !!lease && lease.task === task && task.workerLease === lease &&
   lease.pending === 1 && !task.dead && !process.zombie &&
   kernel.bySlot[task.index] === task && kernel.tasks.get(task.tid) === task &&
   kernel.processes.get(process.pid) === process &&
   task.serial === lease.serial && task.generation === lease.generation &&
   kernel.loop.owners[task.index]?.gen === task.generation &&
   process.space === lease.space && process.image === lease.image &&
   process.memory === process.space.memory && task.mem.memory === process.memory;
 }
 issue(task) {
  const record = this.tasks.get(task);
  if (record && !record.active) throw new SourceOwnerError('RETIRED');
  if (!this.currentTask(task)) throw new SourceOwnerError('OWNER');
  if (record) {
   if (!this.owns(record.token)) throw new SourceOwnerError('OWNER');
   return record.token;
  }
  // A token is per original worker/image, even when several images share one MM allocation.
  const token = Object.freeze({}), process = task.process;
  const original = {token, task, process, space: process.space, image: process.image,
   memory: process.memory, lease: task.workerLease, serial: task.serial,
   generation: task.generation, active: true};
  this.tasks.set(task, original); this.tokens.set(token, original);
  return token;
 }
 owns(token) {
  const record = this.tokens.get(token);
  if (!record || !record.active) return false;
  const task = record.task, process = record.process;
  return this.currentTask(task) && task.process === process &&
   process.space === record.space && process.image === record.image &&
   process.memory === record.memory && task.workerLease === record.lease &&
   task.serial === record.serial && task.generation === record.generation;
 }
 watchReadFence(token, fence) {
  if (!this.owns(token) || !(fence instanceof Int32Array) || fence.length !== 1 ||
      !(fence.buffer instanceof SharedArrayBuffer) || fence.buffer.byteLength !== 4) {
   throw new SourceOwnerError('OWNER');
  }
  const task = this.tokens.get(token).task;
  let fences = this.#readFences.get(task);
  if (!fences) {fences = new Set();this.#readFences.set(task, fences);}
  // No guest callback is retained: retirement writes only original registered control words.
  fences.add(fence);
  return () => {
   fences.delete(fence);
   if (!fences.size) this.#readFences.delete(task);
  };
 }
 retire(task) {
  const record = this.tasks.get(task);
  if (!record || !record.active) return false;
  // End Worker-local checks before invalidating owner custody; never imply physical MM release.
  for (const fence of this.#readFences.get(task) ?? []) Atomics.store(fence, 0, -1);
  this.#readFences.delete(task);
  // Retired originals cannot mint again; a replacement task must obtain a distinct token.
  record.active = false;
  // A stale token may remain with a consumer, but cannot pin a retired task or guest allocation.
  record.task = null; record.process = null; record.space = null; record.memory = null; record.lease = null;
  return true;
 }
}
