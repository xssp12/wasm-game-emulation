// Borrows join the existing worker/quarantine retirement, without asynchronous source authority.
export function releaseSpace(kernel, space, image) {
 if (image !== undefined) {
  const status = space.release(image);
  if (status < 0) return status;
 }
 if (space.copyBorrows) {space.copyReleasePending = true;return 0;}
 if ([...kernel.processes.values()].some(process => !process.zombie && process.space === space)) return 0;
 if (kernel.serviceSpace === space) kernel.serviceSpace = null;
 if (space.workerCount) {space.retirementPending = true;return 0;}
 space.retirementPending = false;
 space.registry?.dispose();
 if (space.group) {   // the memory goes back to the pool only with the group's last space
  for (const r of space.records) space.zero.mark(r.start, r.end);   // kernel-written areas (page tables, validity words) are not all marked: a later mapping by another space clears them
  space.va?.dispose?.(); space.group.spaces.delete(space);
  if (space.group.spaces.size > 0) return 0;
  kernel.memoryGroups?.delete(space.group);
 }
 return kernel.pool.give(space.memory, space.zero, space.maxPages);
}
