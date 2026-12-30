import {TimerDescriptor} from '../services/ipc/timerfd.mjs';
import {OPEN} from '../abi/consts.mjs';

export function registerTimerDescriptors(k, put) {
  const reported = new Set();
  const refuse = feature => {
    k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', feature});
    if (!reported.has(feature)) {
      reported.add(feature);
      k.ports.events?.log?.('warning', feature + ' is unimplemented');
    }
    return -38;
  };
  put(283, c => {
    const flags = c.u32(1), clockId = c.i32(0);
    // Flags and clock are low-word scalars; no other creation flags are accepted.
    if (flags & ~(OPEN.NONBLOCK | OPEN.CLOEXEC)) return -22;
    if (![0, 1, 7, 8, 9].includes(clockId)) return -22;
    // Linux returns -EPERM for an alarm clock without CAP_WAKE_ALARM, after the clock and flag validation above.
    // This kernel has no capability sets: its one privilege is uid 0, which keeps the unimplemented refusal until the alarm timer exists.
    if (clockId === 8 || clockId === 9) return k.uid === 0 ? refuse('timerfd.alarm-capability') : -1;
    const file = new TimerDescriptor(clockId, k.uid, k.gid, refuse);
    return k.installFile(c.task, file, 2 | (flags & OPEN.NONBLOCK), (flags & OPEN.CLOEXEC) !== 0);
  });
  put(287, c => {
    const description = c.task.process.fds.get(c.i32(0));
    if (!description) return -9;
    if (description.file.kind !== 'timerfd') return -22;
    // The descriptor is admitted before touching the output pointer.
    const pointer = k.uapi.pointer(c, 1), mem = c.task.mem;
    if (pointer <= 0) return -14;
    if (!mem.range(pointer, 32)) {
      // A partial output copy has not been qualified; never claim an all-or-nothing native result.
      return mem.range(pointer, 1) ? refuse('timerfd.gettime.partial') : -14;
    }
    return mem.copyFrom(pointer, description.file.state);
  });
  // No timer or second clock is created until that path has been compared with Linux.
  put(286, () => refuse('timerfd.arming'));
}
