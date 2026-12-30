// Native invalid SHM admission only. Positive backing, namespace and leases are not enabled.
export function registerSharedMemory(kernel, put) {
  const counts = kernel.unsupportedCounts ??= new Map();
  const report = call => {
    const previous = counts.get(call.number) ?? 0;
    counts.set(call.number, previous + 1);
    if (!previous) {
      kernel.emit({type: 'unsupported', code: 'UNIMPLEMENTED',
        feature: 'sysv.shared-memory', number: call.number});
      kernel.ports.events?.log?.('warning', 'shared-memory object state is unavailable');
    }
  };
  put(29, call => {
    report(call);
    // key_t is signed32. Only IPC_PRIVATE guarantees a creation request.
    if (call.i32(0) === 0) {
      const low = call.lo(1), high = call.hi(1);
      if (!(low | high) || (low === 4294967295 && high === 4294967295)) return -22;
    }
    // No host SHMMAX value is imported as a guest quota or allocation guarantee.
    return -38;
  });
  for (const number of [30, 31]) put(number, call => {
    report(call);
    // The signed low32 identifier is rejected before address/output access.
    return call.i32(0) < 0 ? -22 : -38;
  });
  put(67, call => {
    report(call);
    // Exact NULL is invalid; a high-only pointer must not alias it.
    return !(call.lo(0) | call.hi(0)) ? -22 : -38;
  });
}
