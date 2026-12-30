// Assigned worker leases outlive guest tasks; only matched receipts end ownership.
import {SourceOwners} from './source-owners.mjs';
export class WorkerOwnership {
 constructor(kernel) {
  this.k = kernel; this.leases = new Array(1024).fill(null);
  this.sources = new SourceOwners(kernel, this);
 }
 assign(task) {
  const space = task.process.space, image = task.process.image;
  if (!space.workerImages) space.workerImages = new Map();
  let imageHold = space.workerImages.get(image);
  if (!imageHold) {imageHold = {pending: 0};space.workerImages.set(image, imageHold);}
  const lease = {index: task.index, serial: task.serial, generation: task.generation,
   pid: task.process.pid, tid: task.tid, task, published: false, space, image, imageHold, pending: 1};
  imageHold.pending++; space.workerCount = (space.workerCount ?? 0) + 1;
  this.leases[task.index] = lease; task.workerLease = lease; task.workerPublished = false;
 }
 image(space,image){return space.workerImages?.get(image)??null;}
 gone(index, serial, generation) {
  const lease = this.leases[index];
  if (!lease || lease.serial !== serial || lease.generation !== generation) return false;
  this.sources.retire(lease.task);
  const space = lease.space;
  lease.pending = 0; lease.imageHold.pending--; space.workerCount--; this.leases[index] = null;
  if (!lease.imageHold.pending) space.workerImages.delete(lease.image);
  if (!space.workerCount && space.retirementPending) this.k.releaseSpace(space);
  return true;
 }
 abandon(task){if(task.workerPublished)return false;return this.gone(task.index,task.serial,task.generation);}
}
