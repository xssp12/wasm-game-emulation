// Requester-thread identity and read-only Linux priority bounds, proposed ABI 1.
function gettid(context) {
  // Return the authenticated requester TID, never its process PID.
  const tid = context.thread.tid;
  if (!Number.isInteger(tid) || tid <= 0 || tid > 2147483647) {
    throw new TypeError('invalid authoritative thread identity');
  }
  return tid;
}

function priorityBound(rawPolicy, realtimeBound, extendedSchedulerQueries) {
  const policy = rawPolicy | 0;
  if (policy === 1 || policy === 2) return realtimeBound;
  if (policy === 0 || policy === 3 || policy === 5 || policy === 6) return 0;
  // EXT is a version/configuration capability for queries; no BPF scheduler is enabled here.
  if (policy === 7 && extendedSchedulerQueries) return 0;
  return -22;
}

export function createScalarLifecycleModule({extendedSchedulerQueries = false} = {}) {
  if (typeof extendedSchedulerQueries !== 'boolean') throw new TypeError('scheduler capability must be boolean');
  const maximum = (_context, policy) => priorityBound(policy, 99, extendedSchedulerQueries);
  const minimum = (_context, policy) => priorityBound(policy, 1, extendedSchedulerQueries);
  const entries = [[186, gettid], [146, maximum], [147, minimum]];
  return Object.freeze({
    abi: 1,
    id: 'kernel3-linux-scalar-lifecycle-v1',
    handlers: Object.freeze(entries.map(([number, handle]) => Object.freeze({number, variant: 'linux', handle}))),
  });
}

export default createScalarLifecycleModule();
