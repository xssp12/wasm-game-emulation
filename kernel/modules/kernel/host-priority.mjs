// Opaque import only; host-wire scalar subset.
import {registerSyscallModule} from '../../core/syscall-modules.mjs';
import {createScalarLifecycleModule} from './scalar-lifecycle.mjs';

export function createHostPriorityOptions({extendedSchedulerQueries = false} = {}) {
  // One construction produces the profile and handlers so their EXT configuration agrees.
  const component = createScalarLifecycleModule({extendedSchedulerQueries});
  const handlers = component.handlers.filter(entry => entry.number === 146 || entry.number === 147);
  const definition = registerSyscallModule({
    abi: 1,
    id: 'kernel3-linux-priority-v1',
    requires: ['scalarArguments', 'immutableProfile'],
    handlers: handlers.map(entry => ({
      number: entry.number,
      variant: entry.variant,
      // ABI1 scalar access checks the active context; no requester or guest-copy service is needed.
      handle(context, a0, a1, a2, a3, a4, a5) {
        return entry.handle(context, context.argumentI32(0));
      },
    })),
  });
  return Object.freeze({
    syscallProfile: Object.freeze({name: 'linux', extendedSchedulerQueries}),
    syscallModules: Object.freeze([definition]),
    syscallOwners: Object.freeze(handlers.map(entry => Object.freeze({
      number: entry.number, variant: entry.variant, owner: definition.id,
    }))),
  });
}
