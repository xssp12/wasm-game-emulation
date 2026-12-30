// Original per-process resource words; table capacity is derived from the same committed NOFILE value.
export function resourceLimits(process) {
 if (!process.limits) process.limits = new Map([
  [3, [8388608, 0, 4294967295, 4294967295]], [7, [1024, 0, 4096, 0]]
 ]);
 return process.limits;
}

export function initializeResourceLimits(process) {
 const value = resourceLimits(process).get(7);
 process.fds.softLimit = value[1] ? process.fds.limit : Math.min(value[0], process.fds.limit);
}

function greater(lo, hi, otherLo, otherHi) {
 return hi > otherHi || hi === otherHi && lo > otherLo;
}

export function commitResourceLimit(process, resource, value) {
 const limits = resourceLimits(process);
 if (resource === 7) {
  // Reject soft>hard and an unprivileged hard-limit raise before committing.
  if (greater(value[0], value[1], value[2], value[3])) return -22;
  const old = limits.get(7);
  if (greater(value[2], value[3], old[2], old[3])) return -1;
  // every admitted NOFILE commit fences staged claims, including hard-only changes.
  process.fds.advanceLimitRevision();
 }
 limits.set(resource, value);
 if (resource === 7) initializeResourceLimits(process);
 return 0;
}
